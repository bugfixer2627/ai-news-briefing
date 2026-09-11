const assert = require("node:assert/strict");
const test = require("node:test");

const newsHandler = require("../api/news");
const scrapeHandler = require("../api/scrape");
const jobsHandler = require("../api/jobs/scan");

function mockResponse() {
  return {
    headers: {},
    statusCode: 200,
    body: undefined,
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(value) {
      this.body = value;
      return this;
    },
  };
}

test("news helpers normalize RSS items and remove markup", () => {
  const article = newsHandler._test.normalizeItem("Example", {
    title: "A &amp; B",
    link: "https://example.com/story",
    pubDate: "Wed, 10 Sep 2026 10:00:00 GMT",
    description: "<p>Useful <strong>summary</strong>.</p>",
  });

  assert.equal(article.source, "Example");
  assert.equal(article.title, "A & B");
  assert.equal(article.summary, "Useful summary.");
  assert.equal(article.publishedAt, "2026-09-10T10:00:00.000Z");
  assert.match(article.id, /^[a-f0-9]{20}$/);
});

test("scrape URL validation accepts public web URLs and rejects unsafe schemes", () => {
  assert.equal(scrapeHandler._test.validateUrl("https://example.com/story").hostname, "example.com");
  assert.throws(() => scrapeHandler._test.validateUrl("file:///etc/passwd"), /Only http/);
  assert.throws(() => scrapeHandler._test.validateUrl("http://127.0.0.1/private"), /public webpage/);
  assert.equal(scrapeHandler._test.validateUrl("https://fcbusiness.com/news").hostname, "fcbusiness.com");
});

test("scrape route explains a missing server-side key", async () => {
  const previousKey = process.env.FIRECRAWL_API_KEY;
  delete process.env.FIRECRAWL_API_KEY;
  const response = mockResponse();

  await scrapeHandler({ method: "POST", body: { url: "https://example.com/story" } }, response);

  if (previousKey !== undefined) process.env.FIRECRAWL_API_KEY = previousKey;
  assert.equal(response.statusCode, 503);
  assert.match(response.body.error, /not configured/);
});

test("scrape route returns only its normalized limited shape", async () => {
  const previousFetch = global.fetch;
  const previousKey = process.env.FIRECRAWL_API_KEY;
  process.env.FIRECRAWL_API_KEY = "test-key-not-real";
  global.fetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        success: true,
        data: {
          markdown: "Readable page content",
          metadata: {
            title: "Example story",
            description: "Example description",
            sourceURL: "https://www.example.com/story",
          },
        },
      };
    },
  });

  const response = mockResponse();
  await scrapeHandler({ method: "POST", body: { url: "https://example.com/story" } }, response);

  global.fetch = previousFetch;
  if (previousKey === undefined) delete process.env.FIRECRAWL_API_KEY;
  else process.env.FIRECRAWL_API_KEY = previousKey;

  assert.equal(response.statusCode, 200);
  assert.deepEqual(Object.keys(response.body).sort(), [
    "content",
    "description",
    "domain",
    "title",
    "url",
  ]);
  assert.equal(response.body.domain, "example.com");
  assert.equal(response.body.content, "Readable page content");
});

function extractedJob(overrides = {}) {
  return {
    title: "Junior Data Analyst",
    employer: "Example Agency",
    location: "London",
    jobUrl: "https://example.com/jobs/junior-data-analyst",
    postedDate: "2026-09-10",
    employmentType: "Full time",
    description: "Graduate role supporting digital public services.",
    juniorEvidence: ["The posting welcomes graduates with 0–2 years of experience."],
    transferableSkills: ["Data analysis", "Presentations", "Stakeholder communication"],
    futureRelevantSignals: ["Digital services", "Data-driven decision making"],
    learningSignals: ["Structured training"],
    seniorityWarnings: [],
    ...overrides,
  };
}

