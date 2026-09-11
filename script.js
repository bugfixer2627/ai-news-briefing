const loadButton = document.querySelector("#load-news");
const filterInput = document.querySelector("#news-filter");
const newsStatus = document.querySelector("#news-status");
const articleList = document.querySelector("#article-list");
const deepReadPanel = document.querySelector("#deep-read-panel");

let loadedArticles = [];
let feedWarnings = [];

function createElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function formatDate(value) {
  if (!value) return "Date unavailable";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(date);
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

function setStatus(message, type = "") {
  newsStatus.textContent = message;
  newsStatus.className = `status-message${type ? ` ${type}` : ""}`;
}

function updateStatus(visibleCount = loadedArticles.length) {
  if (!loadedArticles.length) return;

  const query = filterInput.value.trim();
  const countMessage = query
    ? `${visibleCount} of ${loadedArticles.length} stories match “${query}”.`
    : `${loadedArticles.length} current stories loaded.`;
  const warningMessage = feedWarnings.length ? ` ${feedWarnings.join(" ")}` : "";
  setStatus(countMessage + warningMessage, feedWarnings.length ? "warning" : "");
}

function buildArticleCard(article) {
  const card = createElement("article", "article-card");
  const content = createElement("div", "article-content");
  const meta = createElement("div", "article-meta");
  const source = createElement("p", "source-label", article.source);
  const date = createElement("time", "article-date", formatDate(article.publishedAt));

  if (article.publishedAt) date.dateTime = article.publishedAt;
  meta.append(source, date);

  const title = createElement("h3", "", article.title);
  content.append(meta, title);

  if (article.summary) {
    content.append(createElement("p", "article-summary", article.summary));
  }

  const actions = createElement("div", "article-actions");
  const deepReadButton = createElement("button", "deep-read-button", "Deep Read");
  deepReadButton.type = "button";
  deepReadButton.dataset.articleId = article.id;

  const originalLink = createElement("a", "original-link", "Read Original Article ↗");
  originalLink.href = article.url;
  originalLink.target = "_blank";
  originalLink.rel = "noopener noreferrer";

  actions.append(deepReadButton, originalLink);
  card.append(content, actions);
  return card;
}

function renderArticles(articles) {
  articleList.replaceChildren();

  if (!articles.length) {
    articleList.append(createElement("p", "empty-state", "No matching stories."));
    return;
  }

  const fragment = document.createDocumentFragment();
  articles.forEach((article) => fragment.append(buildArticleCard(article)));
  articleList.append(fragment);
}

function applyFilter() {
  const query = filterInput.value.trim().toLocaleLowerCase();
  const filtered = query
    ? loadedArticles.filter((article) =>
        `${article.title} ${article.summary}`.toLocaleLowerCase().includes(query),
      )
    : loadedArticles;

  renderArticles(filtered);
  updateStatus(filtered.length);
}

function setDeepReadButtonsDisabled(disabled) {
  articleList.querySelectorAll(".deep-read-button").forEach((button) => {
    button.disabled = disabled;
  });
}

function showDeepReadLoading(article) {
  deepReadPanel.hidden = false;
  deepReadPanel.replaceChildren(
    createElement("p", "deep-read-kicker", "Retrieving selected article"),
    createElement("h3", "", article.title),
    createElement("p", "deep-read-content", "Firecrawl is preparing a cleaner reading excerpt…"),
  );
  deepReadPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function appendOriginalLink(container, url) {
  const link = createElement("a", "original-link", "Open Original Article ↗");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  container.append(link);
}

function showDeepReadResult(result, article) {
  deepReadPanel.replaceChildren(
    createElement("p", "deep-read-kicker", "Deep Read · Firecrawl retrieval"),
    createElement("h3", "", result.title || article.title),
    createElement("p", "deep-read-meta", `${article.source} · ${result.domain}`),
    createElement("p", "deep-read-content", result.content || "No readable excerpt was returned."),
  );
  appendOriginalLink(deepReadPanel, result.url || article.url);
}

function showDeepReadError(message, article) {
  deepReadPanel.replaceChildren(
    createElement("p", "deep-read-kicker", "Deep Read unavailable"),
    createElement("h3", "", article.title),
    createElement("p", "deep-read-content", `${message} You can try this story again.`),
  );

  const retryButton = createElement("button", "retry-button", "Retry Deep Read");
  retryButton.type = "button";
  retryButton.addEventListener("click", () => loadDeepRead(article));
  deepReadPanel.append(retryButton);
  appendOriginalLink(deepReadPanel, article.url);
}

async function loadDeepRead(article) {
  setDeepReadButtonsDisabled(true);
  showDeepReadLoading(article);

  try {
    const response = await fetch("/api/scrape", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: article.url }),
    });
    const payload = await readJson(response);

    if (!response.ok) {
      throw new Error(payload.error || "The selected page could not be retrieved.");
    }

    showDeepReadResult(payload, article);
  } catch (error) {
    showDeepReadError(error.message || "The selected page could not be retrieved.", article);
  } finally {
    setDeepReadButtonsDisabled(false);
  }
}

async function loadNews() {
  loadButton.disabled = true;
  loadButton.textContent = "Loading feeds…";
  filterInput.disabled = true;
  setStatus("Requesting WIRED, TechCrunch, and VentureBeat…");

  try {
    const response = await fetch("/api/news");
    const payload = await readJson(response);

    if (!response.ok) {
      throw new Error(payload.error || "The news feeds could not be loaded.");
    }

    loadedArticles = Array.isArray(payload.articles) ? payload.articles : [];
    feedWarnings = Array.isArray(payload.warnings) ? payload.warnings : [];
    filterInput.disabled = false;
    filterInput.value = "";
    renderArticles(loadedArticles);
    updateStatus();
  } catch (error) {
    loadedArticles = [];
    feedWarnings = [];
    articleList.replaceChildren();
    setStatus(`${error.message || "The news feeds could not be loaded."} Please try again.`, "error");
  } finally {
    loadButton.disabled = false;
    loadButton.textContent = "Reload Latest News";
  }
}

loadButton.addEventListener("click", loadNews);
filterInput.addEventListener("input", applyFilter);

articleList.addEventListener("click", (event) => {
  const button = event.target.closest(".deep-read-button");
  if (!button) return;

  const article = loadedArticles.find((item) => item.id === button.dataset.articleId);
  if (article) loadDeepRead(article);
});
