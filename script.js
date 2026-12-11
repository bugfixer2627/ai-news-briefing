const loadButton = document.querySelector("#load-news");
const search = document.querySelector("#news-filter");
const sourceFilter = document.querySelector("#source-filter");
const resetButton = document.querySelector("#reset-filters");
const newsStatus = document.querySelector("#news-status");
const sourceList = document.querySelector("#source-list");
const articleList = document.querySelector("#article-list");
const matchCount = document.querySelector("#match-count");
const storyPanel = document.querySelector("#story-panel");

const articleDateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const briefingDateFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium", timeStyle: "medium", timeZone: "UTC",
});

const sourceStates = {
  ok: ["Available", "ok"],
  empty: ["No stories", "empty"],
  disabled: ["Disabled", "disabled"],
  timeout: ["Timed out", "unavailable"],
  rate_limited: ["Rate limited", "unavailable"],
  http_error: ["Unavailable", "unavailable"],
  network_error: ["Connection failed", "unavailable"],
  malformed: ["Malformed feed", "unavailable"],
  unsupported: ["Unsupported feed", "unavailable"],
  oversized: ["Feed too large", "unavailable"],
  invalid_entries: ["No usable entries", "unavailable"],
};

let briefing;
let pending = false;
let retry = false;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function timeLabel(value, formatter, fallback) {
  const date = new Date(value || "");
  if (Number.isNaN(date.getTime())) return element("span", "", fallback);
  const time = element("time", "", formatter.format(date));
  time.dateTime = date.toISOString();
  return time;
}

function sourceName(value) {
  return value.replace(/ \(fictional\)$/, "");
}

function setStatus(state, message) {
  newsStatus.dataset.state = state;
  newsStatus.textContent = message;
}

function readLink(value) {
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {
    // A record without a valid original link still renders as text.
  }
  return null;
}

function reference(article, demo) {
  const url = readLink(article.url);
  if (!url) return element("span", "sample-reference", "Reference unavailable");
  if (demo || url.hostname.endsWith(".example")) {
    const sample = element("div", "sample-reference");
    sample.append(element("span", "", "Sample reference"), element("span", "sample-domain", url.hostname));
    return sample;
  }
  const link = element("a", "original-link", "Read original");
  link.href = url.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.setAttribute("aria-label", "Read original: " + article.title + " (opens in a new tab)");
  return link;
}

function articleCard(article, demo) {
  const card = element("article", "article-card");
  const content = element("div", "article-content");
  const meta = element("div", "article-meta");
  const date = element("span", "article-date");
  date.append(demo ? "Sample date " : "Published ", timeLabel(article.publishedAt, articleDateFormat, "unavailable"));
  meta.append(element("p", "source-label", sourceName(article.source)), date);
  content.append(meta, element("h4", "", article.title));
  if (article.summary) content.append(element("p", "article-summary", article.summary));
  card.append(content, reference(article, demo));
  return card;
}

function renderStories() {
  if (!briefing) return;
  const query = search.value.trim().toLowerCase();
  const source = sourceFilter.value;
  const articles = briefing.articles;
  const matching = articles.filter((article) =>
    (!source || article.source === source) &&
    (!query || (article.title + " " + article.summary).toLowerCase().includes(query))
  );

  matchCount.textContent = matching.length + " of " + articles.length + " stories shown";
  if (matching.length) {
    articleList.replaceChildren(...matching.map((article) => articleCard(article, briefing.mode === "demo")));
  } else {
    const message = articles.length
      ? "No stories match your filters. Try another search or reset the filters."
      : "No stories were returned by the available sources.";
    articleList.replaceChildren(element("p", "empty-state", message));
  }
}

function updateFilters() {
  const selected = sourceFilter.value;
  const names = new Set(briefing.sourceResults.map(({ name }) => name));
  const options = [element("option", "", "All sources")];
  options[0].value = "";
  for (const name of names) {
    const option = element("option", "", sourceName(name));
    option.value = name;
    options.push(option);
  }
  sourceFilter.replaceChildren(...options);
  if (names.has(selected)) sourceFilter.value = selected;
}

