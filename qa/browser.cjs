const assert = require("node:assert/strict");
const { once } = require("node:events");
const { join } = require("node:path");
const test = require("node:test");
const { chromium, devices } = require("playwright");
const news = require("../api/news");
const { fetchDemo } = require("../lib/news/demo");
const { createLocalServer, host } = require("../server/local");

const screenshotDirectory = process.env.BRIEFING_SCREENSHOTS;
let browser;
let serverFetches = 0;
const originalFetch = globalThis.fetch;

test.before(async () => {
  browser = await chromium.launch({ channel: process.env.BRIEFING_BROWSER_CHANNEL || undefined });
  process.env.NEWS_MODE = "demo";
  globalThis.fetch = () => {
    serverFetches += 1;
    throw new Error("The fixture server attempted an outbound fetch.");
  };
});

test.after(async () => {
  globalThis.fetch = originalFetch;
  await browser?.close();
  assert.equal(serverFetches, 0);
});

async function openBriefing(t, { handleNews, mobile = false } = {}) {
  const server = createLocalServer({ handleNews });
  server.listen(0, host);
  await once(server, "listening");
  const origin = "http://" + host + ":" + server.address().port;
  const viewport = mobile ? devices["iPhone 13"] : { viewport: { width: 1440, height: 1100 } };
  const context = await browser.newContext({
    ...viewport, serviceWorkers: "block", reducedMotion: "reduce", locale: "en-US",
  });
  const external = [];
  const errors = [];
  const apiRequests = [];
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external.push(url.hostname);
      await route.abort();
      return;
    }
    await route.continue();
  });

  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/news") apiRequests.push(request.url());
  });
  t.after(async () => {
    await context.close();
    await new Promise((resolve) => server.close(resolve));
    assert.deepEqual(external, [], "Fixture page attempted external requests");
    assert.deepEqual(errors, [], "Page emitted uncaught script errors");
  });

  const response = await page.goto(origin);
  assert.equal(response.status(), 200);
  await page.getByRole("heading", { level: 1, name: /AI news briefing/ }).waitFor();
  return { page, apiRequests };
}

async function collect(page, name, status) {
  const response = page.waitForResponse((item) =>
    new URL(item.url()).pathname === "/api/news" && item.request().method() === "GET"
  );
  await page.getByRole("button", { name }).click();
  const result = await response;
  assert.equal(result.status(), status);
  return result.json();
}

async function checkCards(page, count, total = count) {
  await page.getByText(count + " of " + total + " stories shown", { exact: true }).waitFor();
  assert.equal(await page.locator(".article-card").count(), count);
}

async function capture(page, filename, fullPage = false) {
  if (screenshotDirectory) {
    await page.screenshot({ path: join(screenshotDirectory, filename), fullPage, animations: "disabled", scale: "css" });
  }
}

test("desktop loads keylessly, preserves newest-first cards and filters locally", async (t) => {
  const { page, apiRequests } = await openBriefing(t);
  assert.equal(await page.locator("#briefing-mode").textContent(), "Demo mode");
  assert.equal(await page.locator(".article-card").count(), 0);
  assert.equal(apiRequests.length, 0);
  const briefing = await collect(page, "Load briefing", 200);
  await checkCards(page, 6);
  assert.deepEqual(briefing.sourceResults.map(({ status }) => status), ["ok", "ok", "ok"]);
  assert.equal(await page.locator("#story-count").textContent(), "6");
  assert.equal(await page.locator("#source-count").textContent(), "3 of 3");
  assert.equal(await page.locator("#briefing-time time").getAttribute("datetime"), briefing.generatedAt);
  assert.deepEqual(await page.locator(".article-card h4").allTextContents(), briefing.articles.map(({ title }) => title));
  assert.equal(await page.locator(".article-card time").first().getAttribute("datetime"), briefing.articles[0].publishedAt);
  assert.equal(await page.locator(".article-card a").count(), 0);
  assert.deepEqual(await page.locator(".sample-domain").allTextContents(),
    briefing.articles.map(({ url }) => new URL(url).hostname));
  await capture(page, "briefing-desktop.png");

  await page.getByLabel("Source", { exact: true }).selectOption({ label: "Aurora Research Desk" });
  await checkCards(page, 2, 6);
  await page.getByRole("searchbox").fill("calibration");
  await checkCards(page, 1, 6);
  await page.getByRole("searchbox").fill("no fixture contains this phrase");
  await checkCards(page, 0, 6);
  await page.getByText("No stories match your filters.", { exact: false }).waitFor();
  await page.getByRole("button", { name: "Reset filters" }).click();
  await checkCards(page, 6);
  assert.equal(await page.getByRole("searchbox").inputValue(), "");
  assert.equal(await page.getByLabel("Source", { exact: true }).inputValue(), "");
  assert.equal(apiRequests.length, 1);
});

