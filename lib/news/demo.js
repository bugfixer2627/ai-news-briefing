const { readFile } = require("node:fs/promises");
const { join } = require("node:path");

const fields = Object.freeze(["title", "url", "identifier", "publishedAt", "summary"]);
const trackingParameters = Object.freeze(["utm_source", "utm_medium"]);

const demoSources = Object.freeze([
  { id: "aurora", name: "Aurora Research Desk (fictional)", fields, trackingParameters },
  { id: "tideline", name: "Tideline AI Journal (fictional)", fields, trackingParameters },
  { id: "paper-kite", name: "Paper Kite Lab Notes (fictional)", fields, trackingParameters },
]);

const demoFeeds = new Map([
  ["aurora", join(__dirname, "fixtures", "aurora.rss.xml")],
  ["tideline", join(__dirname, "fixtures", "tideline.atom.xml")],
  ["paper-kite", join(__dirname, "fixtures", "paper-kite.rss.xml")],
]);

async function fetchDemo(source, signal) {
  const body = await readFile(demoFeeds.get(source.id), { signal });
  return new Response(body, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
}

module.exports = { demoSources, fetchDemo };
