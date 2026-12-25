// src/lib/csv.js — parse Stooq daily-price CSV. Pure; never throws.
const EXPECTED_HEADER = "Date,Open,High,Low,Close,Volume";

export function parseStooqCsv(text) {
  if (typeof text !== "string" || text.trim() === "") {
    return { ok: false, reason: "empty" };
  }
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length === 0) return { ok: false, reason: "empty" };
  if (lines[0].trim() !== EXPECTED_HEADER) {
    return { ok: false, reason: "bad_header", detail: lines[0].trim() };
  }
  const candles = [];
  for (const line of lines.slice(1)) {
    const parts = line.split(",");
    if (parts.length < 6) continue;
    const [date, open, high, low, close, volume] = parts.map((p) => p.trim());
    const closeNum = Number(close);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(closeNum)) {
      continue; // skip a bad row instead of failing the whole parse
    }
    const nums = [open, high, low, volume].map(Number);
    if (nums.some((n) => !Number.isFinite(n))) continue;
    candles.push({
      date,
      open: Number(open),
      high: Number(high),
      low: Number(low),
      close: closeNum,
      volume: Number(volume),
    });
  }
  if (candles.length === 0) return { ok: false, reason: "no_rows" };
  candles.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { ok: true, candles };
}
