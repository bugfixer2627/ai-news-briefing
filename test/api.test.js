const assert = require("node:assert/strict");
const { readdirSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const newsHandler = require("../api/news");
const { limits } = require("../lib/news/config");
const { demoSources } = require("../lib/news/demo");
const { canonicalUrl, normalizeArticle, normalizeDate, selectSourceArticles } = require("../lib/news/articles");
const { feedEntries } = require("../lib/news/xml");

const [aurora, tideline, paperKite] = demoSources;
const fixedClock = () => new Date("2026-12-10T00:00:00.000Z");

async function request(handler = newsHandler, method = "GET", query = {}) {
  const captured = { status: 200, headers: {} };
  await handler({ method, query }, {
    setHeader(name, value) { captured.headers[name] = value; },
    status(code) { captured.status = code; return this; },
    json(body) { captured.body = body; },
  });
  return captured;
}

function rss(...entries) {
  return "<rss version='2.0'><channel>" + entries.join("") + "</channel></rss>";
}

function entry(day, key = "day-" + day, guid = key, title = "Day " + day) {
  return "<item><title>" + title + "</title>" +
    "<link>https://example.test/" + key + "</link><guid>" + guid + "</guid>" +
    "<pubDate>2026-12-" + String(day).padStart(2, "0") + "T12:00:00Z</pubDate></item>";
}

function fixtureHandler(sources, transport, options = {}) {
  return newsHandler.createNewsHandler({
    sources, transport, mode: () => "demo", now: fixedClock, ...options,
  });
}

test("news helpers normalize RSS items and remove markup (retained baseline)", () => {
  const { article } = normalizeArticle({ ...aurora, name: "Example" }, {
    title: "A &amp; B",
    link: "https://example.com/story",
    pubDate: "Wed, 10 Sep 2026 10:00:00 GMT",
    description: "<p>Useful <strong>summary</strong>.</p>",
  }, limits);

  assert.equal(article.source, "Example");
  assert.equal(article.title, "A & B");
  assert.equal(article.summary, "Useful summary.");
  assert.equal(article.publishedAt, "2026-09-10T10:00:00.000Z");
  assert.match(article.id, /^[a-f0-9]{64}$/);
});

test("default demo parses mixed RSS and Atom and uses no outbound fetch", async (t) => {
  const previousMode = process.env.NEWS_MODE;
  delete process.env.NEWS_MODE;
  t.after(() => {
    if (previousMode === undefined) delete process.env.NEWS_MODE;
    else process.env.NEWS_MODE = previousMode;
  });
  const calls = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("unexpected network call");
  });

  const result = await request(newsHandler, "GET", { mode: "live", url: "https://example.test" });
  assert.equal(result.status, 200);
  assert.equal(result.body.mode, "demo");
  assert.equal(result.headers["Cache-Control"], "no-store");
  assert.equal(calls.mock.callCount(), 0);
  assert.deepEqual(result.body.sources, { requested: 3, succeeded: 3, failed: 0, disabled: 0 });
  assert.equal(result.body.articles.length, 6);
  assert.equal(result.body.articles[0].url, "https://tideline.example/stories/review-tools");
  assert.equal(result.body.articles[0].publishedAt, "2026-12-09T08:00:00.000Z");
  assert.equal(result.body.articles.at(-1).publishedAt, "");
  assert.ok(result.body.articles.every(({ source }) => source.includes("(fictional)")));
  assert.deepEqual(result.body.sourceResults.map(({ entryCount, uniqueCount }) => [entryCount, uniqueCount]),
    [[3, 2], [2, 2], [2, 2]]);
});

test("fixed demo inputs and clock give identical complete responses on repeat runs", async () => {
  const handler = newsHandler.createNewsHandler({ mode: () => "demo", now: fixedClock });
  const first = await request(handler);
  const second = await request(handler);
  assert.deepEqual(first, second);
  assert.equal(first.body.generatedAt, fixedClock().toISOString());
  assert.ok(first.body.sourceResults.every(({ startedAt, finishedAt }) =>
    startedAt === fixedClock().toISOString() && finishedAt === fixedClock().toISOString()));
});

test("selects the newest six from the original seven-entry out-of-order case", async () => {
  const xml = rss(...Array.from({ length: 7 }, (_, index) => entry(index + 1)));
  const { body } = await request(fixtureHandler([aurora], () => new Response(xml)));
  assert.deepEqual(body.articles.map(({ title }) => title),
    ["Day 7", "Day 6", "Day 5", "Day 4", "Day 3", "Day 2"]);
  assert.equal(body.sourceResults[0].uniqueCount, 7);
});

