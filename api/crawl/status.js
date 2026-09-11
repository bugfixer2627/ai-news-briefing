const FIRECRAWL_API_ORIGIN = "https://api.firecrawl.dev";
const PAGE_LIMIT = 25;
const EXCERPT_LIMIT = 360;
const { validateUrl } = require("../_shared/url");

const CRAWL_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOWNLOAD_EXTENSION = /\.(?:pdf|zip|rar|7z|docx?|xlsx?|pptx?|csv)$/i;
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);

function readQuery(request, name) {
  const direct = request.query && request.query[name];
  if (Array.isArray(direct)) return direct[0];
  if (typeof direct === "string") return direct;

  try {
    return new URL(request.url, "http://localhost").searchParams.get(name);
  } catch {
    return null;
  }
}

function cleanText(value) {
  if (typeof value !== "string") return "";
  return value
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/(?:^|\s)[#>*_~`-]+(?=\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function limitExcerpt(value) {
  const cleaned = cleanText(value);
  if (!cleaned) return "No readable excerpt was returned.";
  if (cleaned.length <= EXCERPT_LIMIT) return cleaned;
  const shortened = cleaned.slice(0, EXCERPT_LIMIT + 1);
  const lastSpace = shortened.lastIndexOf(" ");
  return `${shortened.slice(0, lastSpace > 240 ? lastSpace : EXCERPT_LIMIT).trimEnd()}…`;
}

function comparableHostname(hostname) {
  return hostname.toLowerCase().replace(/^www\./, "");
}

function normalizePage(item, startingUrl) {
  if (!item || typeof item !== "object") return null;
  const metadata = item.metadata && typeof item.metadata === "object" ? item.metadata : {};
  const candidate = metadata.sourceURL || metadata.url;
  if (typeof candidate !== "string") return null;

  let pageUrl;
  try {
    pageUrl = validateUrl(candidate);
  } catch {
    return null;
  }

  if (comparableHostname(pageUrl.hostname) !== comparableHostname(startingUrl.hostname)) return null;
  if (DOWNLOAD_EXTENSION.test(pageUrl.pathname)) return null;
  pageUrl.hash = "";

  return {
    title: cleanText(metadata.title) || pageUrl.pathname.split("/").filter(Boolean).at(-1) || pageUrl.hostname,
    url: pageUrl.href,
    excerpt: limitExcerpt(item.markdown),
  };
}

function normalizePages(items, startingUrl) {
  const seen = new Set();
  const pages = [];

  for (const item of Array.isArray(items) ? items : []) {
    const page = normalizePage(item, startingUrl);
    if (!page || seen.has(page.url)) continue;
    seen.add(page.url);
    pages.push(page);
    if (pages.length === PAGE_LIMIT) break;
  }

  return pages;
}

function validateNextUrl(value, crawlId) {
  if (typeof value !== "string") return null;
  try {
    const nextUrl = new URL(value);
    if (nextUrl.origin !== FIRECRAWL_API_ORIGIN) return null;
    if (!nextUrl.pathname.startsWith(`/v2/crawl/${crawlId}`)) return null;
    return nextUrl.href;
  } catch {
    return null;
  }
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

async function fetchFirecrawlPage(url, apiKey) {
  const firecrawlResponse = await fetch(url, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(30000),
  });
  const payload = await readJson(firecrawlResponse);
  return { firecrawlResponse, payload };
}

async function collectCompletedData(firstPayload, crawlId, apiKey) {
  const items = Array.isArray(firstPayload.data) ? [...firstPayload.data] : [];
  let nextUrl = validateNextUrl(firstPayload.next, crawlId);
  let requests = 0;

  while (nextUrl && items.length < PAGE_LIMIT && requests < 3) {
    requests += 1;
    const { firecrawlResponse, payload } = await fetchFirecrawlPage(nextUrl, apiKey);
    if (!firecrawlResponse.ok) break;
    if (Array.isArray(payload.data)) items.push(...payload.data);
    nextUrl = validateNextUrl(payload.next, crawlId);
  }

  return items.slice(0, PAGE_LIMIT);
}

function safeCount(value) {
  const count = Number(value);
  return Number.isFinite(count) && count > 0 ? Math.min(Math.floor(count), PAGE_LIMIT) : 0;
}

module.exports = async function handler(request, response) {
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    return response.status(405).json({ error: "Use GET to check a site exploration." });
  }

  const crawlId = readQuery(request, "id");
  if (!CRAWL_ID_PATTERN.test(crawlId || "")) {
    return response.status(400).json({ error: "A valid crawl ID is required." });
  }

  let startingUrl;
  try {
    startingUrl = validateUrl(readQuery(request, "url"));
  } catch (error) {
    return response.status(400).json({ error: error.message });
  }

  const apiKey = process.env.FIRECRAWL_API_KEY;
  if (!apiKey) {
    return response.status(503).json({
      error: "Site exploration is not configured yet. Add the Firecrawl API key and try again.",
    });
  }

  try {
    const { firecrawlResponse, payload } = await fetchFirecrawlPage(
      `${FIRECRAWL_API_ORIGIN}/v2/crawl/${crawlId}`,
      apiKey,
    );

    if (!firecrawlResponse.ok || !payload.status) {
      const rateLimited = firecrawlResponse.status === 429;
      return response.status(rateLimited ? 429 : 502).json({
        error: rateLimited
          ? "Firecrawl is busy or its usage limit was reached. Progress checking will resume when you retry."
          : "The site exploration status could not be retrieved. Please try again.",
      });
    }

    const status = String(payload.status).toLowerCase();
    const completed = safeCount(payload.completed);
    const total = safeCount(payload.total);
    let pages = [];

    if (TERMINAL_STATUSES.has(status)) {
      const items = await collectCompletedData(payload, crawlId, apiKey);
      pages = normalizePages(items, startingUrl);
    }

    const capReached = Number(payload.completed) >= PAGE_LIMIT || Number(payload.total) >= PAGE_LIMIT;
    const resultStatus = TERMINAL_STATUSES.has(status) ? status : "scraping";
    const message =
      resultStatus === "completed"
        ? capReached
          ? "Stopped at the 25-page classroom limit."
          : pages.length
            ? `Completed: ${pages.length} page${pages.length === 1 ? "" : "s"}.`
            : "The crawl completed, but no readable pages were returned."
        : resultStatus === "failed" || resultStatus === "cancelled"
          ? pages.length
            ? `The crawl ended early. ${pages.length} retrieved page${pages.length === 1 ? " is" : "s are"} available.`
            : "The crawl ended before any readable pages were returned."
          : completed
            ? `${completed} page${completed === 1 ? "" : "s"} retrieved...`
            : "Exploring site...";

    return response.status(200).json({
      status: resultStatus,
      completed,
      total,
      pages,
      pageCount: pages.length,
      capReached,
      message,
    });
  } catch {
    return response.status(502).json({
      error: "Site exploration could not contact Firecrawl. Please try again shortly.",
    });
  }
};

module.exports._test = {
  CRAWL_ID_PATTERN,
  EXCERPT_LIMIT,
  PAGE_LIMIT,
  cleanText,
  normalizePage,
  normalizePages,
  validateNextUrl,
};
