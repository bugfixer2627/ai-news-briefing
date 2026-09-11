const assert = require("node:assert/strict");
const test = require("node:test");

const newsHandler = require("../api/news");
const scrapeHandler = require("../api/scrape");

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
