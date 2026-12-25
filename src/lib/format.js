// src/lib/format.js — pure formatters. Never let NaN / Infinity / null /
// undefined reach the DOM: every formatter returns an em dash for bad input.
export const FALLBACK = "—";

export function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

export function safeNumber(value) {
  return isFiniteNumber(value) ? value : null;
}

/** Percent value stored as a percent number (e.g. 12.34 means 12.34%). */
export function formatPct(value, decimals = 1, { signed = false } = {}) {
  if (!isFiniteNumber(value)) return FALLBACK;
  const sign = signed && value > 0 ? "+" : "";
  return `${sign}${value.toFixed(decimals)}%`;
}

/** Percent value stored as a decimal (e.g. 0.1234 means 12.34%). */
export function formatPctDecimal(value, decimals = 1, options = {}) {
  if (!isFiniteNumber(value)) return FALLBACK;
  return formatPct(value * 100, decimals, options);
}

export function formatMoney(value, decimals = 2) {
  if (!isFiniteNumber(value)) return FALLBACK;
  const sign = value < 0 ? "−" : "";
  const abs = Math.abs(value);
  return `${sign}$${abs.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

/** Compact money for large fundamentals: $391.0B, $12.4M, $850K. */
export function formatCompact(value) {
  if (!isFiniteNumber(value)) return FALLBACK;
  const sign = value < 0 ? "−" : "";
  const abs = Math.abs(value);
  if (abs >= 1e12) return `${sign}$${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return formatMoney(value, 0);
}

export function formatNumber(value, decimals = 0) {
  if (!isFiniteNumber(value)) return FALLBACK;
  return value.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/** Share counts: 15,700,000,000 -> "15.7B shares" */
export function formatShares(value) {
  if (!isFiniteNumber(value)) return FALLBACK;
  if (Math.abs(value) >= 1e9) return `${(value / 1e9).toFixed(2)}B shares`;
  if (Math.abs(value) >= 1e6) return `${(value / 1e6).toFixed(1)}M shares`;
  return `${formatNumber(value, 0)} shares`;
}

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

export function formatDate(iso) {
  if (typeof iso !== "string" || iso.length < 10) return FALLBACK;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!match) return FALLBACK;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return FALLBACK;
  return `${MONTHS[month - 1]} ${day}, ${year}`;
}

/** Generic safe text: strings pass through, anything else becomes a dash. */
export function safeText(value) {
  if (typeof value === "string" && value.trim() !== "") return value;
  if (isFiniteNumber(value)) return String(value);
  return FALLBACK;
}

/** HTML-escape for injecting data into innerHTML templates. */
export function escapeHtml(value) {
  return safeText(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
