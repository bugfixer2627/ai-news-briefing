const loadButton = document.querySelector("#load-news");
const filterInput = document.querySelector("#news-filter");
const newsStatus = document.querySelector("#news-status");
const articleList = document.querySelector("#article-list");
const deepReadPanel = document.querySelector("#deep-read-panel");
const explorerForm = document.querySelector("#web-explorer-form");
const pageUrlInput = document.querySelector("#page-url");
const depthSelect = document.querySelector("#explore-depth");
const exploreButton = document.querySelector("#explore-site");
const explorerNote = document.querySelector("#explorer-note");
const explorerResult = document.querySelector("#explorer-result");
const jobScoutForm = document.querySelector("#job-scout-form");
const jobUrlInputs = [...document.querySelectorAll(".job-source-field input")];
const jobSourceStatuses = [...document.querySelectorAll(".source-status")];
const scanJobsButton = document.querySelector("#scan-jobs");
const clearJobsButton = document.querySelector("#clear-jobs");
const jobScoutResult = document.querySelector("#job-scout-result");

let loadedArticles = [];
let feedWarnings = [];
let deepReadInFlight = false;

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
  deepReadButton.disabled = deepReadInFlight;
  deepReadButton.setAttribute("aria-label", `Deep Read: ${article.title}`);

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
  deepReadPanel.setAttribute("aria-busy", "true");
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

function appendPageLink(container, url) {
  const link = createElement("a", "original-link", "Open Original Page ↗");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  container.append(link);
}

function showDeepReadResult(result, article) {
  deepReadPanel.setAttribute("aria-busy", "false");
  deepReadPanel.replaceChildren(
    createElement("p", "deep-read-kicker", "Deep Read · Firecrawl retrieval"),
    createElement("h3", "", result.title || article.title),
    createElement("p", "deep-read-meta", `${article.source} · ${result.domain}`),
    createElement("p", "deep-read-content", result.content || "No readable excerpt was returned."),
  );
  appendOriginalLink(deepReadPanel, result.url || article.url);
  deepReadPanel.focus({ preventScroll: true });
}

function showDeepReadError(message, article) {
  deepReadPanel.setAttribute("aria-busy", "false");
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
  deepReadPanel.focus({ preventScroll: true });
}

async function loadDeepRead(article) {
  if (deepReadInFlight) return;
  deepReadInFlight = true;
  loadButton.disabled = true;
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
    deepReadInFlight = false;
    loadButton.disabled = false;
    setDeepReadButtonsDisabled(false);
  }
}

function resetDeepRead() {
  deepReadPanel.hidden = true;
  deepReadPanel.setAttribute("aria-busy", "false");
  deepReadPanel.replaceChildren();
}

async function loadNews() {
  loadButton.disabled = true;
  loadButton.setAttribute("aria-busy", "true");
  loadButton.textContent = "Loading feeds…";
  filterInput.disabled = true;
  filterInput.value = "";
  articleList.setAttribute("aria-busy", "true");
  articleList.replaceChildren(createElement("p", "empty-state", "Loading the latest stories…"));
  resetDeepRead();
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
    articleList.replaceChildren(
      createElement("p", "empty-state", "News is unavailable right now. Try reloading."),
    );
    setStatus(`${error.message || "The news feeds could not be loaded."} Please try again.`, "error");
  } finally {
    articleList.setAttribute("aria-busy", "false");
    loadButton.disabled = false;
    loadButton.setAttribute("aria-busy", "false");
    loadButton.textContent = "Reload Latest News";
  }
}

function showExplorerLoading(url, depth, message) {
  explorerResult.hidden = false;
  explorerResult.setAttribute("aria-busy", "true");
  explorerResult.className = "explorer-result";
  explorerResult.replaceChildren(
    createElement(
      "p",
      "explorer-kicker",
      depth === 0 ? "Retrieving one public page" : `Site exploration · Depth ${depth}`,
    ),
    createElement("h3", "", message),
    createElement("p", "explorer-url", url),
  );
}