test("duplicate IDs do not consume source slots in the Phase 0 replay", async () => {
  const xml = rss(entry(1, "one"), entry(2, "two"), entry(3, "three"), entry(4, "four"),
    entry(6, "six"), entry(6, "six"), entry(7, "seven"));
  const { body } = await request(fixtureHandler([aurora], () => new Response(xml)));
  assert.deepEqual(body.articles.map(({ title }) => title),
    ["Day 7", "Day 6", "Day 4", "Day 3", "Day 2", "Day 1"]);
  assert.equal(new Set(body.articles.map(({ id }) => id)).size, 6);
  assert.equal(body.sourceResults[0].validCount, 7);
});

test("resolves transitive GUID and URL duplicates regardless of input order", () => {
  const values = [
    { title: "Older alias", link: "https://example.test/a#note", guid: "common", pubDate: "2026-12-01" },
    { title: "Bridge", link: "https://example.test/b?utm_source=demo", guid: "common", pubDate: "2026-12-02" },
    { title: "Newest", link: "https://EXAMPLE.test:443/b#section", guid: "other", pubDate: "2026-12-03" },
    { title: "Newest", link: "https://example.test/b?chapter=2", guid: "distinct", pubDate: "2026-12-03" },
  ];
  const selected = selectSourceArticles(aurora, values, limits);
  assert.deepEqual(selected, selectSourceArticles(aurora, [...values].reverse(), limits));
  assert.deepEqual(selected.articles.map(({ url }) => url),
    ["https://example.test/b", "https://example.test/b?chapter=2"]);
});

test("deduplicates canonical links across sources while keeping GUIDs source scoped", async () => {
  const feeds = new Map([
    [aurora.id, rss(entry(1, "same", "shared"), entry(5, "unique-a", "local"))],
    [tideline.id, rss(entry(2, "same", "another"), entry(4, "unique-b", "local"))],
  ]);
  const handler = fixtureHandler([aurora, tideline], (source) => new Response(feeds.get(source.id)));
  const { body } = await request(handler);
  assert.deepEqual(body.articles.map(({ title }) => title), ["Day 5", "Day 4", "Day 2"]);
  assert.equal(body.articles.at(-1).source, tideline.name);
});

test("caps the three-source briefing at 18 after sorting individual sources", async () => {
  const handler = fixtureHandler(demoSources, (source) =>
    new Response(rss(...Array.from({ length: 9 }, (_, index) =>
      entry(index + 1, source.id + "-" + index)))));
  const { body } = await request(handler);
  assert.equal(body.articles.length, 18);
  assert.deepEqual(body.sourceResults.map(({ returnedCount }) => returnedCount), [6, 6, 6]);
  assert.equal(body.articles[0].title, "Day 9");
  assert.equal(body.articles.at(-1).title, "Day 4");
});

test("accepts only well-formed absolute web links and strips approved tracking keys", () => {
  const original = "https://EXAMPLE.test:443/story?q=x%20y&utm_source=demo&ref=keep&v=1&v=2#section";
  assert.equal(canonicalUrl(original, ["utm_source"]),
    "https://example.test/story?q=x%20y&ref=keep&v=1&v=2");
  assert.equal(canonicalUrl(original), "https://example.test/story?q=x%20y&utm_source=demo&ref=keep&v=1&v=2");
  for (const invalid of [
    "javascript:alert(0)", "file:///sample", "/stories", "https://", "https:////example.test",
    "https://user:password@example.test", "https://@example.test", "https://example.test:65536",
    "https://exa mple.test", "https://example.test/%zz", "https://example.test\\broken",
  ]) {
    assert.equal(canonicalUrl(invalid), "", invalid);
  }
});

test("preserves timestamps in UTC and keeps missing or invalid dates last", () => {
  assert.equal(normalizeDate("2026-12-09T09:00:00+01:00"), "2026-12-09T08:00:00.000Z");
  assert.equal(normalizeDate("2026-12-09"), "2026-12-09T00:00:00.000Z");
  assert.equal(normalizeDate("Wed, 09 Dec 2026 09:00:00 +0100"), "2026-12-09T08:00:00.000Z");
  for (const unavailable of ["", "not a date", "2026-02-30", "31 Feb 2026 12:00 GMT", "2026-12-09T09:00:00"]) {
    assert.equal(normalizeDate(unavailable), "");
  }

  const items = [
    { link: "https://example.test/a", pubDate: "invalid" },
    { link: "https://example.test/c", pubDate: "2026-12-09" },
    { link: "https://example.test/b", pubDate: "2026-12-09" },
    { title: "Missing link" },
  ];
  const { articles } = selectSourceArticles(aurora, items, limits);
  assert.deepEqual(articles.map(({ url }) => url),
    ["https://example.test/b", "https://example.test/c", "https://example.test/a"]);
  assert.deepEqual(articles.map(({ title, summary }) => [title, summary]),
    Array.from({ length: 3 }, () => ["Untitled story", ""]));
});

