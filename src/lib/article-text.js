// src/lib/article-text.js — pure text shaping for article scans: sentence
// splitting, usability checks and truncation. No DOM, no chrome, no fetch;
// the page-context extraction itself lives in src/ui/extract-article.js.
export const MIN_ARTICLE_CHARS = 200;
export const MIN_ARTICLE_SENTENCES = 3;
export const MAX_ARTICLE_CHARS = 12000;

export function normalizeWhitespace(text) {
  return typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
}

// Split into sentences, keeping the terminator. A boundary is terminal
// punctuation followed by whitespace and a capitalised (or quoted) start,
// which keeps decimals like "12.5" and abbreviations mid-sentence intact.
// Trailing text without a terminator is kept as a final sentence.
export function splitSentences(text) {
  const normalized = normalizeWhitespace(text);
  if (!normalized) return [];
  const sentences = [];
  let start = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch !== "." && ch !== "!" && ch !== "?") continue;
    const next = normalized[i + 1];
    if (next !== undefined && next !== " ") continue;
    const after = normalized[i + 2];
    if (after === undefined) {
      sentences.push(normalized.slice(start).trim());
      start = i + 1;
    } else if (/[A-Z"“‘(]/.test(after)) {
      sentences.push(normalized.slice(start, i + 1).trim());
      start = i + 2;
    }
  }
  const tail = normalized.slice(start).trim();
  if (tail) sentences.push(tail);
  return sentences.filter(Boolean);
}

export function isUsableArticleText(text, { minChars = MIN_ARTICLE_CHARS, minSentences = MIN_ARTICLE_SENTENCES } = {}) {
  if (typeof text !== "string") return false;
  if (normalizeWhitespace(text).length < minChars) return false;
  return splitSentences(text).length >= minSentences;
}

// Cut to at most maxChars on a sentence boundary so the model never sees a
// half-sentence it might misquote; always keeps at least the first sentence
// (truncated hard only when a single sentence exceeds the cap).
export function truncateArticle(text, maxChars = MAX_ARTICLE_CHARS) {
  const normalized = normalizeWhitespace(text);
  if (normalized.length <= maxChars) return normalized;
  const sentences = splitSentences(normalized);
  let out = "";
  for (const sentence of sentences) {
    if (!out && sentence.length > maxChars) return sentence.slice(0, maxChars).trim();
    if (out && out.length + 1 + sentence.length > maxChars) break;
    out = out ? `${out} ${sentence}` : sentence;
    if (out.length >= maxChars) break;
  }
  return out || normalized.slice(0, maxChars).trim();
}