function showExplorerResult(result) {
  explorerResult.setAttribute("aria-busy", "false");
  explorerResult.className = "explorer-result";
  explorerResult.replaceChildren(
    createElement("p", "explorer-kicker", "Web Explorer · Firecrawl retrieval"),
    createElement("h3", "", result.title || "Untitled page"),
    createElement("p", "explorer-domain", result.domain || "Source unavailable"),
    createElement("a", "explorer-url", result.url),
  );

  const urlLink = explorerResult.querySelector(".explorer-url");
  urlLink.href = result.url;
  urlLink.target = "_blank";
  urlLink.rel = "noopener noreferrer";

  if (result.description) {
    explorerResult.append(createElement("p", "explorer-description", result.description));
  }

  explorerResult.append(
    createElement("p", "explorer-content", result.content || "No readable excerpt was returned."),
  );
  appendPageLink(explorerResult, result.url);
  explorerResult.focus({ preventScroll: true });
}

function showExplorerError(message) {
  explorerResult.hidden = false;
  explorerResult.setAttribute("aria-busy", "false");
  explorerResult.className = "explorer-result error";
  explorerResult.replaceChildren(
    createElement("p", "explorer-kicker", "Web Explorer unavailable"),
    createElement("h3", "", "This page could not be retrieved."),
    createElement("p", "explorer-content", `${message} Check the URL and try again.`),
  );
  explorerResult.focus({ preventScroll: true });
}

function createCrawlPageCard(page, index) {
  const card = createElement("article", "crawl-page-card");
  const number = createElement("p", "crawl-page-number", `Page ${index + 1}`);
  const title = createElement("h4", "", page.title || "Untitled page");
  const url = createElement("a", "crawl-page-url", page.url);
  url.href = page.url;
  url.target = "_blank";
  url.rel = "noopener noreferrer";

  const excerpt = createElement(
    "p",
    "crawl-page-excerpt",
    page.excerpt || "No readable excerpt was returned.",
  );
  const openLink = createElement("a", "original-link", "Open Page ↗");
  openLink.href = page.url;
  openLink.target = "_blank";
  openLink.rel = "noopener noreferrer";
  card.append(number, title, url, excerpt, openLink);
  return card;
}

