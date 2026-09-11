const FIRECRAWL_ENDPOINT = "https://api.firecrawl.dev/v2/scrape";
const CONTENT_LIMIT = 6000;

function isPrivateHostname(hostname) {
  const name = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (name === "localhost" || name === "::1" || name.endsWith(".local")) return true;

  const parts = name.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return (
      name === "0:0:0:0:0:0:0:1" ||
      (name.includes(":") && (name.startsWith("fe80:") || name.startsWith("fc") || name.startsWith("fd")))
    );
  }

  return (
    parts[0] === 10 ||
    parts[0] === 127 ||
    parts[0] === 0 ||
    (parts[0] === 169 && parts[1] === 254) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
  );
}

function validateUrl(value) {
  if (typeof value !== "string" || !value.trim()) throw new Error("A webpage URL is required.");

  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error("Enter a valid webpage URL beginning with http:// or https://.");
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Only http:// and https:// webpage URLs are allowed.");
  }
  if (parsed.username || parsed.password || isPrivateHostname(parsed.hostname)) {
    throw new Error("Enter a public webpage URL without credentials.");
  }

  return parsed;
}

function limitContent(value) {
  if (typeof value !== "string") return "";
  const cleaned = value
    .replace(/!\[[^\]]*\]\(data:[^)]+\)/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleaned.length > CONTENT_LIMIT ? `${cleaned.slice(0, CONTENT_LIMIT).trimEnd()}\n\n…` : cleaned;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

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

module.exports = async function handler(request, response) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return response.status(405).json({ error: "Use POST to retrieve one webpage." });
  }

  let pageUrl;
  try {
    pageUrl = validateUrl(readRequestBody(request).url);
  } catch (error) {
    return response.status(400).json({ error: error.message });
  }

  const apiKey = process.env.FIRECRAWL_API_KEY;
  if (!apiKey) {
    return response.status(503).json({
      error: "Deep Read is not configured yet. Add the Firecrawl API key and try again.",
    });
  }

  try {
    const firecrawlResponse = await fetch(FIRECRAWL_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        url: pageUrl.href,
        formats: ["markdown"],
        onlyMainContent: true,
        timeout: 30000,
      }),
      signal: AbortSignal.timeout(40000),
    });
    const payload = await readJson(firecrawlResponse);

    if (!firecrawlResponse.ok || payload.success === false || !payload.data) {
      const rateLimited = firecrawlResponse.status === 429;
      return response.status(rateLimited ? 429 : 502).json({
        error: rateLimited
          ? "Firecrawl is busy or its usage limit was reached. Please retry shortly."
          : "Firecrawl could not retrieve this page. Please try again or open the original article.",
      });
    }

    const metadata = payload.data.metadata || {};
    let resultUrl = pageUrl.href;
    try {
      const returnedUrl = new URL(metadata.sourceURL || metadata.url || pageUrl.href);
      if (["http:", "https:"].includes(returnedUrl.protocol)) resultUrl = returnedUrl.href;
    } catch {
      // Keep the validated request URL as the safe fallback.
    }
    let resultDomain = pageUrl.hostname.replace(/^www\./, "");
    try {
      resultDomain = new URL(resultUrl).hostname.replace(/^www\./, "");
    } catch {
      // Keep the validated request domain as the safe fallback.
    }

    return response.status(200).json({
      title: metadata.title || pageUrl.hostname,
      domain: resultDomain,
      url: resultUrl,
      description: metadata.description || "",
      content: limitContent(payload.data.markdown),
    });
  } catch {
    return response.status(502).json({
      error: "Deep Read could not contact Firecrawl. Please try again shortly.",
    });
  }
};

module.exports._test = { isPrivateHostname, limitContent, validateUrl };
