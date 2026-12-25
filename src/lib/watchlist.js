// src/lib/watchlist.js — watchlist tickers, CSV import, day-change math
// and the 7-day sparkline. Pure; never throws on bad input.
import { parseCsvTable, headerIndex, isHeaderRow } from "./csv-table.js";

export const WATCHLIST_CSV_TEMPLATE = "ticker\nAAPL\nMSFT\nNVDA\n";

export const TICKER_RE = /^[A-Za-z][A-Za-z0-9.-]{0,9}$/;

export function normalizeTicker(value) {
  return typeof value === "string" ? value.trim().toUpperCase() : "";
}

export function normalizeWatchlist(list) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const ticker = normalizeTicker(item);
    if (TICKER_RE.test(ticker) && !seen.has(ticker)) {
      seen.add(ticker);
      out.push(ticker);
    }
  }
  return out;
}

export function addWatchlistItem(list, ticker) {
  const base = normalizeWatchlist(list);
  const key = normalizeTicker(ticker);
  if (!TICKER_RE.test(key)) return { ok: false, list: base, error: "Enter a valid ticker, for example AAPL." };
  if (base.includes(key)) return { ok: false, list: base, error: `${key} is already in your watchlist.` };
  return { ok: true, list: [...base, key], error: null };
}

export function removeWatchlistItem(list, ticker) {
  const base = normalizeWatchlist(list);
  const key = normalizeTicker(ticker);
  if (!base.includes(key)) return { ok: false, list: base, error: "Ticker not in watchlist." };
  return { ok: true, list: base.filter((t) => t !== key), error: null };
}

export function parseWatchlistCsv(text) {
  const table = parseCsvTable(text);
  if (!table.ok) return { ok: false, error: "The CSV file is empty." };
  const hasHeader = isHeaderRow(table.rows[0]);
  let col = 0;
  let dataRows = table.rows;
  if (hasHeader) {
    col = headerIndex(table.rows[0], ["ticker", "symbol"]);
    if (col === -1) return { ok: false, error: "CSV header must include a ticker or symbol column." };
    dataRows = table.rows.slice(1);
  }
  const skipped = [];
  const seen = new Set();
  const tickers = [];
  dataRows.forEach((row, i) => {
    const rowNumber = i + (hasHeader ? 2 : 1);
    const raw = String(row[col] ?? "").trim();
    if (!raw) { skipped.push({ row: rowNumber, reason: "missing ticker" }); return; }
    const ticker = raw.toUpperCase();
    if (!TICKER_RE.test(ticker)) { skipped.push({ row: rowNumber, reason: `invalid ticker "${raw}"` }); return; }
    if (seen.has(ticker)) { skipped.push({ row: rowNumber, reason: `duplicate ticker ${ticker} in file` }); return; }
    seen.add(ticker);
    tickers.push(ticker);
  });
  if (tickers.length === 0) return { ok: false, error: "No valid tickers found in the CSV.", skipped };
  return { ok: true, tickers, skipped };
}

export function mergeWatchlistCsv(existing, text) {
  const base = normalizeWatchlist(existing);
  const parsed = parseWatchlistCsv(text);
  if (!parsed.ok) return { ok: false, list: base, added: 0, duplicates: [], skipped: parsed.skipped ?? [], error: parsed.error };
  const list = [...base];
  const duplicates = [];
  let added = 0;
  for (const ticker of parsed.tickers) {
    if (list.includes(ticker)) { duplicates.push(ticker); continue; }
    list.push(ticker);
    added += 1;
  }
  return { ok: true, list, added, duplicates, skipped: parsed.skipped, error: null };
}

// Latest close vs the previous close, plus the last `sparkDays` closes for
// the trend sparkline. Daily bars only, so "today" is the latest daily
// close and the sparkline covers the last 7 trading days.
export function watchlistQuote(candles, { sparkDays = 7 } = {}) {
  const closes = [...(Array.isArray(candles) ? candles : [])]
    .filter((c) => c && typeof c.date === "string" && Number.isFinite(c.close))
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .map((c) => ({ date: c.date, close: c.close }));
  if (closes.length === 0) {
    return { available: false, last: null, prev: null, change: null, changePct: null, date: null, sparkCloses: [] };
  }
  const last = closes[closes.length - 1];
  const prev = closes.length > 1 ? closes[closes.length - 2] : null;
  const change = prev ? last.close - prev.close : null;
  return {
    available: true,
    last: last.close,
    prev: prev?.close ?? null,
    change,
    changePct: prev && prev.close !== 0 && change !== null ? (change / prev.close) * 100 : null,
    date: last.date,
    sparkCloses: closes.slice(-sparkDays).map((c) => c.close),
  };
}

// Small SVG trend line, Yahoo-style: coloured by first→last direction,
// with a dotted baseline at the first close. Flat series stay flat.
export function sparklineSvg(closes, { width = 76, height = 28 } = {}) {
  const values = [...(Array.isArray(closes) ? closes : [])].filter(Number.isFinite);
  if (values.length < 2) return `<span class="spark-na">—</span>`;
  const pad = 3;
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (!(max > min)) { min -= 1; max += 1; }
  const x = (i) => (i / (values.length - 1)) * width;
  const y = (v) => pad + (1 - (v - min) / (max - min)) * (height - pad * 2);
  const points = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const up = values[values.length - 1] >= values[0];
  const color = up ? "#15803d" : "#b91c1c";
  return `<svg class="sparkline" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="7-day price trend"><title>${values[0]} to ${values[values.length - 1]}</title><line x1="0" x2="${width}" y1="${y(values[0]).toFixed(1)}" y2="${y(values[0]).toFixed(1)}" stroke="#94a3b8" stroke-width="1" stroke-dasharray="2 3" /><polyline points="${points}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" /><circle cx="${x(values.length - 1).toFixed(1)}" cy="${y(values[values.length - 1]).toFixed(1)}" r="2.2" fill="${color}" /></svg>`;
}