function showCrawlResult(payload, startingUrl, depth) {
  const pageCount = Array.isArray(payload.pages) ? payload.pages.length : 0;
  explorerResult.hidden = false;
  explorerResult.setAttribute("aria-busy", "false");
  explorerResult.className = `explorer-result${payload.status === "completed" ? "" : " warning"}`;
  explorerResult.replaceChildren(
    createElement("p", "explorer-kicker", "Site Exploration Result"),
    createElement("h3", "", "Site Exploration Result"),
  );

  const summary = createElement("dl", "crawl-summary");
  const addSummaryItem = (term, value) => {
    const item = createElement("div", "crawl-summary-item");
    item.append(createElement("dt", "", term), createElement("dd", "", value));
    summary.append(item);
  };
  addSummaryItem("Starting URL", startingUrl);
  addSummaryItem("Selected depth", String(depth));
  addSummaryItem("Pages retrieved", String(pageCount));
  addSummaryItem("Page cap", payload.capReached ? "Reached (25 pages)" : "Not reached");
  explorerResult.append(summary);

  if (payload.message) {
    explorerResult.append(
      createElement(
        "p",
        payload.capReached ? "crawl-limit-message" : "crawl-result-message",
        payload.message,
      ),
    );
  }

  if (pageCount) {
    const pageList = createElement("div", "crawl-page-list");
    payload.pages.forEach((page, index) => pageList.append(createCrawlPageCard(page, index)));
    explorerResult.append(pageList);
  } else {
    explorerResult.append(
      createElement("p", "crawl-empty-state", "No readable pages were returned by this crawl."),
    );
  }
  explorerResult.focus({ preventScroll: true });
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function pollCrawl(id, startingUrl, depth) {
  const query = new URLSearchParams({ id, url: startingUrl });

  for (let attempt = 0; attempt < 30; attempt += 1) {
    await wait(attempt === 0 ? 3000 : 20000);
    const response = await fetch(`/api/crawl/status?${query}`);
    const payload = await readJson(response);
    if (response.status === 429) {
      showExplorerLoading(
        startingUrl,
        depth,
        "Firecrawl is briefly rate-limited. Progress checking will resume...",
      );
      continue;
    }
    if (!response.ok) throw new Error(payload.error || "The crawl status could not be retrieved.");

    if (["completed", "failed", "cancelled"].includes(payload.status)) return payload;
    showExplorerLoading(startingUrl, depth, payload.message || "Exploring site...");
  }

  throw new Error("The crawl is taking longer than expected. Please try again shortly.");
}

async function scrapeSinglePage(url) {
  showExplorerLoading(url, 0, "Reading page...");
  const response = await fetch("/api/scrape", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
  const payload = await readJson(response);
  if (!response.ok) {
    const error = new Error(payload.error || "The webpage could not be retrieved.");
    error.isInputError = response.status === 400;
    throw error;
  }
  showExplorerResult(payload);
}

async function crawlSite(url, depth) {
  showExplorerLoading(url, depth, "Starting crawl...");
  const startResponse = await fetch("/api/crawl", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url, depth }),
  });
  const startPayload = await readJson(startResponse);
  if (!startResponse.ok) {
    const error = new Error(startPayload.error || "The site exploration could not be started.");
    error.isInputError = startResponse.status === 400;
    throw error;
  }

  showExplorerLoading(startPayload.startingUrl || url, depth, "Exploring site...");
  const result = await pollCrawl(startPayload.id, startPayload.startingUrl || url, depth);
  showCrawlResult(result, startPayload.startingUrl || url, depth);
}

async function explorePage(event) {
  event.preventDefault();
  const url = pageUrlInput.value.trim();
  const depth = Number(depthSelect.value);

  if (!url) {
    pageUrlInput.setAttribute("aria-invalid", "true");
    showExplorerError("Enter a public webpage URL first.");
    pageUrlInput.focus();
    return;
  }

  pageUrlInput.removeAttribute("aria-invalid");
  pageUrlInput.disabled = true;
  depthSelect.disabled = true;
  exploreButton.disabled = true;
  exploreButton.setAttribute("aria-busy", "true");
  exploreButton.textContent = depth === 0 ? "Reading page…" : "Exploring site…";

  try {
    if (depth === 0) await scrapeSinglePage(url);
    else await crawlSite(url, depth);
  } catch (error) {
    if (error.isInputError) pageUrlInput.setAttribute("aria-invalid", "true");
    else pageUrlInput.removeAttribute("aria-invalid");
    showExplorerError(error.message || "The webpage could not be retrieved.");
  } finally {
    pageUrlInput.disabled = false;
    depthSelect.disabled = false;
    exploreButton.disabled = false;
    exploreButton.setAttribute("aria-busy", "false");
    exploreButton.textContent = "Explore Site";
  }
}

function updateExplorerNote() {
  const depth = Number(depthSelect.value);
  explorerNote.textContent =
    depth === 0
      ? "Depth 0 reads only this page. No links or subpages are followed."
      : `Depth ${depth} allows ${depth} round${depth === 1 ? "" : "s"} of internal links, up to 25 pages. External sites and subdomains stay excluded.`;
}

const sourceStatusLabels = {
  waiting: "Waiting",
  scanning: "Scanning",
  extracted: "Extracted",
  no_jobs: "No jobs found",
  failed: "Could not extract",
};

function setJobSourceStatus(index, state, detail = "") {
  const status = jobSourceStatuses[index];
  status.dataset.state = state;
  status.textContent = sourceStatusLabels[state] || sourceStatusLabels.waiting;
  status.title = detail;
}

