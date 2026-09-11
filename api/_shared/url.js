function isPrivateHostname(hostname) {
  const name = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (name === "localhost" || name === "::1" || name.endsWith(".local")) return true;

  const parts = name.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return (
      name === "0:0:0:0:0:0:0:1" ||
      (name.includes(":") && (name.startsWith("fe80:") || name.startsWith("fc") || name.startsWith("fd")))
    );
  }

  return (
    parts[0] === 10 ||
    parts[0] === 127 ||
    parts[0] === 0 ||
    (parts[0] === 169 && parts[1] === 254) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
  );
}

function validateUrl(value) {
  if (typeof value !== "string" || !value.trim()) throw new Error("A webpage URL is required.");

  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error("Enter a valid webpage URL beginning with http:// or https://.");
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Only http:// and https:// webpage URLs are allowed.");
  }
  if (parsed.username || parsed.password || isPrivateHostname(parsed.hostname)) {
    throw new Error("Enter a public webpage URL without credentials.");
  }

  return parsed;
}

module.exports = { isPrivateHostname, validateUrl };
