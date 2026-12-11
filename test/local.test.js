const assert = require("node:assert/strict");
const { once } = require("node:events");
const { request } = require("node:http");
const test = require("node:test");
const { createLocalServer, host } = require("../server/local");

async function setup(t) {
  const previousMode = process.env.NEWS_MODE;
  delete process.env.NEWS_MODE;
  const server = createLocalServer();
  server.listen(0, host);
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    if (previousMode === undefined) delete process.env.NEWS_MODE;
    else process.env.NEWS_MODE = previousMode;
  });
  return server.address();
}

function get(address, path, options = {}) {
  return new Promise((resolve, reject) => {
    const client = request({ hostname: address.address, port: address.port, path, ...options }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks).toString(),
      }));
      response.on("error", reject);
    });
    client.on("error", reject);
    client.end();
  });
}

test("loopback launcher serves the explicit asset list and runs the real demo handler", async (t) => {
  t.mock.method(globalThis, "fetch", () => { throw new Error("upstream fetch attempted"); });
  const address = await setup(t);
  assert.equal(address.address, "127.0.0.1");
  for (const [path, type] of [
    ["/", "text/html"],
    ["/style.css", "text/css"],
    ["/script.js", "text/javascript"],
    ["/api/news", "application/json"],
  ]) {
    const result = await get(address, path);
    assert.equal(result.status, 200);
    assert.ok(result.headers["content-type"].startsWith(type));
    assert.equal(result.headers["x-content-type-options"], "nosniff");
    assert.match(result.headers["content-security-policy"], /connect-src 'self'/);
    if (path === "/api/news") {
      const body = JSON.parse(result.body);
      assert.equal(body.mode, "demo");
      assert.equal(body.articles.length, 6);
      assert.equal(body.sources.succeeded, 3);
    }
  }
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});

test("unknown paths and private files are outside the launcher's public allowlist", async (t) => {
  const address = await setup(t);
  const targets = [
    "/missing", "/.env", "/.env.local", "/.env.example", "/.git/HEAD",
    "/package.json", "/package-lock.json", "/node_modules/", "/docs/release-decisions.md",
    "/server/local.js", "/lib/news/fixtures/aurora.rss.xml", "/api/",
    "/api/scrape", "/api/crawl/status", "/api/jobs/scan",
    "/../script.js", "/%2e%2e/script.js", "/%2e%2e%2f.env.local", "/api/%2e%2e/style.css",
    "/%73cript.js", "//style.css", "/..\\style.css", "http://localhost/script.js",
  ];
  for (const path of targets) {
    const result = await get(address, path);
    assert.equal(result.status, 404, path);
    assert.equal(result.body, "Not found.\n", path);
  }
});

test("launcher rejects a non-loopback Host and responds explicitly to unsupported methods", async (t) => {
  const address = await setup(t);
  const disallowed = await get(address, "/", { headers: { Host: "unrelated.example" } });
  assert.equal(disallowed.status, 421);

  const staticHead = await get(address, "/", { method: "HEAD" });
  assert.equal(staticHead.status, 200);
  assert.equal(staticHead.body, "");

  const staticPost = await get(address, "/", { method: "POST" });
  assert.equal(staticPost.status, 405);
  assert.equal(staticPost.headers.allow, "GET, HEAD");

  const apiPost = await get(address, "/api/news", { method: "POST" });
  assert.equal(apiPost.status, 405);
  assert.equal(apiPost.headers.allow, "GET");
});

test("query parameters cannot change mode or inject a collection target", async (t) => {
  const calls = t.mock.method(globalThis, "fetch", () => { throw new Error("upstream fetch attempted"); });
  const address = await setup(t);
  const reply = await get(address, "/api/news?mode=live&url=https%3A%2F%2Fexample.test&scenario=fail");
  assert.equal(reply.status, 200);
  const body = JSON.parse(reply.body);
  assert.equal(body.mode, "demo");
  assert.equal(body.articles.length, 6);
  assert.equal(calls.mock.callCount(), 0);
});