function normalizeBrowserUrl(value) {
  try {
    return new URL(value).href;
  } catch {
    return value;
  }
}

function updateJobSourceStatuses(sources) {
  const sourceMap = new Map(sources.map((source) => [source.url, source]));
  jobUrlInputs.forEach((input, index) => {
    if (!input.value.trim()) {
      setJobSourceStatus(index, "waiting");
      return;
    }

    const source = sourceMap.get(normalizeBrowserUrl(input.value.trim()));
    if (source) setJobSourceStatus(index, source.status, source.message);
  });
}

function setJobScoutControlsDisabled(disabled) {
  jobUrlInputs.forEach((input) => {
    input.disabled = disabled;
  });
  scanJobsButton.disabled = disabled;
  clearJobsButton.disabled = disabled;
}

function showJobScoutLoading(urlCount) {
  jobScoutResult.hidden = false;
  jobScoutResult.className = "job-scout-result";
  jobScoutResult.setAttribute("aria-busy", "true");
  jobScoutResult.replaceChildren(
    createElement("p", "job-scout-kicker", "Comparing supplied sources"),
    createElement("h3", "", "Top 5 Junior Opportunities"),
    createElement(
      "p",
      "job-scout-message",
      `Scanning ${urlCount} public job page${urlCount === 1 ? "" : "s"} for visible early-career roles…`,
    ),
  );
}

function appendJobMetadata(card, job) {
  const metadata = createElement("div", "job-metadata");
  const values = [job.employer, job.location, job.employmentType, job.postedDate, job.sourceDomain];
  values.filter(Boolean).forEach((value) => metadata.append(createElement("span", "", value)));
  card.append(metadata);
}

function buildJobCard(job) {
  const card = createElement("article", "job-card");
  const rank = createElement("p", "job-rank", `#${job.rank}`);
  const content = createElement("div", "job-card-content");
  const title = createElement("h4", "", job.title);
  content.append(title);
  appendJobMetadata(content, job);

  const reasons = createElement("ul", "job-reasons");
  job.reasons.slice(0, 3).forEach((reason) => {
    const item = createElement("li");
    const heading = createElement("strong", "", `${reason.heading}: `);
    item.append(heading, document.createTextNode(reason.text));
    reasons.append(item);
  });
  content.append(reasons);

  if (job.jobUrl) {
    const link = createElement("a", "job-link", "Open Job Posting ↗");
    link.href = job.jobUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    content.append(link);
  }

  card.append(rank, content);
  return card;
}

function showJobScoutResults(payload) {
  jobScoutResult.className = "job-scout-result";
  jobScoutResult.setAttribute("aria-busy", "false");
  jobScoutResult.replaceChildren(
    createElement("p", "job-scout-kicker", "Ranked from visible listing evidence"),
    createElement("h3", "", "Top 5 Junior Opportunities"),
    createElement("p", "job-scout-message", payload.message),
  );

  if (payload.jobs.length) {
    const list = createElement("div", "job-results-list");
    payload.jobs.forEach((job) => list.append(buildJobCard(job)));
    jobScoutResult.append(list);
  } else {
    jobScoutResult.append(
      createElement("p", "job-empty-state", "Try another public job page with visible listings."),
    );
  }

  jobScoutResult.focus({ preventScroll: true });
}

function showJobScoutError(message) {
  jobScoutResult.hidden = false;
  jobScoutResult.className = "job-scout-result error";
  jobScoutResult.setAttribute("aria-busy", "false");
  jobScoutResult.replaceChildren(
    createElement("p", "job-scout-kicker", "Job Scout unavailable"),
    createElement("h3", "", "The supplied pages could not be compared."),
    createElement("p", "job-scout-message", message),
  );
  jobScoutResult.focus({ preventScroll: true });
}