test("partial outage, failed refresh, retry and repeated refresh use the same handler", async (t) => {
  let scenario = "partial";
  let unblock;
  let refreshGate;
  const transport = async (source, signal) => {
    if (refreshGate) await refreshGate;
    if (scenario === "failed" || (scenario === "partial" && source.id === "tideline")) {
      return new Response(null, { status: 503 });
    }
    return fetchDemo(source, signal);
  };
  const { page, apiRequests } = await openBriefing(t, {
    handleNews: news.createNewsHandler({ mode: () => "demo", transport }),
  });
  const partial = await collect(page, "Load briefing", 200);
  await checkCards(page, 4);
  await page.locator('#news-status[data-state="partial"]').waitFor();
  assert.equal(await page.locator("#source-count").textContent(), "2 of 3");
  assert.equal(await page.locator('.source-item[data-state="unavailable"]').count(), 1);

  scenario = "failed";
  const failed = await collect(page, "Refresh briefing", 502);
  assert.equal(failed.articles.length, 0);
  await page.getByText("Showing previously retrieved stories.", { exact: false }).waitFor();
  await checkCards(page, 4);
  assert.equal(await page.locator("#source-count").textContent(), "0 of 3");
  assert.equal(await page.locator("#briefing-time time").getAttribute("datetime"), partial.generatedAt);

  scenario = "normal";
  refreshGate = new Promise((resolve) => { unblock = resolve; });
  t.after(() => unblock?.());
  const retryResponse = page.waitForResponse((item) => new URL(item.url()).pathname === "/api/news");
  await page.getByRole("button", { name: "Retry briefing" }).click();
  await page.getByText("Previously retrieved stories are still available.", { exact: false }).waitFor();
  await page.locator("#load-news").evaluate((button) => {
    button.click();
    button.click();
  });
  await checkCards(page, 4);
  assert.equal(apiRequests.length, 3);
  unblock();
  const recovered = await retryResponse;
  assert.equal(recovered.status(), 200);
  await checkCards(page, 6);
  assert.equal(apiRequests.length, 3);

  await collect(page, "Refresh briefing", 200);
  await checkCards(page, 6);
  assert.equal(apiRequests.length, 4);
});