test("limits title and summary including ellipsis and rejects an oversize article URL", () => {
  const lowLimits = { ...limits, titleLength: 5, summaryLength: 6, urlLength: 32 };
  const normalized = normalizeArticle(aurora, {
    link: "https://example.test/a",
    title: "sample title",
    description: "<script>hidden</script><p>sample summary</p>",
  }, lowLimits);
  assert.equal(normalized.article.title, "samp…");
  assert.equal(normalized.article.summary, "sampl…");
  assert.equal(normalizeArticle(aurora, { link: "https://example.test/too-long-for-a-test" }, lowLimits), null);
});

test("rejects unsupported XML and malformed structures before using them as feeds", () => {
  for (const [xml, status] of [
    ["<html><body>fixture</body></html>", "unsupported"],
    ["<!DOCTYPE rss><rss><channel/></rss>", "unsupported"],
    ["<?xml-stylesheet href='style.xsl'?><rss><channel/></rss>", "unsupported"],
    ["<?xml version='1.0' encoding='UTF-16'?><rss><channel/></rss>", "unsupported"],
    ["<rss><channel></rss>", "malformed"],
    ["<rss><channel/></rss><feed/>", "malformed"],
    ["<rss><channel><item><title>&custom;</title></item></channel></rss>", "malformed"],
    ["<rss><channel><item><title>&#0;</title></item></channel></rss>", "malformed"],
  ]) {
    assert.throws(() => feedEntries(xml, limits), { status });
  }

  const cdata = rss("<item><description><![CDATA[A < B & C]]></description></item>");
  assert.equal(feedEntries(cdata, limits)[0].description["#cdata"], "A < B & C");
  assert.deepEqual(feedEntries("<rss><!-- fixture --><channel/></rss>", limits), []);
});

test("enforces configured XML structure limits on small fixtures", () => {
  assert.throws(() => feedEntries(rss(entry(1)), { ...limits, xmlDepth: 3 }), { status: "unsupported" });
  assert.throws(() => feedEntries(rss(entry(1)), { ...limits, xmlElements: 4 }), { status: "unsupported" });
  const xml = "<rss version='" + "x".repeat(20) + "'><channel/></rss>";
  assert.throws(() => feedEntries(xml, { ...limits, xmlTagLength: 16 }), { status: "unsupported" });
});

test("a valid empty feed is a successful source and differs from unusable entries", async () => {
  const handler = fixtureHandler([aurora, tideline], (source) => new Response(
    source === aurora ? rss() : rss("<item><title>No link</title></item>")));
  const { status, body } = await request(handler);
  assert.equal(status, 200);
  assert.deepEqual(body.articles, []);
  assert.deepEqual(body.sourceResults.map((source) => source.status), ["empty", "invalid_entries"]);
});

test("isolates HTTP and malformed XML failures amidst successful collection", async () => {
  const handler = fixtureHandler(demoSources, (source) => {
    if (source === aurora) return new Response(rss(entry(1)));
    if (source === tideline) return new Response("<rss><channel>");
    return new Response(null, { status: 503 });
  });
  const { status, headers, body } = await request(handler);
  assert.equal(status, 200);
  assert.equal(headers["Cache-Control"], "no-store");
  assert.equal(body.articles.length, 1);
  assert.equal(body.warnings.length, 2);
  assert.deepEqual(body.sourceResults.map((source) => source.status), ["ok", "malformed", "http_error"]);
  assert.equal(body.sourceResults[2].httpStatus, 503);
});

test("reports a recoverable total failure, including network and rate-limit diagnostics", async () => {
  const handler = fixtureHandler(demoSources, (source) => {
    if (source === aurora) throw new Error("private detail from transport");
    if (source === tideline) return new Response(null, { status: 429, headers: { "Retry-After": "60" } });
    return new Response("<html/>");
  });
  const { status, headers, body } = await request(handler);
  assert.equal(status, 502);
  assert.equal(headers["Cache-Control"], "no-store");
  assert.match(body.error, /Try reloading/);
  assert.deepEqual(body.articles, []);
  assert.deepEqual(body.sourceResults.map((source) => source.status), ["network_error", "rate_limited", "unsupported"]);
  assert.equal(body.sourceResults[1].retryAfterSeconds, 60);
  assert.doesNotMatch(JSON.stringify(body), /private detail/);
});

