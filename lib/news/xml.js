const { XMLParser, XMLValidator } = require("fast-xml-parser");

class FeedXmlError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function invalidXml() {
  return new FeedXmlError("malformed", "The response contained malformed XML.");
}

function unsupportedXml(message) {
  return new FeedXmlError("unsupported", message);
}

function findTagEnd(xml, start, maxLength) {
  let quote = "";
  const end = Math.min(xml.length, start + maxLength);
  for (let index = start + 1; index < end; index += 1) {
    const char = xml[index];
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === ">") {
      return index;
    } else if (char === "<") {
      throw invalidXml();
    }
  }

  if (end < xml.length) throw unsupportedXml("An XML tag exceeded the supported length.");
  throw invalidXml();
}

function skipSection(xml, start, closing) {
  const end = xml.indexOf(closing, start);
  if (end === -1) throw invalidXml();
  return end + closing.length;
}

function checkReferences(text) {
  for (const match of text.matchAll(/&(?:(#x([\da-fA-F]{1,6})|#(\d{1,7})|amp|apos|gt|lt|quot);)?/g)) {
    if (!match[1]) throw invalidXml();
    if (!match[2] && !match[3]) continue;
    const value = match[2] ? Number.parseInt(match[2], 16) : Number(match[3]);
    if (value === 9 || value === 10 || value === 13) continue;
    if (value < 32 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff) ||
        value === 0xfffe || value === 0xffff) throw invalidXml();
  }
}

// Check work bounds before passing XML to the library's validator and parser.
// The validator still checks names, matching tags and attribute syntax.
function checkMarkup(xml, limits) {
  let cursor = 0;
  let depth = 0;
  let roots = 0;
  let elements = 0;

  while (cursor < xml.length) {
    const start = xml.indexOf("<", cursor);
    const text = xml.slice(cursor, start === -1 ? xml.length : start);
    if (depth === 0 && text.trim()) throw invalidXml();
    checkReferences(text);
    if (start === -1) break;

    if (xml.startsWith("<!--", start)) {
      cursor = skipSection(xml, start + 4, "-->");
      continue;
    }
    if (xml.startsWith("<![CDATA[", start)) {
      if (depth === 0) throw invalidXml();
      cursor = skipSection(xml, start + 9, "]]>");
      continue;
    }
    if (start === 0 && /^<\?xml\s/.test(xml)) {
      cursor = skipSection(xml, start + 5, "?>");
      if (cursor > limits.xmlTagLength) throw unsupportedXml("The XML declaration was too long.");
      const declaration = xml.slice(0, cursor);
      const encoding = declaration.match(/\bencoding\s*=\s*(['"])(.*?)\1/);
      if (encoding && !/^utf-8$/i.test(encoding[2])) {
        throw unsupportedXml("Only UTF-8 XML feeds are supported.");
      }
      continue;
    }
    if (xml.startsWith("<!", start) || xml.startsWith("<?", start)) {
      throw unsupportedXml("DTD declarations and processing instructions are disabled.");
    }

    const end = findTagEnd(xml, start, limits.xmlTagLength);
    checkReferences(xml.slice(start, end));
    if (xml[start + 1] === "/") {
      depth -= 1;
      if (depth < 0) throw invalidXml();
    } else {
      if (depth === 0) roots += 1;
      elements += 1;
      if (elements > limits.xmlElements || depth + 1 > limits.xmlDepth) {
        throw unsupportedXml("The feed exceeded the XML structure limits.");
      }
      if (xml[end - 1] !== "/") depth += 1;
    }
    cursor = end + 1;
  }

  if (roots !== 1 || depth !== 0) throw invalidXml();
}

function feedEntries(xml, limits) {
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/u.test(xml)) throw invalidXml();
  checkMarkup(xml, limits);
  if (XMLValidator.validate(xml) !== true) throw invalidXml();

  const parser = new XMLParser({
    ignoreAttributes: false,
    removeNSPrefix: true,
    cdataPropName: "#cdata",
    parseTagValue: false,
    parseAttributeValue: false,
    processEntities: false,
    ignoreDeclaration: true,
    maxNestedTags: limits.xmlDepth,
  });

  let document;
  try {
    document = parser.parse(xml);
  } catch {
    throw invalidXml();
  }

  if (Object.hasOwn(document, "feed")) return [document.feed?.entry ?? []].flat();
  if (Object.hasOwn(document, "rss")) {
    const channel = document.rss?.channel;
    if (channel === undefined || Array.isArray(channel)) throw invalidXml();
    return [channel?.item ?? []].flat();
  }
  throw unsupportedXml("The document was neither an RSS nor an Atom feed.");
}

module.exports = { feedEntries, FeedXmlError };