test("first-load failure is recoverable and unavailable, empty and disabled sources stay distinct", async (t) => {
  let failure = true;
  let allowFailure;
  const firstAttempt = new Promise((resolve) => { allowFailure = resolve; });
  const fixtures = news.createNewsHandler({
    mode: () => "demo",
    transport: async (source, signal) => {
      if (failure) {
        await firstAttempt;
        return new Response(null, { status: 503 });
      }
      return source.id === "tideline"
        ? new Response("<feed xmlns='http://www.w3.org/2005/Atom'/>") : fetchDemo(source, signal);
    },
  });
  let chosen = fixtures;
  const { page } = await openBriefing(t, { handleNews: (request, response) => chosen(request, response) });
  t.after(() => allowFailure?.());
  const initialResponse = page.waitForResponse((item) => new URL(item.url()).pathname === "/api/news");
  await page.getByRole("button", { name: "Load briefing" }).click();
  await page.getByText("Loading the briefing…", { exact: true }).waitFor();
  assert.equal(await page.locator(".article-card").count(), 0);
  allowFailure();
  assert.equal((await initialResponse).status(), 502);
  await page.locator('#news-status[data-state="error"]').waitFor();
  assert.equal(await page.locator(".article-card").count(), 0);
  assert.equal(await page.locator("#story-count").textContent(), "0");
  assert.equal(await page.locator('.source-item[data-state="unavailable"]').count(), 3);
  failure = false;
  await collect(page, "Retry briefing", 200);
  await checkCards(page, 4);
  assert.equal(await page.locator("#source-count").textContent(), "3 of 3");
  assert.equal(await page.locator('.source-item[data-state="empty"]').count(), 1);
  chosen = news.createNewsHandler({ mode: () => "live" });
  await collect(page, "Refresh briefing", 503);
  await page.locator('.source-item[data-state="disabled"]').first().waitFor();
  assert.equal(await page.locator('.source-item[data-state="disabled"]').count(), 3);
  await checkCards(page, 4);
  await page.reload();
  await collect(page, "Load briefing", 503);
  await page.getByText("Live disabled", { exact: true }).waitFor();
  assert.equal(await page.locator(".article-card").count(), 0);
});

test("mobile layout, reduced motion, keyboard navigation and text contrast", async (t) => {
  const { page } = await openBriefing(t, { mobile: true });
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to main content" });
  assert.equal(await skip.evaluate((node) => node === document.activeElement), true);
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("main").evaluate((node) => node === document.activeElement), true);
  await page.keyboard.press("Tab");
  const load = page.getByRole("button", { name: "Load briefing" });
  assert.equal(await load.evaluate((node) => node === document.activeElement), true);
  assert.notEqual(await load.evaluate((node) => getComputedStyle(node).outlineStyle), "none");
  await page.keyboard.press("Enter");
  await checkCards(page, 6);
  await page.keyboard.press("Tab");
  assert.equal(await page.getByRole("searchbox").evaluate((node) => node === document.activeElement), true);
  await page.keyboard.press("Tab");
  assert.equal(await page.getByRole("combobox", { name: "Source" }).evaluate((node) => node === document.activeElement), true);
  await page.keyboard.press("Tab");
  assert.equal(await page.getByRole("button", { name: "Reset filters" }).evaluate((node) => node === document.activeElement), true);
  await page.keyboard.press("Enter");
  assert.equal(await page.getByRole("searchbox").evaluate((node) => node === document.activeElement), true);
  assert.equal(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches), true);

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const contrast = await page.evaluate(() => {
    const luminance = (color) => {
      const channels = color.match(/\d+/g).slice(0, 3).map((value) => Number(value) / 255);
      const [r, g, b] = channels.map((value) =>
        value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    return [
      [".article-summary", ".article-card"],
      [".article-date", ".article-card"],
      [".sample-domain", ".article-card"],
      [".source-state", ".source-item"],
      [".filter-field label", ".controls"],
      [".primary-button", ".primary-button"],
    ].map(([selector, surface]) => {
      const fg = luminance(getComputedStyle(document.querySelector(selector)).color);
      const bg = luminance(getComputedStyle(document.querySelector(surface)).backgroundColor);
      return [selector, (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)];
    });
  });
  assert.ok(contrast.every(([, ratio]) => ratio >= 4.5), JSON.stringify(contrast));
  console.log("Contrast ratios:", JSON.stringify(contrast.map(([name, ratio]) => [name, Number(ratio.toFixed(2))])));
  await page.getByRole("searchbox").blur();
  await page.evaluate(() => scrollTo(0, 0));
  await capture(page, "briefing-mobile.png", true);
});