test("job URL validation deduplicates and rejects unsafe or excessive input", () => {
  assert.equal(
    jobsHandler._test.validateUrls(["https://example.com/jobs", "https://example.com/jobs"]).length,
    1,
  );
  assert.throws(() => jobsHandler._test.validateUrls([]), /at least one/);
  assert.throws(
    () => jobsHandler._test.validateUrls(Array.from({ length: 6 }, (_, index) => `https://example.com/${index}`)),
    /no more than 5/,
  );
  assert.throws(() => jobsHandler._test.validateUrls(["http://localhost/jobs"]), /public webpage/);
});

test("job ranking excludes clearly senior roles and creates exactly three evidence bullets", () => {
  const sourceUrl = "https://example.com/jobs";
  const junior = jobsHandler._test.normalizeJob(extractedJob(), sourceUrl, "example.com");
  const senior = jobsHandler._test.normalizeJob(
    extractedJob({
      title: "Senior Principal Data Lead",
      jobUrl: "https://example.com/jobs/senior-data-lead",
      juniorEvidence: [],
      seniorityWarnings: ["Requires more than 5 years of experience."],
    }),
    sourceUrl,
    "example.com",
  );
  const ranked = jobsHandler._test.rankJobs([senior, junior]);

  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].title, "Junior Data Analyst");
  assert.equal(ranked[0].rank, 1);
  assert.equal(ranked[0].reasons.length, 3);
  assert.deepEqual(
    ranked[0].reasons.map((reason) => reason.heading),
    ["Accessible start", "Skills you can build", "Career exposure"],
  );
  ranked[0].reasons.forEach((reason) => assert.ok(reason.text.length <= 221));
  assert.equal("description" in ranked[0], false);
});

test("job scan keeps valid results when another source fails", async () => {
  const previousFetch = global.fetch;
  const previousKey = process.env.FIRECRAWL_API_KEY;
  process.env.FIRECRAWL_API_KEY = "test-key-not-real";
  global.fetch = async (_endpoint, options) => {
    const requestUrl = JSON.parse(options.body).url;
    if (requestUrl.includes("broken")) {
      return { ok: false, status: 500, async json() { return { success: false }; } };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return { success: true, data: { json: { jobs: [extractedJob()] } } };
      },
    };
  };

  const response = mockResponse();
  await jobsHandler(
    {
      method: "POST",
      body: { urls: ["https://example.com/jobs", "https://broken.example/jobs"] },
    },
    response,
  );

  global.fetch = previousFetch;
  if (previousKey === undefined) delete process.env.FIRECRAWL_API_KEY;
  else process.env.FIRECRAWL_API_KEY = previousKey;

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.jobs.length, 1);
  assert.deepEqual(response.body.sources.map((source) => source.status), ["extracted", "failed"]);
});

test("job scan accepts five sources and limits the merged recommendation list to five", async () => {
  const previousFetch = global.fetch;
  const previousKey = process.env.FIRECRAWL_API_KEY;
  let requestCount = 0;
  process.env.FIRECRAWL_API_KEY = "test-key-not-real";
  global.fetch = async (_endpoint, options) => {
    requestCount += 1;
    const requestUrl = JSON.parse(options.body).url;
    const index = new URL(requestUrl).pathname.split("/").filter(Boolean).at(-1);
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          success: true,
          data: {
            json: {
              jobs: [
                extractedJob({
                  title: `Graduate Analyst ${index}`,
                  jobUrl: `${requestUrl}/role`,
                }),
              ],
            },
          },
        };
      },
    };
  };

  const response = mockResponse();
  await jobsHandler(
    {
      method: "POST",
      body: { urls: Array.from({ length: 5 }, (_, index) => `https://example.com/jobs/${index + 1}`) },
    },
    response,
  );

  global.fetch = previousFetch;
  if (previousKey === undefined) delete process.env.FIRECRAWL_API_KEY;
  else process.env.FIRECRAWL_API_KEY = previousKey;

  assert.equal(response.statusCode, 200);
  assert.equal(requestCount, 5);
  assert.equal(response.body.jobs.length, 5);
  response.body.jobs.forEach((job) => assert.equal(job.reasons.length, 3));
});
