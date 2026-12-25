// src/lib/yahoo-chart.js — parse Yahoo Finance chart API JSON
// (GET https://query2.finance.yahoo.com/v8/finance/chart/<SYM>?range=10y&interval=1d).
// This is the JavaScript equivalent of yfinance's public price history:
// yfinance itself is a Python library and cannot run inside a Chrome
// extension, but the same unauthenticated chart endpoint serves the data.
// No login, cookies or crumb are involved. Pure; never throws.
// Candle shape matches parseStooqCsv: { date, open, high, low, close, volume }.
function formatDateInTimeZone(epochSeconds, timeZone) {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
      .format(new Date(epochSeconds * 1000));
  } catch {
    // Unknown/invalid timezone: fall back to the UTC calendar date.
    return new Date(epochSeconds * 1000).toISOString().slice(0, 10);
  }
}

export function parseYahooChart(json) {
  const chart = json?.chart;
  if (chart?.error && typeof chart.error === "object") {
    return { ok: false, reason: "chart_error", detail: chart.error.description ?? chart.error.code ?? "Yahoo Finance chart error" };
  }
  const result = chart?.result?.[0];
  if (!result || typeof result !== "object") return { ok: false, reason: "invalid_payload" };
  const timestamps = result.timestamp;
  const quote = result.indicators?.quote?.[0];
  if (!Array.isArray(timestamps) || !quote || typeof quote !== "object") {
    return { ok: false, reason: "invalid_payload" };
  }
  const timeZone = typeof result.meta?.exchangeTimezoneName === "string" && result.meta.exchangeTimezoneName
    ? result.meta.exchangeTimezoneName
    : "America/New_York";
  const candles = [];
  for (let i = 0; i < timestamps.length; i += 1) {
    const open = quote.open?.[i], high = quote.high?.[i], low = quote.low?.[i], close = quote.close?.[i], volume = quote.volume?.[i];
    // Skip a bad/incomplete bar (Yahoo emits nulls for the in-progress day)
    // instead of failing the whole parse, as parseStooqCsv does.
    if (!Number.isFinite(timestamps[i]) || ![open, high, low, close, volume].every(Number.isFinite)) continue;
    candles.push({ date: formatDateInTimeZone(timestamps[i], timeZone), open, high, low, close, volume });
  }
  if (candles.length === 0) return { ok: false, reason: "no_rows" };
  candles.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  // Unadjusted close (not adjclose) to stay comparable with Stooq CSV closes.
  return { ok: true, candles };
}
