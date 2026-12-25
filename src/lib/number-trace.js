// src/lib/number-trace.js — every number in report prose must come from
// the fact sheet. This is the anti-hallucination gate: a figure the model
// invented (or rounded from nowhere) fails validation and costs a retry.
// Pure text + numbers only; no chrome/fetch/window.
import { factSheetNumbers } from "./fact-sheet.js";

const TOKEN_PATTERN = /-?\d+(?:\.\d+)?%?/g;

function isWordChar(ch) {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

function decimalsOf(token) {
  const dot = token.indexOf(".");
  return dot === -1 ? 0 : token.length - dot - 1;
}

function roundTo(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

// Extract numeric tokens from prose. A token glued to a word character
// (e.g. "AAPL2" or "x3y") is part of an identifier, not a figure, and is
// ignored. A trailing % is kept as part of the token.
export function extractNumbers(text) {
  if (typeof text !== "string") return [];
  const tokens = [];
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    const token = match[0];
    const before = text[match.index - 1];
    const after = text[match.index + token.length];
    const next = text[match.index + token.length + 1];
    if (isWordChar(before) || isWordChar(after)) continue;
    // Period labels such as "50-day" / "200-day" name a window, not a figure.
    if (after === "-" && next !== undefined && /[A-Za-z]/.test(next)) continue;
    tokens.push(token);
  }
  return tokens;
}

function isYearToken(token) {
  if (token.includes(".") || token.includes("%")) return false;
  const value = Number(token);
  return Number.isInteger(value) && value >= 1900 && value <= 2100;
}

// A token traces if it equals some fact-sheet number when both are
// rounded to the token's own decimal precision (so "6.1" traces to a
// supplied 6.14, but a supplied 6.1 does not licence an invented "3").
// Four-digit years between 1900 and 2100 are always allowed.
export function tokenTraces(token, sheetNumbers) {
  if (isYearToken(token)) return true;
  const decimals = decimalsOf(token.replace(/%$/, ""));
  const numeric = Number(token.replace(/%$/, ""));
  if (!Number.isFinite(numeric)) return false;
  const rounded = roundTo(numeric, decimals);
  return sheetNumbers.some((candidate) => roundTo(candidate, decimals) === rounded);
}

export function findUntracedNumbers(text, factSheet) {
  const sheetNumbers = factSheetNumbers(factSheet);
  const untraced = [];
  for (const token of extractNumbers(text)) {
    if (!tokenTraces(token, sheetNumbers)) untraced.push(token);
  }
  return untraced;
}

function firstMetricExample(factSheet) {
  const metrics = factSheet?.metrics;
  if (metrics && typeof metrics === "object") {
    for (const [key, entry] of Object.entries(metrics)) {
      if (typeof entry?.value === "number" && Number.isFinite(entry.value)) return `${key} = ${entry.value}`;
    }
  }
  const numbers = factSheetNumbers(factSheet);
  return numbers.length ? `${numbers[0]}` : "no supplied figures";
}

export function buildTraceError(untraced, factSheet, context) {
  if (!Array.isArray(untraced) || untraced.length === 0) return null;
  const token = untraced[0];
  const where = typeof context === "string" && context.trim() ? ` in ${context.trim()}` : "";
  return `number-trace: the figure "${token}"${where} does not appear in the supplied metrics. Use only the values provided, for example ${firstMetricExample(factSheet)}.`;
}
