const { limits: defaults, liveSources } = require("../lib/news/config");
const { demoSources, fetchDemo } = require("../lib/news/demo");
const { feedEntries, FeedXmlError } = require("../lib/news/xml");
const { mergeArticles, selectSourceArticles } = require("../lib/news/articles");
const { fetchLive, readFeed, SourceFailure, timeoutFailure, withDeadline } = require("../lib/news/transport");

const emptyResult = Object.freeze({
  articles: [],
  entryCount: 0,
  validCount: 0,
  uniqueCount: 0,
});

async function collectSource(source, options, deadline) {
  const { mode, transport, limits, now } = options;
  const diagnostic = { id: source.id, name: source.name, startedAt: null };
  let result = emptyResult;

  if (mode === "live" &&
      (source.approved !== true || !source.fields.includes("title") || !source.fields.includes("url"))) {
    diagnostic.status = "disabled";
    diagnostic.message = "This source is pending live collection approval.";
  } else {
    diagnostic.startedAt = now().toISOString();
    try {
      const timeLeft = deadline - performance.now();
      if (timeLeft <= 0) throw timeoutFailure();
      result = await withDeadline(async (signal) => {
        const xml = await readFeed(source, transport, signal, limits.responseBytes);
        signal.throwIfAborted();
        const entries = feedEntries(xml, limits);
        return { ...selectSourceArticles(source, entries, limits), entryCount: entries.length };
      }, Math.min(timeLeft, limits.sourceTimeoutMs));

      if (result.articles.length > 0) {
        diagnostic.status = "ok";
        diagnostic.message = "The feed was collected.";
      } else if (result.entryCount === 0) {
        diagnostic.status = "empty";
        diagnostic.message = "The feed is reachable and contains no entries.";
      } else {
        diagnostic.status = "invalid_entries";
        diagnostic.message = "The feed contained entries but none had usable article links.";
      }
    } catch (error) {
      if (error instanceof SourceFailure || error instanceof FeedXmlError) {
        diagnostic.status = error.status;
        diagnostic.message = error.message;
        Object.assign(diagnostic, error.details);
      } else {
        diagnostic.status = "network_error";
        diagnostic.message = "The feed could not be reached or its connection ended early.";
      }
    }
  }

  return {
    articles: result.articles,
    diagnostic: {
      ...diagnostic,
      finishedAt: now().toISOString(),
      entryCount: result.entryCount,
      validCount: result.validCount,
      uniqueCount: result.uniqueCount,
      returnedCount: result.articles.length,
    },
  };
}

function createNewsHandler({
  mode = () => process.env.NEWS_MODE === "live" ? "live" : "demo",
  sources,
  transport,
  limits = {},
  now = () => new Date(),
} = {}) {
  const processingLimits = { ...defaults, ...limits };

  return async function handler(request, response) {
    if (request.method !== "GET") {
      response.setHeader("Allow", "GET");
      response.setHeader("Cache-Control", "no-store");
      return response.status(405).json({ error: "Use GET to load the news feeds." });
    }

    const demo = mode() !== "live";
    const activeSources = sources ?? (demo ? demoSources : liveSources);
    const deadline = performance.now() + processingLimits.collectionTimeoutMs;
    const results = await Promise.all(activeSources.map((source) => collectSource(source, {
      mode: demo ? "demo" : "live",
      transport: transport ?? (demo ? fetchDemo : fetchLive),
      limits: processingLimits,
      now,
    }, deadline)));

    const articles = mergeArticles(results.map((result) => result.articles), processingLimits.totalArticles);
    const sourceResults = results.map((result) => result.diagnostic);
    const unavailable = sourceResults.filter(({ status }) => status !== "ok" && status !== "empty");
    const succeeded = sourceResults.length - unavailable.length;
    const allDisabled = sourceResults.every(({ status }) => status === "disabled");
    const payload = {
      mode: demo ? "demo" : "live",
      generatedAt: now().toISOString(),
      articles,
      warnings: unavailable.map(({ name, message }) => name + " — " + message),
      sources: {
        requested: sourceResults.length,
        succeeded,
        failed: unavailable.filter(({ status }) => status !== "disabled").length,
        disabled: unavailable.filter(({ status }) => status === "disabled").length,
      },
      sourceResults,
    };

    response.setHeader("Cache-Control", !demo && succeeded > 0 && unavailable.length === 0
      ? "public, max-age=0, s-maxage=300"
      : "no-store");

    if (!succeeded) {
      if (allDisabled) {
        return response.status(503).json({
          ...payload,
          error: "Live collection is awaiting source approval. Use the demo briefing.",
        });
      }
      return response.status(502).json({
        ...payload,
        error: "None of the news feeds could be collected. Try reloading the briefing.",
      });
    }

    return response.status(200).json(payload);
  };
}

module.exports = createNewsHandler();
module.exports.createNewsHandler = createNewsHandler;
