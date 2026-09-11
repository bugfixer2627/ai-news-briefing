const crypto = require("node:crypto");
const { XMLParser, XMLValidator } = require("fast-xml-parser");

const SOURCES = [
  { name: "WIRED", url: "https://www.wired.com/feed/tag/ai/latest/rss" },
  { name: "TechCrunch", url: "https://techcrunch.com/category/artificial-intelligence/feed/" },
  { name: "VentureBeat", url: "https://venturebeat.com/category/ai/feed/" },
];

const ITEMS_PER_SOURCE = 6;
const MAX_ARTICLES = 18;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  cdataPropName: "#cdata",
  textNodeName: "#text",
  removeNSPrefix: true,
  trimValues: true,
});

function asArray(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function textValue(value) {
  if (value === undefined || value === null) return "";
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (typeof value === "object") {
    return textValue(value["#text"] ?? value["#cdata"] ?? value["@_href"] ?? "");
  }
  return "";
}

function decodeEntities(value) {
  const entities = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"' };
  return value.replace(/&(#x[\da-f]+|#\d+|amp|apos|gt|lt|nbsp|quot);/gi, (match, entity) => {
    if (entity[0] !== "#") return entities[entity.toLowerCase()] ?? match;
    const radix = entity[1].toLowerCase() === "x" ? 16 : 10;
    const digits = radix === 16 ? entity.slice(2) : entity.slice(1);
    const codePoint = Number.parseInt(digits, radix);
    return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
      ? String.fromCodePoint(codePoint)
      : match;
  });
}

function cleanText(value, maxLength = 700) {
  const withoutMarkup = textValue(value)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  const compact = decodeEntities(withoutMarkup)
    .replace(/\s+/g, " ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .trim();
  return compact.length > maxLength ? `${compact.slice(0, maxLength).trimEnd()}…` : compact;
}

function normalizeDate(value) {
  const raw = textValue(value);
  if (!raw) return "";
  const timestamp = Date.parse(raw);
  return Number.isNaN(timestamp) ? "" : new Date(timestamp).toISOString();
}

function readLink(item) {
  const candidates = asArray(item.link);
  const preferred = candidates.find((link) => {
    if (typeof link === "string") return true;
    return !link?.["@_rel"] || link["@_rel"] === "alternate";
  });
  return textValue(preferred);
}

function stableId(source, item, url, title) {
  const seed = textValue(item.guid ?? item.id) || url || title;
  return crypto.createHash("sha256").update(`${source}:${seed}`).digest("hex").slice(0, 20);
}

function normalizeItem(source, item) {
  const title = cleanText(item.title, 300) || "Untitled story";
  const url = readLink(item);
  if (!url || !/^https?:\/\//i.test(url)) return null;

  return {
    id: stableId(source, item, url, title),
    source,
    title,
    url,
    publishedAt: normalizeDate(item.pubDate ?? item.published ?? item.updated ?? item.date),
    summary: cleanText(item.description ?? item.summary ?? item.encoded),
  };
}

function extractItems(document) {
  if (document?.rss?.channel) return asArray(document.rss.channel.item);
  if (document?.feed) return asArray(document.feed.entry);
  throw new Error("The response did not contain an RSS or Atom feed.");
}

async function fetchSource(source) {
  const response = await fetch(source.url, {
    headers: {
      Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9",
      "User-Agent": "AI-News-Assistant/1.0 RSS reader",
    },
    signal: AbortSignal.timeout(12000),
  });

  if (!response.ok) throw new Error(`Feed returned HTTP ${response.status}.`);

  const xml = await response.text();
  const validation = XMLValidator.validate(xml);
  if (validation !== true) throw new Error("Feed returned invalid XML.");

  const articles = extractItems(parser.parse(xml))
    .map((item) => normalizeItem(source.name, item))
    .filter(Boolean)
    .slice(0, ITEMS_PER_SOURCE);

  if (!articles.length) throw new Error("Feed contained no usable stories.");
  return articles;
}

module.exports = async function handler(request, response) {
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    return response.status(405).json({ error: "Use GET to load the news feeds." });
  }

  const results = await Promise.allSettled(SOURCES.map(fetchSource));
  const articles = [];
  const warnings = [];

  results.forEach((result, index) => {
    if (result.status === "fulfilled") articles.push(...result.value);
    else warnings.push(`${SOURCES[index].name} is temporarily unavailable.`);
  });

  articles.sort((first, second) => {
    const firstDate = Date.parse(first.publishedAt) || 0;
    const secondDate = Date.parse(second.publishedAt) || 0;
    return secondDate - firstDate;
  });

  if (!articles.length) {
    return response.status(502).json({
      error: "None of the news feeds are available right now.",
      articles: [],
      warnings,
    });
  }

  response.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=600");
  return response.status(200).json({
    articles: articles.slice(0, MAX_ARTICLES),
    warnings,
    sources: {
      requested: SOURCES.length,
      succeeded: SOURCES.length - warnings.length,
      failed: warnings.length,
    },
  });
};

module.exports._test = { cleanText, normalizeItem };
