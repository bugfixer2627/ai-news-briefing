const FIRECRAWL_CRAWL_ENDPOINT = "https://api.firecrawl.dev/v2/crawl";
const PAGE_LIMIT = 25;
const { validateUrl } = require("./_shared/url");

const DOWNLOAD_EXTENSION = /\.(?:pdf|zip|rar|7z|docx?|xlsx?|pptx?|csv)(?:$|\/)/i;
const ACCESS_PATH = /\/(?:login|log-in|signin|sign-in|signup|sign-up|account|auth)(?:\/|$)/i;

function readRequestBody(request) {
  if (typeof request.body === "string") {
    try {
      return JSON.parse(request.body);
    } catch {
      return {};
    }
  }
  return request.body && typeof request.body === "object" ? request.body : {};
}

function validateDepth(value) {
  const depth = Number(value);
  if (!Number.isInteger(depth) || depth < 1 || depth > 3) {
    throw new Error("Crawl depth must be 1, 2, or 3.");
  }
  return depth;
}

function validateCrawlUrl(value) {
  const pageUrl = validateUrl(value);
  if (DOWNLOAD_EXTENSION.test(pageUrl.pathname)) {
    throw new Error("Enter a webpage URL rather than a downloadable file.");
  }
  if (ACCESS_PATH.test(pageUrl.pathname)) {
    throw new Error("Choose a public page that does not require signing in.");
  }
  return pageUrl;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

module.exports = async function handler(request, response) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return response.status(405).json({ error: "Use POST to start a site exploration." });
  }

  let pageUrl;
  let depth;
  try {
    const body = readRequestBody(request);
    pageUrl = validateCrawlUrl(body.url);
    depth = validateDepth(body.depth);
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
    const firecrawlResponse = await fetch(FIRECRAWL_CRAWL_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        url: pageUrl.href,
        maxDiscoveryDepth: depth,
        sitemap: "skip",
        crawlEntireDomain: true,
        allowExternalLinks: false,
        allowSubdomains: false,
        ignoreQueryParameters: true,
        ignoreRobotsTxt: false,
        limit: PAGE_LIMIT,
        excludePaths: [
          ".*/(login|log-in|signin|sign-in|signup|sign-up|account|auth)(/.*)?$",
          ".*\\.(pdf|zip|rar|7z|doc|docx|xls|xlsx|ppt|pptx|csv)$",
        ],
        scrapeOptions: {
          formats: ["markdown"],
          onlyMainContent: true,
          onlyCleanContent: true,
          removeBase64Images: true,
        },
      }),
      signal: AbortSignal.timeout(30000),
    });
    const payload = await readJson(firecrawlResponse);

    if (!firecrawlResponse.ok || payload.success === false || !payload.id) {
      const rateLimited = firecrawlResponse.status === 429;
      return response.status(rateLimited ? 429 : 502).json({
        error: rateLimited
          ? "Firecrawl is busy or its usage limit was reached. Please retry shortly."
          : "Firecrawl could not start this site exploration. Please try another public site.",
      });
    }

    return response.status(202).json({
      id: payload.id,
      startingUrl: pageUrl.href,
      depth,
      limit: PAGE_LIMIT,
      status: "scraping",
    });
  } catch {
    return response.status(502).json({
      error: "Site exploration could not contact Firecrawl. Please try again shortly.",
    });
  }
};

module.exports._test = {
  ACCESS_PATH,
  DOWNLOAD_EXTENSION,
  PAGE_LIMIT,
  validateCrawlUrl,
  validateDepth,
};
