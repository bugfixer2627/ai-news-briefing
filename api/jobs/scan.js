const crypto = require("node:crypto");
const { validateUrl } = require("../_shared/url");

const FIRECRAWL_ENDPOINT = "https://api.firecrawl.dev/v2/scrape";
const MAX_URLS = 5;
const MAX_JOBS_PER_SOURCE = 8;
const MAX_RESULTS = 5;

const EXTRACTION_PROMPT = [
  "Extract up to 8 job opportunities visibly listed on this exact page.",
  "Focus on actual job postings, not navigation, search filters, or promotional content.",
  "For every job, return only facts supported by visible page content.",
  "Include title, employer, location, a direct job URL when visible, publication date, employment type,",
  "a short factual description, explicit junior or graduate evidence, transferable skills,",
  "future-relevant technology, digital, data, policy, or innovation signals, learning or training signals,",
  "and evidence that the role is actually senior. Do not infer unsupported facts.",
].join(" ");

const STRING_FIELD = { type: "string" };
const STRING_ARRAY_FIELD = { type: "array", items: { type: "string" } };
const JOB_SCHEMA = {
  type: "object",
  properties: {
    jobs: {
      type: "array",
      maxItems: MAX_JOBS_PER_SOURCE,
      items: {
        type: "object",
        properties: {
          title: STRING_FIELD,
          employer: STRING_FIELD,
          location: STRING_FIELD,
          jobUrl: STRING_FIELD,
          postedDate: STRING_FIELD,
          employmentType: STRING_FIELD,
          description: STRING_FIELD,
          juniorEvidence: STRING_ARRAY_FIELD,
          transferableSkills: STRING_ARRAY_FIELD,
          futureRelevantSignals: STRING_ARRAY_FIELD,
          learningSignals: STRING_ARRAY_FIELD,
          seniorityWarnings: STRING_ARRAY_FIELD,
        },
        required: [
          "title",
          "employer",
          "location",
          "jobUrl",
          "postedDate",
          "employmentType",
          "description",
          "juniorEvidence",
          "transferableSkills",
          "futureRelevantSignals",
          "learningSignals",
          "seniorityWarnings",
        ],
      },
    },
  },
  required: ["jobs"],
};

const EARLY_SIGNALS = [
  "junior",
  "graduate",
  "entry-level",
  "entry level",
  "trainee",
  "internship",
  "intern",
  "assistant",
  "associate",
  "coordinator",
  "analyst",
  "0-2 years",
  "0–2 years",
  "no prior experience",
];

const SENIOR_SIGNALS = [
  "senior",
  "lead",
  "principal",
  "head of",
  "director",
  "executive",
  "5+ years",
  "five or more years",
];

function cleanString(value, maxLength = 500) {
  if (typeof value !== "string") return "";
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length > maxLength ? `${compact.slice(0, maxLength).trimEnd()}…` : compact;
}

function cleanArray(value, maxItems = 6) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => cleanString(item, 180)).filter(Boolean))].slice(0, maxItems);
}

function safeJobUrl(value, sourceUrl) {
  if (typeof value !== "string" || !value.trim()) return "";
  try {
    const parsed = new URL(value.trim(), sourceUrl);
    return validateUrl(parsed.href).href;
  } catch {
    return "";
  }
}

