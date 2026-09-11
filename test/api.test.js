const assert = require("node:assert/strict");
const test = require("node:test");

const newsHandler = require("../api/news");
const scrapeHandler = require("../api/scrape");
const crawlHandler = require("../api/crawl");
const crawlStatusHandler = require("../api/crawl/status");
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

test("crawl start uses Firecrawl Crawl with classroom limits at depths 1, 2, and 3", async () => {
  const previousFetch = global.fetch;
  const previousKey = process.env.FIRECRAWL_API_KEY;
  const requestBodies = [];
  process.env.FIRECRAWL_API_KEY = "test-key-not-real";
  global.fetch = async (_endpoint, options) => {
    requestBodies.push(JSON.parse(options.body));
    return {
      ok: true,
      status: 200,
      async json() {
        return { success: true, id: "123e4567-e89b-12d3-a456-426614174000" };
      },
    };
  };

  try {
    for (const depth of [1, 2, 3]) {
      const response = mockResponse();
      await crawlHandler(
        { method: "POST", body: { url: "https://example.com/lessons", depth } },
        response,
      );
      assert.equal(response.statusCode, 202);
      assert.equal(response.body.depth, depth);
      assert.equal(response.body.limit, 25);
    }
  } finally {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.FIRECRAWL_API_KEY;
    else process.env.FIRECRAWL_API_KEY = previousKey;
  }

  assert.deepEqual(requestBodies.map((body) => body.maxDiscoveryDepth), [1, 2, 3]);
  requestBodies.forEach((body) => {
    assert.equal(body.sitemap, "skip");
    assert.equal(body.crawlEntireDomain, true);
    assert.equal(body.allowExternalLinks, false);
    assert.equal(body.allowSubdomains, false);
    assert.equal(body.ignoreQueryParameters, true);
    assert.equal(body.ignoreRobotsTxt, false);
    assert.equal(body.limit, 25);
    assert.equal(body.scrapeOptions.onlyMainContent, true);
  });
});

test("crawl start rejects depth 0, private URLs, downloads, and login pages", async () => {
  for (const body of [
    { url: "https://example.com", depth: 0 },
    { url: "http://localhost", depth: 1 },
    { url: "https://example.com/report.pdf", depth: 1 },
    { url: "https://example.com/login", depth: 1 },
  ]) {
    const response = mockResponse();
    await crawlHandler({ method: "POST", body }, response);
    assert.equal(response.statusCode, 400);
  }
});

test("crawl status reports progress without returning unfinished page content", async () => {
  const previousFetch = global.fetch;
  const previousKey = process.env.FIRECRAWL_API_KEY;
  process.env.FIRECRAWL_API_KEY = "test-key-not-real";
  global.fetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        status: "scraping",
        completed: 12,
        total: 18,
        data: [{ markdown: "Unfinished content", metadata: { sourceURL: "https://example.com" } }],
      };
    },
  });

  const response = mockResponse();
  try {
    await crawlStatusHandler(
      {
        method: "GET",
        query: {
          id: "123e4567-e89b-12d3-a456-426614174000",
          url: "https://example.com/start",
        },
      },
      response,
    );
  } finally {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.FIRECRAWL_API_KEY;
    else process.env.FIRECRAWL_API_KEY = previousKey;
  }

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.status, "scraping");
  assert.equal(response.body.completed, 12);
  assert.deepEqual(response.body.pages, []);
  assert.match(response.body.message, /12 pages retrieved/);
});

test("crawl status returns at most 25 same-domain compact page cards", async () => {
  const previousFetch = global.fetch;
  const previousKey = process.env.FIRECRAWL_API_KEY;
  process.env.FIRECRAWL_API_KEY = "test-key-not-real";
  global.fetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        status: "completed",
        completed: 30,
        total: 30,
        data: [
          ...Array.from({ length: 30 }, (_, index) => ({
            markdown: `# Lesson ${index + 1}\n\n[Read more](https://example.com/more) with useful content.`,
            metadata: {
              title: `Lesson ${index + 1}`,
              sourceURL: `https://example.com/lesson-${index + 1}#section`,
            },
          })),
          {
            markdown: "External page",
            metadata: { title: "External", sourceURL: "https://outside.example/page" },
          },
          {
            markdown: "Subdomain page",
            metadata: { title: "Subdomain", sourceURL: "https://blog.example.com/page" },
          },
        ],
      };
    },
  });

  const response = mockResponse();
  try {
    await crawlStatusHandler(
      {
        method: "GET",
        query: {
          id: "123e4567-e89b-12d3-a456-426614174000",
          url: "https://example.com/start",
        },
      },
      response,
    );
  } finally {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.FIRECRAWL_API_KEY;
    else process.env.FIRECRAWL_API_KEY = previousKey;
  }

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.status, "completed");
  assert.equal(response.body.pages.length, 25);
  assert.equal(response.body.pageCount, 25);
  assert.equal(response.body.capReached, true);
  assert.match(response.body.message, /25-page classroom limit/);
  response.body.pages.forEach((page) => {
    assert.equal(new URL(page.url).hostname, "example.com");
    assert.ok(page.excerpt.length <= 361);
    assert.equal("markdown" in page, false);
  });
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
