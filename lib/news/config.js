const limits = Object.freeze({
  responseBytes: 512 * 1024,
  sourceTimeoutMs: 6_000,
  collectionTimeoutMs: 8_000,
  xmlDepth: 32,
  xmlElements: 8_000,
  xmlTagLength: 2_048,
  articlesPerSource: 6,
  totalArticles: 18,
  titleLength: 300,
  summaryLength: 700,
  urlLength: 2_048,
  identifierLength: 512,
});

// A source needs both a release decision and field approval before any live fetch.
const liveSources = Object.freeze([
  {
    id: "wired",
    name: "WIRED",
    url: "https://www.wired.com/feed/tag/ai/latest/rss",
    approved: false,
    fields: [],
  },
  {
    id: "techcrunch",
    name: "TechCrunch",
    url: "https://techcrunch.com/category/artificial-intelligence/feed/",
    approved: false,
    fields: [],
  },
  {
    id: "venturebeat",
    name: "VentureBeat",
    url: "https://venturebeat.com/category/ai/feed/",
    approved: false,
    fields: [],
  },
]);

module.exports = { limits, liveSources };