function renderSourceStatus(attempt) {
  document.querySelector("#source-panel").hidden = false;
  sourceList.replaceChildren();

  const diagnostics = attempt?.sourceResults ?? [];
  if (!diagnostics.length) {
    sourceList.append(element("li", "source-item", "Source diagnostics are unavailable for this attempt."));
    return;
  }

  for (const source of diagnostics) {
    const [label, state] = sourceStates[source.status] ?? ["Unavailable", "unavailable"];
    const row = element("li", "source-item");
    row.dataset.state = state;
    const detail = source.status === "ok"
      ? source.returnedCount + (source.returnedCount === 1 ? " story" : " stories")
      : source.message;
    row.append(
      element("p", "source-name", sourceName(source.name)),
      element("p", "source-state", label),
      element("p", "source-detail", detail),
    );
    sourceList.append(row);
  }
}

function renderAttempt(attempt, stale) {
  const mode = briefing?.mode ?? attempt?.mode;
  const modeLabel = document.querySelector("#briefing-mode");
  const modeNote = document.querySelector("#mode-note");
  if (mode === "live") {
    const disabled = !briefing && attempt.sources.disabled === attempt.sources.requested;
    modeLabel.textContent = disabled ? "Live disabled" : "Live mode";
    modeNote.textContent = disabled
      ? "Live sources are awaiting approval."
      : "Stories come from approved publisher feeds.";
  } else if (mode === "demo") {
    modeLabel.textContent = "Demo mode";
    modeNote.textContent = "Demo stories and their dates are fictional.";
  }
  document.querySelector("#briefing-stats").hidden = false;
  document.querySelector("#story-count-label").textContent = stale ? "Previous unique stories" : "Unique stories";
  document.querySelector("#story-count").textContent = briefing?.articles.length ?? attempt?.articles.length ?? "—";
  const sources = attempt?.sources;
  document.querySelector("#source-count").textContent = sources ? sources.succeeded + " of " + sources.requested : "—";
  document.querySelector("#time-label").textContent = stale
    ? "Previous retrieval (UTC)"
    : briefing ? "Retrieved (UTC)" : "Last attempt (UTC)";
  document.querySelector("#briefing-time").replaceChildren(
    timeLabel(briefing?.generatedAt ?? attempt?.generatedAt, briefingDateFormat, "Unavailable"));
  renderSourceStatus(attempt);
}

function isBriefing(payload) {
  return payload && Array.isArray(payload.articles) && Array.isArray(payload.warnings) &&
    Array.isArray(payload.sourceResults) && payload.sources;
}

async function refreshBriefing() {
  if (pending) return;
  pending = true;
  loadButton.setAttribute("aria-disabled", "true");
  loadButton.textContent = briefing ? "Refreshing…" : "Loading…";
  setStatus("loading", briefing ? "Refreshing. Previously retrieved stories are still available." : "Loading the briefing…");
  let attempt;

  try {
    const response = await fetch("/api/news");
    const payload = await response.json();
    if (isBriefing(payload)) attempt = payload;
    if (!response.ok || !attempt) throw new Error(attempt?.error || "The briefing could not be retrieved.");

    briefing = attempt;
    retry = false;
    storyPanel.hidden = false;
    updateFilters();
    renderAttempt(attempt, false);
    renderStories();
    if (attempt.warnings.length) {
      setStatus("partial", "Briefing retrieved. Some sources were unavailable.");
    } else {
      setStatus("success", "Briefing retrieved.");
    }
  } catch {
    retry = true;
    renderAttempt(attempt, Boolean(briefing));
    const previous = briefing ? " Showing previously retrieved stories." : "";
    setStatus("error", (attempt?.error || "The briefing could not be retrieved. Try again.") + previous);
  } finally {
    pending = false;
    loadButton.removeAttribute("aria-disabled");
    loadButton.textContent = retry ? "Retry briefing" : "Refresh briefing";
  }
}

loadButton.addEventListener("click", refreshBriefing);
search.addEventListener("input", renderStories);
sourceFilter.addEventListener("change", renderStories);
resetButton.addEventListener("click", () => {
  search.value = "";
  sourceFilter.value = "";
  renderStories();
  search.focus();
});
