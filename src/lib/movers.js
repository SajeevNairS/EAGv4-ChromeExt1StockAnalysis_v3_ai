// src/lib/movers.js — market-mover ranking from daily closes. Pure.
// Sources supply daily bars only, so "today" is the latest close vs the
// previous close. changePct follows the watchlist convention: a percent
// number (2.5 means +2.5%), rendered with formatPct.

// A liquid universe of large US stocks and broad ETFs: big enough that
// gainers/losers/most-active are meaningful, small enough to fetch in a
// few batched rounds.
export const MOVERS_UNIVERSE = Object.freeze([
  "AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "GOOG", "AVGO", "JPM", "XOM",
  "UNH", "V", "MA", "PG", "HD", "CVX", "COST", "PEP", "TMUS", "QQQ",
  "SPY", "IWM", "DIA", "AMD", "INTC", "CSCO", "ORCL", "NFLX", "TSLA", "AMGN",
  "ABBV", "LLY", "JNJ", "BAC", "WMT", "DIS", "NKE", "MCD", "KO", "BA",
  "CAT", "GS", "C", "CRM", "ADBE",
]);

// Latest close vs previous close for one ticker, or null when the series
// cannot support a change (fewer than two bars, bad/zero closes).
export function moverFromCandles(ticker, candles) {
  if (!Array.isArray(candles) || candles.length < 2) return null;
  const sorted = [...candles].sort((a, b) => (a?.date < b?.date ? -1 : a?.date > b?.date ? 1 : 0));
  const last = sorted[sorted.length - 1];
  const prev = sorted[sorted.length - 2];
  const price = Number(last?.close);
  const prevClose = Number(prev?.close);
  if (!Number.isFinite(price) || !Number.isFinite(prevClose) || price <= 0 || prevClose <= 0) return null;
  const volume = Number(last?.volume);
  return {
    ticker: String(ticker ?? "").toUpperCase(),
    date: last?.date ?? null,
    price,
    prevClose,
    changePct: ((price - prevClose) / prevClose) * 100,
    volume: Number.isFinite(volume) && volume >= 0 ? volume : null,
  };
}

const byTicker = (a, b) => (a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : 0);

// Top `count` gainers (changePct > 0), losers (changePct < 0) and most
// active (largest latest volume). Ties break by ticker for stable output;
// bad entries are ignored, never fatal.
export function rankMovers(entries, count = 5) {
  const valid = (Array.isArray(entries) ? entries : [])
    .filter((e) => e && Number.isFinite(e.changePct) && Number.isFinite(e.price));
  const gainers = valid.filter((e) => e.changePct > 0)
    .sort((a, b) => b.changePct - a.changePct || byTicker(a, b)).slice(0, count);
  const losers = valid.filter((e) => e.changePct < 0)
    .sort((a, b) => a.changePct - b.changePct || byTicker(a, b)).slice(0, count);
  const mostActive = valid.filter((e) => Number.isFinite(e.volume) && e.volume > 0)
    .sort((a, b) => b.volume - a.volume || byTicker(a, b)).slice(0, count);
  return { gainers, losers, mostActive };
}
