// src/lib/rss.js — pure RSS 2.0 / Atom feed parser.
// Feeds from the curated allowlist (src/sources/news.js) are parsed here so
// the fetcher stays thin and tests can run offline. No DOMParser, no
// network: a small regex-based extractor that handles CDATA, XML entities
// and the field variants real feeds use. Never throws; a feed that is not
// recognizable XML reports { ok: false }, a well-formed feed with no items
// reports { ok: true, items: [] } — an empty feed is not a failure.
// Item shape: { title, link, publishedAt (ISO string | null), source,
// description (plain text | null), author (string | null), categories }.
// Only items with a non-empty title and an http(s) link are kept.
export const RSS_ITEM_CAP = 30;

function unwrapCdata(text) {
  return String(text ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

export function decodeEntities(text) {
  return String(text ?? "")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

// Strip markup and normalize whitespace after decoding, for display text.
export function stripHtml(text) {
  return decodeEntities(unwrapCdata(text))
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// First occurrence of <tag ...>...</tag> in a block, unwrapped + decoded.
// `tag` may be a namespace-prefixed name ("dc:creator"). Returns null when
// the tag is absent or its text is empty.
function field(block, tag) {
  const match = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i").exec(block);
  if (!match) return null;
  const value = decodeEntities(unwrapCdata(match[1])).trim();
  return value === "" ? null : value;
}

// Atom <link> is an attribute, not text. Prefer rel="alternate", else the
// first link with an href. Returns null when there is no usable href.
function atomLink(block) {
  const links = [...block.matchAll(/<link\b([^>]*)>/gi)].map((m) => m[1]);
  const pick = links.find((attrs) => /rel\s*=\s*["']alternate["']/i.test(attrs)) ?? links[0];
  if (!pick) return null;
  const href = /href\s*=\s*["']([^"']+)["']/i.exec(pick)?.[1];
  return href ? decodeEntities(href) : null;
}

function allFields(block, tag) {
  const out = [];
  for (const match of block.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "gi"))) {
    const value = decodeEntities(unwrapCdata(match[1])).trim();
    if (value) out.push(value);
  }
  return out;
}

function isHttpUrl(value) {
  return typeof value === "string" && /^https?:\/\//i.test(value.trim());
}

function toIso(value) {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function rssItem(block) {
  const title = field(block, "title");
  const link = field(block, "link");
  if (!title || !isHttpUrl(link)) return null;
  const descriptionRaw = field(block, "description") ?? field(block, "content:encoded") ?? field(block, "summary") ?? field(block, "content");
  const description = descriptionRaw ? stripHtml(descriptionRaw).slice(0, 300) : null;
  return {
    title,
    link,
    publishedAt: toIso(field(block, "pubDate") ?? field(block, "published") ?? field(block, "updated") ?? field(block, "date")),
    source: field(block, "source"),
    description: description || null,
    author: field(block, "dc:creator") ?? field(block, "author") ?? null,
    categories: allFields(block, "category"),
    guid: field(block, "guid"),
  };
}

function atomEntry(block) {
  const title = field(block, "title");
  const link = atomLink(block) ?? field(block, "link");
  if (!title || !isHttpUrl(link)) return null;
  const descriptionRaw = field(block, "summary") ?? field(block, "content");
  const description = descriptionRaw ? stripHtml(descriptionRaw).slice(0, 300) : null;
  const authorBlock = /<author\b[^>]*>([\s\S]*?)<\/author>/i.exec(block)?.[1];
  return {
    title,
    link,
    publishedAt: toIso(field(block, "published") ?? field(block, "updated") ?? field(block, "date")),
    source: null,
    description: description || null,
    author: authorBlock ? field(authorBlock, "name") : null,
    categories: allFields(block, "category"),
    guid: field(block, "id"),
  };
}

export function parseRss(xml) {
  if (typeof xml !== "string" || xml.trim() === "") return { ok: false, reason: "empty_feed" };
  const isAtom = /<feed[\s>]/i.test(xml);
  const isRss = /<rss[\s>]/i.test(xml);
  if (!isAtom && !isRss) return { ok: false, reason: "not_xml" };
  const entryTag = isAtom ? "entry" : "item";
  const extractor = isAtom ? atomEntry : rssItem;
  const seen = new Set();
  const items = [];
  for (const match of xml.matchAll(new RegExp(`<${entryTag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${entryTag}>`, "gi"))) {
    const parsed = extractor(match[1]);
    if (!parsed) continue;
    const key = parsed.guid || parsed.link;
    if (seen.has(key)) continue;
    seen.add(key);
    // guid is an internal dedupe key, not part of the headline contract.
    const { guid: _guid, ...item } = parsed;
    items.push(item);
    if (items.length >= RSS_ITEM_CAP) break;
  }
  return { ok: true, items };
}
