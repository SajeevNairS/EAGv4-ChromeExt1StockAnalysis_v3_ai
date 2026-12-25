// src/llm/partial-report.js — best-effort extraction of COMPLETE values
// from a truncated JSON reply, so the UI can show a readable preview while
// the model is still streaming. Only values whose closing delimiter has
// arrived are returned: a half-written string, number, or citation object
// is dropped, never guessed. Pure; never throws.
import { PROSE_SECTIONS } from "./report-schema.js";

const STRING_KEYS = new Set([...PROSE_SECTIONS, "verdict"]);

// Index just past the closing quote of the JSON string starting at
// text[start] (text[start] === '"'), honouring backslash escapes.
// Returns -1 when the string is still streaming (no closing quote yet).
function scanStringEnd(text, start) {
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") { i += 2; continue; }
    if (ch === '"') return i + 1;
    i += 1;
  }
  return -1;
}

function stripFences(text) {
  let cleaned = String(text ?? "").trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return cleaned.trim();
}

// Scan one complete {...} object starting at text[start] === '{', string
// aware. Returns { end, value } or null when the object is incomplete.
function scanObject(text, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === "{") depth += 1;
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return { end: i + 1, value: JSON.parse(text.slice(start, i + 1)) };
        } catch {
          return null;
        }
      }
    }
  }
  return null; // ran out of input: still streaming
}

// Collect every complete citation object inside a "citations": [...] array
// starting at text[start] === '['. Stops at the array's closing ']'
// (string aware) or at the end of the input; incomplete objects are dropped.
function scanCitations(text, start) {
  const citations = [];
  let inString = false;
  let escaped = false;
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      i += 1;
      continue;
    }
    if (ch === '"') { inString = true; i += 1; continue; }
    if (ch === "]") break;
    if (ch === "{") {
      const obj = scanObject(text, i);
      if (!obj) break;
      if (typeof obj.value?.metric === "string" && Number.isFinite(obj.value?.value)) {
        citations.push({ metric: obj.value.metric, value: obj.value.value });
      }
      i = obj.end;
      continue;
    }
    i += 1;
  }
  return citations;
}

export function parsePartialReport(raw) {
  const result = { fields: {}, verdict: undefined, confidence: undefined, citations: [] };
  try {
    const text = stripFences(raw);
    if (!text.startsWith("{")) return result;
    const keyRe = /"([A-Za-z_][A-Za-z0-9_]*)"\s*:\s*/g;
    let match;
    while ((match = keyRe.exec(text)) !== null) {
      const key = match[1];
      const valueStart = match.index + match[0].length;
      if (STRING_KEYS.has(key)) {
        if (text[valueStart] !== '"') continue;
        const end = scanStringEnd(text, valueStart);
        if (end === -1) continue; // still streaming
        let decoded;
        try { decoded = JSON.parse(text.slice(valueStart, end)); } catch { continue; }
        if (key === "verdict") result.verdict = decoded;
        else result.fields[key] = decoded;
      } else if (key === "confidence") {
        const numRe = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
        numRe.lastIndex = valueStart;
        const numMatch = numRe.exec(text);
        if (!numMatch) continue;
        // Only accept the number once the token is closed by ',' or '}' —
        // otherwise "0." at the end of the buffer would read as 0.
        let next = numMatch.index + numMatch[0].length;
        while (text[next] === " " || text[next] === "\n" || text[next] === "\t" || text[next] === "\r") next += 1;
        if (text[next] !== "," && text[next] !== "}") continue;
        const value = Number(numMatch[0]);
        if (Number.isFinite(value)) result.confidence = value;
      } else if (key === "citations" && text[valueStart] === "[") {
        result.citations = scanCitations(text, valueStart);
      }
    }
  } catch {
    // A preview must never break the streaming view.
    return { fields: {}, verdict: undefined, confidence: undefined, citations: [] };
  }
  return result;
}
