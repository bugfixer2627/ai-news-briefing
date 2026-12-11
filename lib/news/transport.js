class SourceFailure extends Error {
  constructor(status, message, details = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function timeoutFailure() {
  return new SourceFailure("timeout", "The feed did not finish within the collection deadline.");
}

async function withDeadline(operation, timeoutMs) {
  const controller = new AbortController();
  const expiresAt = performance.now() + timeoutMs;
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = timeoutFailure();
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });

  try {
    const result = await Promise.race([
      deadline,
      Promise.resolve().then(() => operation(controller.signal)),
    ]);
    // A bounded synchronous parse still counts against the elapsed deadline.
    if (performance.now() >= expiresAt) throw timeoutFailure();
    return result;
  } finally {
    clearTimeout(timer);
  }
}

function fetchLive(source, signal) {
  return fetch(source.url, {
    headers: {
      Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9",
      "User-Agent": "AI-News-Briefing/1.0 RSS reader",
    },
    redirect: "error",
    signal,
  });
}

function discardBody(body) {
  if (body) void body.cancel().catch(() => {});
}

function checkHttpStatus(response) {
  if (response.ok) return;
  discardBody(response.body);
  const details = { httpStatus: response.status };
  if (response.status === 429) {
    const retryAfter = response.headers.get("retry-after");
    if (/^\d{1,5}$/.test(retryAfter ?? "")) details.retryAfterSeconds = Number(retryAfter);
    throw new SourceFailure("rate_limited", "The publisher rate-limited the feed request.", details);
  }
  throw new SourceFailure("http_error", "The upstream feed returned an HTTP error.", details);
}

function oversizedResponse() {
  return new SourceFailure("oversized", "The feed exceeded the configured byte limit.");
}

async function readFeed(source, transport, signal, maxBytes) {
  const response = await transport(source, signal);
  if (signal.aborted) {
    discardBody(response.body);
    signal.throwIfAborted();
  }

  checkHttpStatus(response);
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null && Number(contentLength) > maxBytes) {
    discardBody(response.body);
    throw oversizedResponse();
  }
  if (!response.body) return "";

  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  const chunks = [];
  let size = 0;

  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        cancel();
        throw oversizedResponse();
      }
      chunks.push(value);
    }
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
  } catch {
    throw new SourceFailure("malformed", "The response contained invalid UTF-8.");
  }
}

module.exports = { SourceFailure, fetchLive, readFeed, timeoutFailure, withDeadline };