function hasSignal(text, signals) {
  const lower = text.toLowerCase();
  return signals.some((signal) => {
    const escaped = signal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|\\W)${escaped}(?=$|\\W)`, "i").test(lower);
  });
}

function normalizeJob(value, sourceUrl, sourceDomain) {
  if (!value || typeof value !== "object") return null;

  const title = cleanString(value.title, 180);
  if (!title) return null;

  const job = {
    id: "",
    title,
    employer: cleanString(value.employer, 160),
    location: cleanString(value.location, 160),
    jobUrl: safeJobUrl(value.jobUrl, sourceUrl),
    postedDate: cleanString(value.postedDate, 80),
    employmentType: cleanString(value.employmentType, 100),
    description: cleanString(value.description, 700),
    juniorEvidence: cleanArray(value.juniorEvidence),
    transferableSkills: cleanArray(value.transferableSkills),
    futureRelevantSignals: cleanArray(value.futureRelevantSignals),
    learningSignals: cleanArray(value.learningSignals),
    seniorityWarnings: cleanArray(value.seniorityWarnings),
    sourceDomain,
    sourceUrl,
  };

  const seed = job.jobUrl || `${job.title}:${job.employer}:${sourceUrl}`;
  job.id = crypto.createHash("sha256").update(seed).digest("hex").slice(0, 20);
  return job;
}

function scoreJob(job) {
  const evidenceText = [job.title, job.description, ...job.juniorEvidence].join(" ");
  const earlySignalCount = EARLY_SIGNALS.filter((signal) => hasSignal(evidenceText, [signal])).length;
  const hasExplicitJuniorEvidence = job.juniorEvidence.length > 0;
  const accessibility = Math.min(1, earlySignalCount * 0.28 + (hasExplicitJuniorEvidence ? 0.35 : 0));
  const transferable = Math.min(1, job.transferableSkills.length / 3);
  const futureRelevant = Math.min(1, job.futureRelevantSignals.length / 2);
  const learning = Math.min(1, job.learningSignals.length / 2);
  const experienceWarning = /(?:5\+|at least 5|five or more)\s+years?/i.test(job.description);
  const seniorityWarning =
    job.seniorityWarnings.length > 0 || hasSignal(job.title, SENIOR_SIGNALS) || experienceWarning;
  const score = accessibility * 40 + transferable * 30 + futureRelevant * 20 + learning * 10;

  return {
    accessibility,
    seniorityWarning,
    score: Math.max(0, score - (seniorityWarning ? 60 : 0)),
  };
}

function evidenceSentence(items, fallback) {
  const evidence = items.length ? items.slice(0, 2).join("; ") : fallback;
  return cleanString(evidence, 220);
}

function buildReasons(job) {
  const earlyTitleSignal = EARLY_SIGNALS.find((signal) => hasSignal(job.title, [signal]));
  const accessibleFallback = earlyTitleSignal
    ? `The job title explicitly includes “${earlyTitleSignal},” an early-career signal.`
    : "The listing contains limited entry-level detail; review its requirements before applying.";
  const skillsFallback = job.description
    ? `The listing describes this work: ${job.description}`
    : "The listing does not name specific transferable skills.";
  const careerFallback = job.learningSignals.length
    ? evidenceSentence(job.learningSignals, "")
    : "The listing does not state a specific future-focused domain or learning pathway.";

  return [
    {
      heading: "Accessible start",
      text: evidenceSentence(job.juniorEvidence, accessibleFallback),
    },
    {
      heading: "Skills you can build",
      text: evidenceSentence(job.transferableSkills, skillsFallback),
    },
    {
      heading: "Career exposure",
      text: evidenceSentence(job.futureRelevantSignals, careerFallback),
    },
  ];
}

function rankJobs(jobs) {
  const unique = new Map();
  jobs.forEach((job) => {
    const key = job.jobUrl || `${job.title.toLowerCase()}:${job.employer.toLowerCase()}:${job.sourceDomain}`;
    if (!unique.has(key)) unique.set(key, job);
  });

  return [...unique.values()]
    .map((job) => ({ job, ranking: scoreJob(job) }))
    .filter(({ ranking }) => ranking.accessibility > 0 && !ranking.seniorityWarning)
    .sort((first, second) => second.ranking.score - first.ranking.score)
    .slice(0, MAX_RESULTS)
    .map(({ job }, index) => ({
      id: job.id,
      rank: index + 1,
      title: job.title,
      employer: job.employer,
      location: job.location,
      jobUrl: job.jobUrl,
      postedDate: job.postedDate,
      employmentType: job.employmentType,
      sourceDomain: job.sourceDomain,
      reasons: buildReasons(job),
    }));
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

function validateUrls(value) {
  if (!Array.isArray(value)) throw new Error("Provide a list containing 1 to 5 public job-page URLs.");
  const supplied = value.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean);
  if (!supplied.length) throw new Error("Enter at least one public job-page URL.");
  if (supplied.length > MAX_URLS) throw new Error("Enter no more than 5 job-page URLs.");

  const unique = new Map();
  supplied.forEach((item) => {
    const parsed = validateUrl(item);
    parsed.hash = "";
    if (!unique.has(parsed.href)) unique.set(parsed.href, parsed);
  });
  return [...unique.values()];
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

async function extractSource(pageUrl, apiKey) {
  const domain = pageUrl.hostname.replace(/^www\./, "");
  const firecrawlResponse = await fetch(FIRECRAWL_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      url: pageUrl.href,
      formats: [{ type: "json", prompt: EXTRACTION_PROMPT, schema: JOB_SCHEMA }],
      onlyMainContent: true,
      timeout: 60000,
    }),
    signal: AbortSignal.timeout(70000),
  });
  const payload = await readJson(firecrawlResponse);

  if (!firecrawlResponse.ok || payload.success === false || !payload.data) {
    throw new Error(firecrawlResponse.status === 429 ? "Firecrawl usage is temporarily limited." : "Page extraction failed.");
  }

  const extractedJobs = Array.isArray(payload.data.json?.jobs) ? payload.data.json.jobs : [];
  const jobs = extractedJobs
    .slice(0, MAX_JOBS_PER_SOURCE)
    .map((job) => normalizeJob(job, pageUrl.href, domain))
    .filter(Boolean);

  return {
    jobs,
    source: {
      url: pageUrl.href,
      domain,
      status: jobs.length ? "extracted" : "no_jobs",
      message: jobs.length
        ? `${jobs.length} visible job${jobs.length === 1 ? "" : "s"} extracted.`
        : "No usable job listings were found on this page.",
    },
  };
}

module.exports = async function handler(request, response) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return response.status(405).json({ error: "Use POST to scan job pages." });
  }

  let urls;
  try {
    urls = validateUrls(readRequestBody(request).urls);
  } catch (error) {
    return response.status(400).json({ error: error.message });
  }

  const apiKey = process.env.FIRECRAWL_API_KEY;
  if (!apiKey) {
    return response.status(503).json({
      error: "Junior Job Scout is not configured yet. Add the Firecrawl API key and try again.",
    });
  }

  const results = await Promise.allSettled(urls.map((url) => extractSource(url, apiKey)));
  const jobs = [];
  const sources = results.map((result, index) => {
    if (result.status === "fulfilled") {
      jobs.push(...result.value.jobs);
      return result.value.source;
    }

    return {
      url: urls[index].href,
      domain: urls[index].hostname.replace(/^www\./, ""),
      status: "failed",
      message: "This page could not be cleanly extracted. Try another public job page.",
    };
  });

  if (sources.every((source) => source.status === "failed")) {
    return response.status(502).json({
      error: "None of the supplied job pages could be extracted. Try another public job page.",
      jobs: [],
      sources,
    });
  }

  const rankedJobs = rankJobs(jobs);
  return response.status(200).json({
    jobs: rankedJobs,
    sources,
    message: rankedJobs.length
      ? `${rankedJobs.length} promising junior opportunit${rankedJobs.length === 1 ? "y" : "ies"} found.`
      : "No qualifying junior opportunities were found in the visible listings.",
  });
};

module.exports._test = {
  buildReasons,
  normalizeJob,
  rankJobs,
  scoreJob,
  validateUrls,
};