function collectJobUrls() {
  const firstValue = jobUrlInputs[0].value.trim();
  if (!firstValue) {
    jobUrlInputs[0].setAttribute("aria-invalid", "true");
    setJobSourceStatus(0, "failed", "The first job source is required.");
    jobUrlInputs[0].focus();
    throw new Error("Enter at least one public job-listing URL in Job Source 1.");
  }

  const urls = [];
  let firstInvalidInput = null;
  jobUrlInputs.forEach((input, index) => {
    const value = input.value.trim();
    input.removeAttribute("aria-invalid");
    if (!value) return;

    try {
      const parsed = new URL(value);
      if (!["http:", "https:"].includes(parsed.protocol)) throw new Error();
      urls.push(parsed.href);
    } catch {
      input.setAttribute("aria-invalid", "true");
      setJobSourceStatus(index, "failed", "Enter a valid http:// or https:// URL.");
      firstInvalidInput ||= input;
    }
  });

  if (firstInvalidInput) {
    firstInvalidInput.focus();
    throw new Error("Fix the highlighted job-page URL and try again.");
  }
  return urls;
}

async function scanJobPages(event) {
  event.preventDefault();

  let urls;
  try {
    urls = collectJobUrls();
  } catch (error) {
    showJobScoutError(error.message);
    jobScoutForm.querySelector('[aria-invalid="true"]')?.focus();
    return;
  }

  jobUrlInputs.forEach((input, index) => {
    setJobSourceStatus(index, input.value.trim() ? "scanning" : "waiting");
  });
  setJobScoutControlsDisabled(true);
  scanJobsButton.setAttribute("aria-busy", "true");
  scanJobsButton.textContent = "Scanning job pages…";
  showJobScoutLoading(urls.length);

  try {
    const response = await fetch("/api/jobs/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ urls }),
    });
    const payload = await readJson(response);
    if (Array.isArray(payload.sources)) updateJobSourceStatuses(payload.sources);

    if (!response.ok) {
      throw new Error(payload.error || "The supplied job pages could not be scanned.");
    }

    showJobScoutResults({
      jobs: Array.isArray(payload.jobs) ? payload.jobs : [],
      message: payload.message || "The scan is complete.",
    });
  } catch (error) {
    jobUrlInputs.forEach((input, index) => {
      if (input.value.trim() && jobSourceStatuses[index].dataset.state === "scanning") {
        setJobSourceStatus(index, "failed", error.message);
      }
    });
    showJobScoutError(error.message || "The supplied job pages could not be scanned.");
  } finally {
    setJobScoutControlsDisabled(false);
    scanJobsButton.setAttribute("aria-busy", "false");
    scanJobsButton.textContent = "Find Junior Opportunities";
  }
}

function clearJobScout() {
  jobScoutForm.reset();
  jobUrlInputs.forEach((input, index) => {
    input.removeAttribute("aria-invalid");
    setJobSourceStatus(index, "waiting");
  });
  jobScoutResult.hidden = true;
  jobScoutResult.setAttribute("aria-busy", "false");
  jobScoutResult.replaceChildren();
  jobUrlInputs[0].focus();
}

loadButton.addEventListener("click", loadNews);
filterInput.addEventListener("input", applyFilter);
explorerForm.addEventListener("submit", explorePage);
pageUrlInput.addEventListener("input", () => pageUrlInput.removeAttribute("aria-invalid"));
depthSelect.addEventListener("change", updateExplorerNote);
jobScoutForm.addEventListener("submit", scanJobPages);
clearJobsButton.addEventListener("click", clearJobScout);
jobUrlInputs.forEach((input, index) => {
  input.addEventListener("input", () => {
    input.removeAttribute("aria-invalid");
    setJobSourceStatus(index, "waiting");
  });
});

articleList.addEventListener("click", (event) => {
  const button = event.target.closest(".deep-read-button");
  if (!button) return;

  const article = loadedArticles.find((item) => item.id === button.dataset.articleId);
  if (article) loadDeepRead(article);
});

updateExplorerNote();
