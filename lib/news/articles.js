const { createHash } = require("node:crypto");

const xmlEntities = { amp: "&", apos: "'", gt: ">", lt: "<", quot: '"' };
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function textValue(value) {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (value && typeof value === "object") {
    return textValue(value["#text"] ?? value["#cdata"] ?? value["@_href"]);
  }
  return "";
}

function decodeEntities(value, html = false) {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|apos|gt|lt|nbsp|quot);/gi, (match, entity) => {
    if (entity === "nbsp" && html) return " ";
    if (entity[0] !== "#") return xmlEntities[entity] ?? match;
    const hex = entity[1].toLowerCase() === "x";
    const codePoint = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    const allowed = codePoint === 9 || codePoint === 10 || codePoint === 13 ||
      (codePoint >= 32 && codePoint <= 0x10ffff &&
        !(codePoint >= 0xd800 && codePoint <= 0xdfff) && codePoint !== 0xfffe && codePoint !== 0xffff);
    return allowed ? String.fromCodePoint(codePoint) : match;
  });
}

function stripMarkup(markup) {
  const parts = [];
  let cursor = 0;
  let hiddenTag = "";
  for (const match of markup.matchAll(/<(\/?)([a-z][a-z\d:-]*)\b[^<>]*>/gi)) {
    if (!hiddenTag) parts.push(markup.slice(cursor, match.index), " ");
    const tag = match[2].toLowerCase();
    if (hiddenTag === tag && match[1]) hiddenTag = "";
    else if (!hiddenTag && !match[1] && (tag === "script" || tag === "style")) hiddenTag = tag;
    cursor = match.index + match[0].length;
  }
  if (!hiddenTag) parts.push(markup.slice(cursor));
  return parts.join("");
}

function cleanText(value, maxLength) {
  const raw = textValue(value);
  const markup = value?.["#cdata"] === raw ? raw : decodeEntities(raw);
  const compact = decodeEntities(stripMarkup(markup), true)
    .replace(/\s+/g, " ").replace(/\s+([.,!?;:])/g, "$1").trim();

  if (compact.length <= maxLength) return compact;
  return compact.slice(0, maxLength - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + "…";
}

function calendarDate(year, month, day) {
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= monthDays[month - 1];
}

function normalizeDate(value) {
  const raw = textValue(value);
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/);
  const rss = raw.match(/^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), )?(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)? (?:GMT|UT|UTC|[+-](?:[01]\d|2[0-3])[0-5]\d)$/);
  if (!iso && !rss) return "";

  const valid = iso
    ? calendarDate(Number(iso[1]), Number(iso[2]), Number(iso[3]))
    : calendarDate(Number(rss[3]), months.indexOf(rss[2]) + 1, Number(rss[1]));
  const timestamp = valid ? Date.parse(raw) : NaN;
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : "";
}

function canonicalUrl(value, trackingParameters = [], maxLength = 2_048) {
  const raw = value.trim();
  if (raw.length > maxLength || !/^https?:\/\/[^/?#\\\s]/i.test(raw) ||
      /[\u0000-\u0020\u007F\\]|%(?![\da-f]{2})/i.test(raw)) return "";

  let url;
  try {
    url = new URL(raw);
  } catch {
    return "";
  }
  const authority = raw.slice(raw.indexOf("//") + 2).split(/[/?#]/, 1)[0];
  if (url.username || url.password || authority.includes("@")) return "";
  url.hash = "";

  if (url.search && trackingParameters.length) {
    const parameters = url.search.slice(1).split("&");
    const retained = parameters.filter((parameter) => {
      const key = new URLSearchParams(parameter).keys().next().value;
      return !trackingParameters.includes(key);
    });
    if (retained.length !== parameters.length) url.search = retained.join("&");
  }
  return url.href.length <= maxLength ? url.href : "";
}

function readLink(item, source, limits) {
  const links = [item.link ?? []].flat();
  for (const link of links) {
    if (link?.["@_rel"] && link["@_rel"] !== "alternate") continue;
    const url = canonicalUrl(decodeEntities(textValue(link)), source.trackingParameters, limits.urlLength);
    if (url) return url;
  }
  return "";
}

function normalizeArticle(source, item, limits) {
  if (!item || typeof item !== "object") return null;
  const url = readLink(item, source, limits);
  if (!url) return null;

  const guid = source.fields.includes("identifier")
    ? decodeEntities(textValue(item.guid ?? item.id)).trim()
    : "";
  const article = {
    id: createHash("sha256").update(url).digest("hex"),
    source: source.name,
    title: cleanText(item.title, limits.titleLength) || "Untitled story",
    url,
    publishedAt: source.fields.includes("publishedAt")
      ? normalizeDate(item.pubDate ?? item.published ?? item.updated ?? item.date)
      : "",
    summary: source.fields.includes("summary")
      ? cleanText(item.description ?? item.summary, limits.summaryLength)
      : "",
  };
  return { article, guid: guid.length <= limits.identifierLength ? guid : "" };
}

function compareText(first, second) {
  return first === second ? 0 : first < second ? -1 : 1;
}

function compareArticles(first, second) {
  const firstTime = first.publishedAt ? Date.parse(first.publishedAt) : -Infinity;
  const secondTime = second.publishedAt ? Date.parse(second.publishedAt) : -Infinity;
  if (firstTime !== secondTime) return firstTime > secondTime ? -1 : 1;

  return compareText(first.url, second.url) ||
    compareText(first.source, second.source) ||
    compareText(first.title, second.title) ||
    compareText(first.summary, second.summary);
}

function findGroup(group) {
  while (group.parent) {
    if (group.parent.parent) group.parent = group.parent.parent;
    group = group.parent;
  }
  return group;
}

function joinGroups(first, second) {
  if (first === second) return first;
  if (compareArticles(first.article, second.article) <= 0) {
    second.parent = first;
    return first;
  }
  first.parent = second;
  return second;
}

function selectSourceArticles(source, entries, limits) {
  const byUrl = new Map();
  const byGuid = new Map();
  const groups = [];

  for (const entry of entries) {
    const normalized = normalizeArticle(source, entry, limits);
    if (!normalized) continue;
    const { article, guid } = normalized;
    let group = { article, parent: null };
    groups.push(group);

    if (byUrl.has(article.url)) group = joinGroups(group, findGroup(byUrl.get(article.url)));
    if (guid && byGuid.has(guid)) group = joinGroups(group, findGroup(byGuid.get(guid)));
    byUrl.set(article.url, group);
    if (guid) byGuid.set(guid, group);
  }

  const articles = groups.filter((group) => !group.parent).map(({ article }) => article);
  articles.sort(compareArticles);
  return {
    articles: articles.slice(0, limits.articlesPerSource),
    uniqueCount: articles.length,
    validCount: groups.length,
  };
}

function mergeArticles(perSourceArticles, limit) {
  const sorted = perSourceArticles.flat().sort(compareArticles);
  const unique = new Map();
  for (const article of sorted) {
    if (!unique.has(article.id)) unique.set(article.id, article);
    if (unique.size === limit) break;
  }
  return [...unique.values()];
}

module.exports = { canonicalUrl, normalizeArticle, normalizeDate, selectSourceArticles, mergeArticles };