test("enforces streamed byte limits with and without a Content-Length header", async () => {
  let cancelled = 0;
  const stream = () => new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(20)); },
    cancel() { cancelled += 1; },
  });
  const handler = fixtureHandler([aurora, tideline], (source) => new Response(stream(), {
    headers: source === aurora ? { "Content-Length": "99" } : {},
  }), { limits: { responseBytes: 32 } });
  const { body } = await request(handler);
  assert.deepEqual(body.sourceResults.map((source) => source.status), ["oversized", "oversized"]);
  assert.equal(cancelled, 2);
});

test("reports invalid UTF-8 and cancels an unfinished response at its deadline", async () => {
  let cancelled = false;
  const hanging = new ReadableStream({ cancel() { cancelled = true; } });
  const handler = fixtureHandler([aurora, tideline], (source) =>
    new Response(source === aurora ? new Uint8Array([0xff]) : hanging),
  { limits: { sourceTimeoutMs: 40 } });
  const { body } = await request(handler);
  assert.deepEqual(body.sourceResults.map((source) => source.status), ["malformed", "timeout"]);
  assert.equal(cancelled, true);
});

test("concurrent source requests respect source and overall deadlines", async () => {
  for (const timeouts of [
    { sourceTimeoutMs: 45, collectionTimeoutMs: 1000 },
    { sourceTimeoutMs: 1000, collectionTimeoutMs: 45 },
  ]) {
    const signals = [];
    let releaseHealthy;
    const startHealthy = new Promise((resolve) => { releaseHealthy = resolve; });
    const transport = (source, signal) => {
      signals.push(signal);
      if (signals.length === 3) releaseHealthy();
      if (source === aurora) return startHealthy.then(() => new Response(rss(entry(1))));
      return new Promise(() => {}); // Simulates an adapter that fails to settle on abort.
    };
    const handler = fixtureHandler(demoSources, transport, { limits: timeouts });
    const { status, body } = await request(handler);
    assert.equal(status, 200);
    assert.deepEqual(body.sourceResults.map((source) => source.status), ["ok", "timeout", "timeout"]);
    assert.ok(signals.slice(1).every((signal) => signal.aborted));
  }
});

test("configured live sources stay disabled and the handler performs no fetch", async (t) => {
  const previousMode = process.env.NEWS_MODE;
  process.env.NEWS_MODE = "live";
  t.after(() => {
    if (previousMode === undefined) delete process.env.NEWS_MODE;
    else process.env.NEWS_MODE = previousMode;
  });
  const calls = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected fetch"); });
  const { status, headers, body } = await request();
  assert.equal(status, 503);
  assert.equal(headers["Cache-Control"], "no-store");
  assert.deepEqual(body.sources, { requested: 3, succeeded: 0, failed: 0, disabled: 3 });
  assert.ok(body.sourceResults.every((source) => source.status === "disabled" && source.startedAt === null));
  assert.equal(calls.mock.callCount(), 0);
});

test("mock-approved live source enforces field approval and proposed cache policy", async () => {
  const approved = { ...aurora, approved: true, fields: ["title", "url"] };
  const unapproved = { ...tideline, approved: true, fields: ["title"] };
  const transport = (source) => {
    assert.equal(source.id, approved.id);
    return new Response(rss("<item><title>Title</title><link>https://example.test/article</link>" +
      "<pubDate>2026-12-10</pubDate><description>Not approved</description></item>"));
  };
  const live = (sources) => fixtureHandler(sources, transport, { mode: () => "live" });
  const complete = await request(live([approved]));
  assert.equal(complete.headers["Cache-Control"], "public, max-age=0, s-maxage=300");
  assert.equal(complete.body.articles[0].summary, "");
  assert.equal(complete.body.articles[0].publishedAt, "");
  const partial = await request(live([approved, unapproved]));
  assert.equal(partial.headers["Cache-Control"], "no-store");
  assert.equal(partial.body.sourceResults[1].status, "disabled");
});

test("supports GET only and the release includes just the news route", async () => {
  const result = await request(newsHandler, "POST");
  assert.equal(result.status, 405);
  assert.equal(result.headers.Allow, "GET");

  const root = join(__dirname, "..");
  function apiFiles(relativePath) {
    return readdirSync(join(root, "api", relativePath), { withFileTypes: true }).flatMap((file) => {
      const path = join(relativePath, file.name);
      return file.isDirectory() ? apiFiles(path) : [path];
    });
  }
  assert.deepEqual(apiFiles(""), ["news.js"]);
  const client = readFileSync(join(root, "index.html"), "utf8") +
    readFileSync(join(root, "script.js"), "utf8");
  assert.doesNotMatch(client, /Deep Read|Web Explorer|Junior Job Scout|\/api\/(?:scrape|crawl|jobs)/i);
});
