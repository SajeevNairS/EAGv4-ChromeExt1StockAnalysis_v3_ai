// src/agent/tools.js — the seventeen read-only tools the agent may call.
//
// The model chooses tools and narrates; every number comes from a tier-one
// calculator here. Tools never fetch the network themselves: data sources are
// injected as `deps` (bound by src/agent/run-live.js, faked in tests), and
// all arithmetic is delegated to src/lib (computeMetrics, healthScore,
// yearlyReturns, topMoves, runDCF, comparePeers, momentumSummary,
// monthAverages, portfolioTotals, watchlistQuote, sensitivityMatrix,
// extractEightKEvents) or to the pure extractors in src/sources
// (extractAlerts, fetchNews). Pure apart from the injected deps — no chrome,
// window, fetch or document.
//
// Every tool returns { ok: true, result } or { ok: false, error } and never
// throws. Percent values are rounded to one decimal; unavailable values are
// null, never zero.
import { computeMetrics, healthScore } from "../lib/metrics.js";
import { yearlyReturns, topMoves, dailyReturns, monthlyMatrix } from "../lib/returns.js";
import { runDCF, scenarioInputs, marginOfSafety, sensitivityMatrix } from "../lib/dcf.js";
import { comparePeers, relativePosition } from "../lib/peers.js";
import { momentumSummary } from "../lib/technicals.js";
import { monthAverages, monthName, quarterlyRanking, seasonalityNote } from "../lib/seasonality.js";
import { portfolioTotals } from "../lib/portfolio.js";
import { normalizeWatchlist, watchlistQuote } from "../lib/watchlist.js";
import { extractAlerts, ALERT_CAP, ALERT_WINDOW_DAYS } from "../sources/alerts.js";
import { extractEightKEvents, EIGHT_K_WINDOW_DAYS, EIGHT_K_LIMIT } from "../lib/eight-k.js";
import { fundamentalsSummary, technicalSummary, buildCurrentAnalysis } from "./analysis-snapshot.js";

export const TERMINAL_GROWTH = 0.03;
export const PRICE_WINDOW_DEFAULT_DAYS = 365;
export const PRICE_WINDOW_MIN_DAYS = 30;
export const PRICE_WINDOW_MAX_DAYS = 1825;
export const TECHNICALS_DEFAULT_DAYS = 730;
export const SEASONALITY_DEFAULT_DAYS = 1825;
export const SENSITIVITY_AXIS_MAX = 9;

const ok = (result) => ({ ok: true, result });
const fail = (error) => ({ ok: false, error });
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const round1 = (value) => (Number.isFinite(value) ? Math.round(value * 10) / 10 : null);
const normTicker = (value) => (typeof value === "string" ? value.trim().toUpperCase() : "");
function padCik(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits ? digits.padStart(10, "0") : "";
}
// Clamp an optional `days` argument to the shared price-window bounds.
function daysArg(value, fallback) {
  return Number.isFinite(value)
    ? Math.min(PRICE_WINDOW_MAX_DAYS, Math.max(PRICE_WINDOW_MIN_DAYS, Math.trunc(value)))
    : fallback;
}

// Fetch candles through the injected price source. Returns { ok, candles }
// or { ok: false, error } — callers turn the error into a tool failure.
async function fetchCandles(deps, ticker) {
  if (typeof deps?.fetchPrices !== "function") return { ok: false, error: "No price source is configured." };
  let res;
  try {
    res = await deps.fetchPrices(ticker);
  } catch (err) {
    return { ok: false, error: `Could not load price history for ${ticker}: ${err?.message ?? String(err)}` };
  }
  if (!res?.ok || !Array.isArray(res.candles) || res.candles.length === 0) {
    return { ok: false, error: `No price history was returned for ${ticker}. The price source may be unavailable, or the symbol may not trade.` };
  }
  return { ok: true, candles: [...res.candles].sort((a, b) => String(a.date ?? "").localeCompare(String(b.date ?? ""))) };
}

// Trim sorted candles to the trailing `days` window ending at the latest date.
function windowCandles(sorted, days) {
  const latestMs = Date.parse(sorted[sorted.length - 1]?.date);
  if (!Number.isFinite(latestMs)) return sorted.slice(-days);
  const cutoff = latestMs - days * 24 * 60 * 60 * 1000;
  const window = sorted.filter((c) => Number.isFinite(Date.parse(c.date)) && Date.parse(c.date) >= cutoff);
  return window.length > 0 ? window : [sorted[sorted.length - 1]];
}

// Margin of safety as a one-decimal percent, or null without a usable price.
// marginOfSafety returns { pct, ... }; the pct field is what tools report.
function mosPct(fairValue, price) {
  if (!Number.isFinite(price) || price <= 0) return null;
  return round1(marginOfSafety(fairValue, price).pct);
}

// Unwrap a tier-one { ok, <field> } result, or pass a plain value through.
function unwrap(res, field) {
  if (res && typeof res === "object" && "ok" in res) {
    if (!res.ok) return { ok: false };
    return { ok: true, value: field in res ? res[field] : res };
  }
  return { ok: true, value: res };
}

// ---------- resolve_ticker ----------

async function resolveTicker(args, deps) {
  const ticker = normTicker(args?.ticker);
  if (!ticker) return fail('A ticker symbol is required: pass a string such as "AAPL".');
  if (typeof deps?.fetchTickerMap !== "function") return fail("No ticker map source is configured.");
  let raw;
  try {
    raw = await deps.fetchTickerMap();
  } catch (err) {
    return fail(`Could not load the SEC company list: ${err?.message ?? String(err)}`);
  }
  if (raw?.ok === false) return fail("Could not load the SEC company list. The data source may be unavailable; try again shortly.");
  const map = raw?.map ?? raw;
  const entry = isObject(map)
    ? map[ticker] ?? Object.entries(map).find(([key]) => String(key).toUpperCase() === ticker)?.[1]
    : null;
  if (!entry) {
    // Price-only fallback (ETFs such as SPYM): the symbol has no SEC CIK, but
    // it may still trade. Confirm it actually returns prices before resolving
    // it — the same rule the dashboard uses — so a typo stays a failure.
    if (typeof deps?.fetchPrices === "function") {
      try {
        const probe = await deps.fetchPrices(ticker);
        if (probe?.ok && Array.isArray(probe.candles) && probe.candles.length > 0) {
          return ok({ ticker, cik: null, name: ticker, sic: null, industry: null, priceOnly: true });
        }
      } catch { /* fall through to the not-found error */ }
    }
    return fail(`No company named '${ticker}' was found in the SEC company list. Check the ticker and try again.`);
  }
  const cik = padCik(entry.cik ?? entry.CIK);
  let sic = null;
  let industry = null;
  if (cik && typeof deps?.fetchSubmissions === "function") {
    try {
      const unwrapped = unwrap(await deps.fetchSubmissions(cik), "data");
      if (unwrapped.ok) {
        sic = unwrapped.value?.sic ?? null;
        industry = unwrapped.value?.sicDescription ?? null;
      }
    } catch { /* SIC/industry are extras; a failure here is not fatal */ }
  }
  return ok({ cik, name: entry.name ?? entry.title ?? null, sic, industry, priceOnly: false });
}

// ---------- get_fundamentals ----------
// The summary itself lives in analysis-snapshot.js (shared with
// get_current_analysis); this handler only validates and fetches.

async function getFundamentals(args, deps) {
  const cik = padCik(args?.cik);
  if (!cik) return fail("A CIK is required: pass the 10-digit CIK returned by resolve_ticker.");
  if (typeof deps?.assembleFundamentals !== "function") return fail("No fundamentals source is configured.");
  let assembled;
  try {
    assembled = await deps.assembleFundamentals(cik);
  } catch (err) {
    return fail(`Could not load SEC fundamentals for CIK ${cik}: ${err?.message ?? String(err)}`);
  }
  const summary = fundamentalsSummary(assembled);
  if (!summary.ok) {
    return fail(summary.reason === "no_usable"
      ? `No usable fundamentals were returned for CIK ${cik}: every computed metric was unavailable.`
      : `No SEC fundamentals were returned for CIK ${cik}. The company may not file with the SEC, or the data source may be unavailable.`);
  }
  return ok({
    latestFy: summary.latestFy,
    metrics: summary.metrics,
    missing: summary.missing,
    metricCount: summary.metricCount,
    missingCount: summary.missingCount,
    health: summary.health,
  });
}

// ---------- get_price_history ----------

async function getPriceHistory(args, deps) {
  const ticker = normTicker(args?.ticker);
  if (!ticker) return fail('A ticker symbol is required: pass a string such as "AAPL".');
  const days = Number.isFinite(args?.days)
    ? Math.min(PRICE_WINDOW_MAX_DAYS, Math.max(PRICE_WINDOW_MIN_DAYS, Math.trunc(args.days)))
    : PRICE_WINDOW_DEFAULT_DAYS;
  if (typeof deps?.fetchPrices !== "function") return fail("No price source is configured.");
  let res;
  try {
    res = await deps.fetchPrices(ticker);
  } catch (err) {
    return fail(`Could not load price history for ${ticker}: ${err?.message ?? String(err)}`);
  }
  if (!res?.ok || !Array.isArray(res.candles) || res.candles.length === 0) {
    return fail(`No price history was returned for ${ticker}. The price source may be unavailable, or the symbol may not trade.`);
  }
  const sorted = [...res.candles].sort((a, b) => String(a.date ?? "").localeCompare(String(b.date ?? "")));
  const latest = sorted[sorted.length - 1];
  const latestMs = Date.parse(latest?.date);
  let window;
  if (Number.isFinite(latestMs)) {
    const cutoff = latestMs - days * 24 * 60 * 60 * 1000;
    window = sorted.filter((c) => Number.isFinite(Date.parse(c.date)) && Date.parse(c.date) >= cutoff);
    if (window.length === 0) window = [latest];
  } else {
    window = sorted.slice(-days);
  }
  return ok({
    ticker,
    days,
    latestDate: latest?.date ?? null,
    latestClose: Number.isFinite(latest?.close) ? latest.close : null,
    count: window.length,
    yearlyReturns: yearlyReturns(window),
    topMoves: topMoves(dailyReturns(window), 5),
  });
}

// ---------- run_dcf ----------

function translateDcfRefusal(reason) {
  const detail =
    reason === "discount_rate_must_exceed_terminal_growth"
      ? "the discount rate does not exceed the terminal growth rate (3%)"
      : reason === "shares_must_be_positive"
        ? "shares must be positive"
        : "one or more inputs is not a finite number";
  return `Cannot run a valuation with these inputs: ${detail}. A discount rate must exceed the terminal growth rate, and shares must be positive.`;
}

// One DCF run in runDCF's decimal-input shape: { ok: true, fairValue,
// enterpriseValue, marginOfSafetyPct } or { ok: false, reason }.
function dcfBaseResult(input, price) {
  const res = runDCF(input);
  if (!res.ok) return { ok: false, reason: res.reason };
  return {
    ok: true,
    fairValue: res.fairValue,
    enterpriseValue: res.enterpriseValue,
    marginOfSafetyPct: mosPct(res.fairValue, price),
  };
}

async function runDcf(args, deps) {
  void deps;
  const fields = ["fcfBase", "shares", "netDebt", "growth", "discountRate"];
  const bad = fields.filter((field) => !Number.isFinite(args?.[field]));
  if (!args || typeof args !== "object" || bad.length > 0) {
    return fail(`Cannot run a valuation with these inputs: ${bad.join(", ")} must be finite numbers.`);
  }
  const ticker = typeof args.ticker === "string" && args.ticker.trim() !== "" ? args.ticker.trim().toUpperCase() : null;
  // The tool speaks percents (growth: 8 means 8%); runDCF takes decimals.
  const baseInput = {
    fcfBase: args.fcfBase,
    shares: args.shares,
    netDebt: args.netDebt,
    growthYears1to5: args.growth / 100,
    growthYears6to10: args.growth / 100,
    terminalGrowth: TERMINAL_GROWTH,
    discountRate: args.discountRate / 100,
  };
  const price = Number.isFinite(args.price) && args.price > 0 ? args.price : null;
  const base = dcfBaseResult(baseInput, price);
  if (!base.ok) return fail(translateDcfRefusal(base.reason));
  const scenarios = {};
  for (const kind of ["bear", "base", "bull"]) {
    const res = dcfBaseResult(scenarioInputs(baseInput, kind), price);
    if (!res.ok) return fail(translateDcfRefusal(res.reason));
    scenarios[kind] = { fairValue: res.fairValue, enterpriseValue: res.enterpriseValue, marginOfSafetyPct: res.marginOfSafetyPct };
  }
  return ok({
    ticker,
    fairValue: base.fairValue,
    enterpriseValue: base.enterpriseValue,
    marginOfSafetyPct: base.marginOfSafetyPct,
    scenarios,
    inputsUsed: {
      ticker,
      fcfBase: args.fcfBase,
      shares: args.shares,
      netDebt: args.netDebt,
      growth: args.growth,
      discountRate: args.discountRate,
      terminalGrowth: TERMINAL_GROWTH,
      price,
    },
  });
}


// ---------- compare_peers ----------

async function loadPeerSets(deps) {
  if (typeof deps?.fetchPeerSets === "function") {
    const unwrapped = unwrap(await deps.fetchPeerSets(), "sets");
    if (!unwrapped.ok) return { ok: false, error: "Could not load the peer sets. The data source may be unavailable; try again shortly." };
    return { ok: true, sets: isObject(unwrapped.value) ? unwrapped.value : {} };
  }
  if (isObject(deps?.peerSets)) return { ok: true, sets: deps.peerSets };
  return { ok: false, error: "No peer sets are configured." };
}

// One comparison row from the injected data deps. Any failed fetch degrades
// to nulls for that part instead of throwing, so one bad peer never hides
// the rest of the comparison.
async function fetchCompanyRow(deps, ticker, tickerMap) {
  const row = { ticker, name: null, revenueGrowth: null, netMargin: null, operatingMargin: null, pe: null };
  const entry = tickerMap?.[ticker];
  if (entry) row.name = entry.name ?? entry.title ?? null;
  const cik = entry ? padCik(entry.cik ?? entry.CIK) : "";
  let eps = null;
  if (cik && typeof deps?.assembleFundamentals === "function") {
    try {
      const assembled = await deps.assembleFundamentals(cik);
      if (assembled?.ok && isObject(assembled.metrics)) {
        const m = computeMetrics(assembled).metrics;
        const val = (key) => (m[key]?.available && Number.isFinite(m[key].value) ? m[key].value : null);
        row.revenueGrowth = round1(val("revenue_growth_yoy"));
        row.netMargin = round1(val("net_margin"));
        row.operatingMargin = round1(val("operating_margin"));
        eps = val("eps_diluted");
      }
    } catch { /* row keeps nulls */ }
  }
  if (typeof deps?.fetchPrices === "function") {
    try {
      const res = await deps.fetchPrices(ticker);
      const candles = Array.isArray(res?.candles) ? res.candles : [];
      const latest = candles[candles.length - 1];
      if (Number.isFinite(latest?.close) && Number.isFinite(eps) && eps !== 0) {
        row.pe = round1(latest.close / eps);
      }
    } catch { /* pe stays null */ }
  }
  return row;
}

async function comparePeersTool(args, deps) {
  const ticker = normTicker(args?.ticker);
  if (!ticker) return fail('A ticker symbol is required: pass a string such as "AAPL".');
  let loaded;
  try {
    loaded = await loadPeerSets(deps);
  } catch (err) {
    return fail(`Could not load the peer sets: ${err?.message ?? String(err)}`);
  }
  if (!loaded.ok) return fail(loaded.error);
  const sets = loaded.sets;
  if (!Array.isArray(sets[ticker])) {
    return fail(`No peer set is configured for '${ticker}'. Available peer sets are: ${Object.keys(sets).sort().join(", ")}.`);
  }
  const peers = [...new Set(sets[ticker].filter((p) => typeof p === "string" && p.trim() !== ""))]
    .map((p) => p.trim().toUpperCase())
    .filter((p) => p !== ticker);
  if (peers.length === 0) return fail(`The peer set for '${ticker}' is empty; there is nothing to compare.`);
  let tickerMap = null;
  if (typeof deps?.fetchTickerMap === "function") {
    try {
      const raw = await deps.fetchTickerMap();
      if (raw?.ok === false) tickerMap = null;
      else tickerMap = isObject(raw?.map ?? raw) ? raw.map ?? raw : null;
    } catch { tickerMap = null; }
  }
  const targetRow = await fetchCompanyRow(deps, ticker, tickerMap);
  const peerRows = [];
  for (const peer of peers) peerRows.push(await fetchCompanyRow(deps, peer, tickerMap));
  const comparison = comparePeers(targetRow, peerRows);
  const targetPosition = {
    revenueGrowth: relativePosition(comparison.rows, comparison.rows, "revenueGrowth"),
    netMargin: relativePosition(comparison.rows, comparison.rows, "netMargin"),
    operatingMargin: relativePosition(comparison.rows, comparison.rows, "operatingMargin"),
    pe: relativePosition(comparison.rows, comparison.rows, "pe"),
  };
  return ok({ ticker, count: comparison.rows.length, rows: comparison.rows, targetPosition });
}


// ---------- get_portfolio ----------

// Load holdings from the injected store (or a static deps.holdings array).
async function loadHoldingsOr(args, deps) {
  void args;
  if (typeof deps?.loadHoldings === "function") {
    try {
      return { ok: true, holdings: await deps.loadHoldings() };
    } catch (err) {
      return { ok: false, error: `Could not load your portfolio: ${err?.message ?? String(err)}` };
    }
  }
  if (Array.isArray(deps?.holdings)) return { ok: true, holdings: deps.holdings };
  return { ok: false, error: "No portfolio source is configured." };
}

async function getPortfolio(args, deps) {
  const loaded = await loadHoldingsOr(args, deps);
  if (!loaded.ok) return fail(loaded.error);
  const clean = (Array.isArray(loaded.holdings) ? loaded.holdings : [])
    .filter((h) => h && typeof h.ticker === "string" && h.ticker.trim() !== "" && Number.isFinite(h.shares) && Number.isFinite(h.costBasis));
  if (clean.length === 0) {
    return ok({ count: 0, pricedCount: 0, marketValue: 0, costValue: 0, gain: 0, gainPct: null, missing: [], rows: [], available: false });
  }
  // Latest close per holding; a failed fetch leaves the holding unpriced
  // (reported in `missing`), never counted as zero.
  const priceMap = {};
  if (typeof deps?.fetchPrices === "function") {
    for (const holding of clean) {
      const ticker = holding.ticker.trim().toUpperCase();
      try {
        const res = await deps.fetchPrices(ticker);
        const candles = Array.isArray(res?.candles) ? res.candles : [];
        if (res?.ok && candles.length > 0) {
          const latest = [...candles].sort((a, b) => String(a.date ?? "").localeCompare(String(b.date ?? ""))).at(-1);
          if (Number.isFinite(latest?.close)) priceMap[ticker] = latest.close;
        }
      } catch { /* unpriced */ }
    }
  }
  const totals = portfolioTotals(clean, priceMap);
  return ok({
    count: clean.length,
    pricedCount: totals.pricedCount,
    marketValue: totals.marketValue,
    costValue: totals.costValue,
    gain: totals.gain,
    gainPct: round1(totals.gainPct),
    missing: totals.missing,
    rows: totals.rows.map((row) => ({ ...row, gainPct: round1(row.gainPct) })),
    available: totals.available,
  });
}

// ---------- get_watchlist ----------

async function getWatchlist(args, deps) {
  void args;
  let raw;
  if (typeof deps?.loadWatchlist === "function") {
    try {
      raw = await deps.loadWatchlist();
    } catch (err) {
      return fail(`Could not load your watchlist: ${err?.message ?? String(err)}`);
    }
  } else if (Array.isArray(deps?.watchlist)) {
    raw = deps.watchlist;
  } else {
    return fail("No watchlist source is configured.");
  }
  const tickers = normalizeWatchlist(raw);
  if (tickers.length === 0) return ok({ count: 0, quotes: [] });
  // Company names are best-effort extras; a failed map leaves names null.
  const names = {};
  if (typeof deps?.fetchTickerMap === "function") {
    try {
      const res = await deps.fetchTickerMap();
      const map = res?.ok === false ? null : isObject(res?.map ?? res) ? res.map ?? res : null;
      if (map) for (const [key, entry] of Object.entries(map)) names[key.toUpperCase()] = entry;
    } catch { /* names stay null */ }
  }
  const quotes = [];
  for (const ticker of tickers) {
    let quote = { available: false, last: null, prev: null, change: null, changePct: null, date: null, sparkCloses: [] };
    if (typeof deps?.fetchPrices === "function") {
      try {
        const res = await deps.fetchPrices(ticker);
        if (res?.ok && Array.isArray(res.candles)) quote = watchlistQuote(res.candles);
      } catch { /* quote stays unavailable */ }
    }
    quotes.push({
      ticker,
      name: names[ticker]?.name ?? names[ticker]?.title ?? null,
      available: quote.available,
      last: quote.last,
      prev: quote.prev,
      change: quote.change,
      changePct: round1(quote.changePct),
      date: quote.date,
      sparkCloses: quote.sparkCloses,
    });
  }
  return ok({ count: tickers.length, quotes });
}

// ---------- get_technicals ----------

async function getTechnicals(args, deps) {
  const ticker = normTicker(args?.ticker);
  if (!ticker) return fail('A ticker symbol is required: pass a string such as "AAPL".');
  const days = daysArg(args?.days, TECHNICALS_DEFAULT_DAYS);
  const fetched = await fetchCandles(deps, ticker);
  if (!fetched.ok) return fail(fetched.error);
  const window = windowCandles(fetched.candles, days);
  return ok({ ticker, days, ...technicalSummary(window) });
}

// ---------- get_seasonality ----------

async function getSeasonality(args, deps) {
  const ticker = normTicker(args?.ticker);
  if (!ticker) return fail('A ticker symbol is required: pass a string such as "AAPL".');
  const days = daysArg(args?.days, SEASONALITY_DEFAULT_DAYS);
  const fetched = await fetchCandles(deps, ticker);
  if (!fetched.ok) return fail(fetched.error);
  const window = windowCandles(fetched.candles, days);
  const averages = monthAverages(monthlyMatrix(window));
  const latest = window[window.length - 1];
  return ok({
    ticker,
    days,
    latestDate: latest?.date ?? null,
    count: window.length,
    months: averages.map((m) => ({
      month: m.month,
      name: monthName(m.month),
      meanPct: round1(m.meanPct),
      years: m.years,
      best: round1(m.best),
      worst: round1(m.worst),
    })),
    quarters: quarterlyRanking(dailyReturns(window)).map((q) => ({
      quarter: q.quarter,
      meanPct: round1(q.meanPct),
      observations: q.observations,
      rank: q.rank,
    })),
    note: seasonalityNote(averages),
  });
}

// ---------- get_recent_filings ----------

// With a ticker, check that one company; without one, check the portfolio
// holdings. SEC filings only — 8-K, 10-Q and 10-K inside the window.
async function getRecentFilings(args, deps) {
  const ticker = normTicker(args?.ticker);
  const windowDays = Number.isFinite(args?.windowDays)
    ? Math.min(365, Math.max(1, Math.trunc(args.windowDays)))
    : ALERT_WINDOW_DAYS;
  if (typeof deps?.fetchTickerMap !== "function" || typeof deps?.fetchSubmissions !== "function") {
    return fail("No SEC filings source is configured.");
  }
  let tickers;
  if (ticker) {
    tickers = [ticker];
  } else {
    const loaded = await loadHoldingsOr(args, deps);
    if (!loaded.ok) return fail(loaded.error);
    tickers = [...new Set((Array.isArray(loaded.holdings) ? loaded.holdings : []).map((h) => normTicker(h?.ticker)).filter(Boolean))];
  }
  if (tickers.length === 0) {
    return ok({ source: ticker ? "ticker" : "portfolio", tickers: [], alerts: [], skipped: [], windowDays });
  }
  let raw;
  try {
    raw = await deps.fetchTickerMap();
  } catch (err) {
    return fail(`Could not load the SEC company list: ${err?.message ?? String(err)}`);
  }
  if (raw?.ok === false) return fail("Could not load the SEC company list. The data source may be unavailable; try again shortly.");
  const map = isObject(raw?.map ?? raw) ? raw.map ?? raw : null;
  if (!map) return fail("Could not load the SEC company list. The data source may be unavailable; try again shortly.");
  const alerts = [];
  const skipped = [];
  for (const t of tickers) {
    const entry = map[t] ?? Object.entries(map).find(([key]) => String(key).toUpperCase() === t)?.[1];
    const cik = entry ? padCik(entry.cik ?? entry.CIK) : "";
    if (!cik) { skipped.push(t); continue; }
    try {
      const res = await deps.fetchSubmissions(cik);
      if (!res?.ok || !Array.isArray(res.data?.filings)) { skipped.push(t); continue; }
      alerts.push(...extractAlerts(res.data.filings, t, cik, { windowDays }));
    } catch { skipped.push(t); }
  }
  alerts.sort((a, b) => (a.filingDate === b.filingDate
    ? String(b.accessionNumber).localeCompare(String(a.accessionNumber))
    : b.filingDate < a.filingDate ? -1 : 1));
  return ok({ source: ticker ? "ticker" : "portfolio", tickers, alerts: alerts.slice(0, ALERT_CAP), skipped, windowDays });
}

// ---------- get_market_movers ----------

async function getMarketMovers(args, deps) {
  void args;
  if (typeof deps?.fetchMovers !== "function") return fail("No market movers source is configured.");
  let ranked;
  try {
    ranked = await deps.fetchMovers();
  } catch (err) {
    return fail(`Could not load market movers: ${err?.message ?? String(err)}`);
  }
  if (!ranked || typeof ranked !== "object" || !Array.isArray(ranked.gainers) || !Array.isArray(ranked.losers) || !Array.isArray(ranked.mostActive)) {
    return fail("No market mover data was returned. The price source may be unavailable.");
  }
  const clean = (list) => list
    .filter((e) => e && typeof e.ticker === "string")
    .map((e) => ({
      ticker: e.ticker.toUpperCase(),
      date: e.date ?? null,
      price: Number.isFinite(e.price) ? e.price : null,
      prevClose: Number.isFinite(e.prevClose) ? e.prevClose : null,
      changePct: round1(e.changePct),
      volume: Number.isFinite(e.volume) ? e.volume : null,
    }));
  return ok({ gainers: clean(ranked.gainers), losers: clean(ranked.losers), mostActive: clean(ranked.mostActive) });
}

// ---------- get_dcf_sensitivity ----------

// One sensitivity axis: caller-supplied percent values, or the base value
// shifted by fixed deltas (growth ±3/±1, discount ±2/±1).
function axisArg(value, basePct, deltas, label) {
  if (value === undefined || value === null) return { ok: true, values: deltas.map((d) => basePct + d) };
  if (!Array.isArray(value) || value.length === 0 || value.length > SENSITIVITY_AXIS_MAX || !value.every(Number.isFinite)) {
    return { ok: false, error: `${label} must be a non-empty array of at most ${SENSITIVITY_AXIS_MAX} finite numbers (percents).` };
  }
  return { ok: true, values: value };
}

async function getDcfSensitivity(args, deps) {
  void deps;
  const fields = ["fcfBase", "shares", "netDebt", "growth", "discountRate"];
  const bad = fields.filter((field) => !Number.isFinite(args?.[field]));
  if (!args || typeof args !== "object" || bad.length > 0) {
    return fail(`Cannot run a valuation with these inputs: ${bad.join(", ")} must be finite numbers.`);
  }
  const ticker = typeof args.ticker === "string" && args.ticker.trim() !== "" ? args.ticker.trim().toUpperCase() : null;
  // The tool speaks percents (growth: 8 means 8%); the lib takes decimals.
  // Terminal growth stays fixed at 3% across the whole grid.
  const baseInput = {
    fcfBase: args.fcfBase,
    shares: args.shares,
    netDebt: args.netDebt,
    growthYears1to5: args.growth / 100,
    growthYears6to10: args.growth / 100,
    terminalGrowth: TERMINAL_GROWTH,
    discountRate: args.discountRate / 100,
  };
  const base = runDCF(baseInput);
  if (!base.ok) return fail(translateDcfRefusal(base.reason));
  const discount = axisArg(args.discountRates, args.discountRate, [-2, -1, 0, 1, 2], "discountRates");
  if (!discount.ok) return fail(discount.error);
  const growth = axisArg(args.growthRates, args.growth, [-3, -1, 0, 1, 3], "growthRates");
  if (!growth.ok) return fail(growth.error);
  const price = Number.isFinite(args.price) && args.price > 0 ? args.price : null;
  const matrix = sensitivityMatrix(
    baseInput,
    discount.values.map((v) => v / 100),
    growth.values.map((v) => v / 100),
  );
  return ok({
    ticker,
    price,
    discountRates: discount.values.map((v) => round1(v)),
    growthRates: growth.values.map((v) => round1(v)),
    rows: matrix.map((row) => row.map((cell) => (cell
      ? { discountRate: round1(cell.discountRate * 100), growthRate: round1(cell.growthRate * 100), fairValue: cell.fairValue, marginOfSafetyPct: mosPct(cell.fairValue, price) }
      : null))),
    base: {
      discountRate: round1(args.discountRate),
      growth: round1(args.growth),
      fairValue: base.fairValue,
      marginOfSafetyPct: mosPct(base.fairValue, price),
    },
    terminalGrowth: TERMINAL_GROWTH,
  });
}

// ---------- compare_companies ----------
// One call, one fundamentals table for 2-4 tickers (the comparison the loop
// would otherwise burn ~6 steps on). The ticker map is loaded once; a
// company that fails degrades to a per-row error instead of sinking the
// whole call, and the call only fails when no row has fundamentals.

export const COMPARE_MIN_TICKERS = 2;
export const COMPARE_MAX_TICKERS = 4;

function normalizeTickerList(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    const ticker = normTicker(item);
    if (ticker && !seen.has(ticker)) {
      seen.add(ticker);
      out.push(ticker);
    }
  }
  return out;
}

function compareArgError(tickers) {
  return fail(`compare tools need between ${COMPARE_MIN_TICKERS} and ${COMPARE_MAX_TICKERS} distinct tickers, got ${tickers.length}.`);
}

// Load the SEC ticker map once for a compound call, typed failure included.
async function loadTickerMap(deps) {
  if (typeof deps?.fetchTickerMap !== "function") return { ok: false, error: "No ticker map source is configured." };
  let raw;
  try {
    raw = await deps.fetchTickerMap();
  } catch (err) {
    return { ok: false, error: `Could not load the SEC company list: ${err?.message ?? String(err)}` };
  }
  if (raw?.ok === false) return { ok: false, error: "Could not load the SEC company list. The data source may be unavailable; try again shortly." };
  const map = isObject(raw?.map ?? raw) ? raw.map ?? raw : null;
  if (!map) return { ok: false, error: "Could not load the SEC company list. The data source may be unavailable; try again shortly." };
  return { ok: true, map };
}

function tickerEntry(map, ticker) {
  return map[ticker] ?? Object.entries(map).find(([key]) => String(key).toUpperCase() === ticker)?.[1] ?? null;
}

// Latest close/date for a ticker, or a typed failure (callers degrade).
async function latestPrice(deps, ticker) {
  if (typeof deps?.fetchPrices !== "function") return { ok: false, error: "No price source is configured." };
  let res;
  try {
    res = await deps.fetchPrices(ticker);
  } catch (err) {
    return { ok: false, error: `Could not load prices for ${ticker}: ${err?.message ?? String(err)}` };
  }
  const candles = Array.isArray(res?.candles) ? res.candles : [];
  if (!res?.ok || candles.length === 0) return { ok: false, error: `No price history was returned for ${ticker}.` };
  const latest = [...candles].sort((a, b) => String(a.date ?? "").localeCompare(String(b.date ?? ""))).at(-1);
  return Number.isFinite(latest?.close)
    ? { ok: true, date: latest.date ?? null, close: latest.close }
    : { ok: false, error: `The latest price for ${ticker} is unavailable.` };
}

async function compareCompanies(args, deps) {
  const tickers = normalizeTickerList(args?.tickers);
  if (tickers.length < COMPARE_MIN_TICKERS || tickers.length > COMPARE_MAX_TICKERS) return compareArgError(tickers);
  const loaded = await loadTickerMap(deps);
  if (!loaded.ok) return fail(loaded.error);
  const rows = [];
  for (const ticker of tickers) {
    const entry = tickerEntry(loaded.map, ticker);
    const price = await latestPrice(deps, ticker);
    const priceFields = price.ok ? { latestDate: price.date, latestClose: price.close } : { latestDate: null, latestClose: null };
    if (!entry) {
      // Price-only row (e.g. an ETF): it trades, but there are no SEC filings
      // to compute fundamentals from.
      rows.push({
        ticker, name: ticker, cik: null, priceOnly: true, available: false,
        latestFy: null, metrics: null, missing: null, metricCount: 0, missingCount: 0, health: null,
        ...priceFields,
        error: price.ok
          ? "Price-only symbol: no SEC filings, so fundamentals are unavailable."
          : `No company named '${ticker}' was found in the SEC company list, and prices are unavailable too.`,
      });
      continue;
    }
    const cik = padCik(entry.cik ?? entry.CIK);
    let summary = { ok: false, reason: "no_source" };
    if (cik && typeof deps?.assembleFundamentals === "function") {
      try {
        summary = fundamentalsSummary(await deps.assembleFundamentals(cik));
      } catch { /* the row keeps its error below */ }
    }
    if (!summary.ok) {
      rows.push({
        ticker, name: entry.name ?? entry.title ?? null, cik: cik || null, priceOnly: false, available: false,
        latestFy: null, metrics: null, missing: null, metricCount: 0, missingCount: 0, health: null,
        ...priceFields,
        error: summary.reason === "no_usable"
          ? `No usable SEC fundamentals were returned for ${ticker}: every computed metric was unavailable.`
          : `No SEC fundamentals were returned for ${ticker}.`,
      });
      continue;
    }
    rows.push({
      ticker, name: entry.name ?? entry.title ?? null, cik, priceOnly: false, available: true,
      latestFy: summary.latestFy, metrics: summary.metrics, missing: summary.missing,
      metricCount: summary.metricCount, missingCount: summary.missingCount, health: summary.health,
      ...priceFields,
      error: null,
    });
  }
  if (!rows.some((row) => row.available)) return fail(`No usable fundamentals were returned for any of ${tickers.join(", ")}.`);
  return ok({ tickers, count: rows.length, availableCount: rows.filter((row) => row.available).length, rows });
}

// ---------- compare_dcfs ----------
// DCF values for 2-4 companies on shared growth/discount-rate assumptions.
// FCF base, shares and net debt come from each company's SEC fundamentals,
// the price from the price source — one call instead of resolve +
// fundamentals + prices + run_dcf per company. A company missing an input
// degrades to a per-row error; the call fails only when no DCF can run.

async function compareDcfs(args, deps) {
  const tickers = normalizeTickerList(args?.tickers);
  if (tickers.length < COMPARE_MIN_TICKERS || tickers.length > COMPARE_MAX_TICKERS) return compareArgError(tickers);
  if (!Number.isFinite(args?.growth) || !Number.isFinite(args?.discountRate)) {
    return fail("compare_dcfs needs finite 'growth' and 'discountRate' numbers (percents), shared by every company.");
  }
  const loaded = await loadTickerMap(deps);
  if (!loaded.ok) return fail(loaded.error);
  const companies = [];
  for (const ticker of tickers) {
    const entry = tickerEntry(loaded.map, ticker);
    const identity = {
      ticker,
      name: entry?.name ?? entry?.title ?? ticker,
      cik: entry ? padCik(entry.cik ?? entry.CIK) : null,
      priceOnly: !entry,
    };
    const failed = (error) => ({ ...identity, ok: false, fairValue: null, enterpriseValue: null, marginOfSafetyPct: null, price: null, inputsUsed: null, error });
    if (!entry) {
      companies.push(failed(`No SEC company named '${ticker}' was found; a DCF needs SEC filings (free cash flow, shares, net debt).`));
      continue;
    }
    const price = await latestPrice(deps, ticker);
    let assembled = null;
    if (typeof deps?.assembleFundamentals === "function") {
      try {
        assembled = await deps.assembleFundamentals(identity.cik);
      } catch { /* the row keeps its error below */ }
    }
    if (!assembled?.ok || !isObject(assembled.metrics)) {
      companies.push(failed(`No SEC fundamentals were returned for ${ticker}.`));
      continue;
    }
    const m = computeMetrics(assembled).metrics;
    const input = (key) => (m[key]?.available && Number.isFinite(m[key].value) ? m[key].value : null);
    const fcfBase = input("free_cash_flow");
    const shares = input("shares_latest");
    const netDebt = input("net_debt");
    const missing = [
      ["free_cash_flow", fcfBase],
      ["shares_latest", shares],
      ["net_debt", netDebt],
    ].filter(([, value]) => value === null).map(([key]) => key);
    if (missing.length > 0) {
      companies.push(failed(`Missing DCF inputs for ${ticker}: ${missing.join(", ")} are unavailable in the SEC fundamentals.`));
      continue;
    }
    const dcfInput = {
      fcfBase,
      shares,
      netDebt,
      growthYears1to5: args.growth / 100,
      growthYears6to10: args.growth / 100,
      terminalGrowth: TERMINAL_GROWTH,
      discountRate: args.discountRate / 100,
    };
    const result = dcfBaseResult(dcfInput, price.ok ? price.close : null);
    if (!result.ok) {
      companies.push(failed(translateDcfRefusal(result.reason)));
      continue;
    }
    companies.push({
      ...identity,
      ok: true,
      fairValue: result.fairValue,
      enterpriseValue: result.enterpriseValue,
      marginOfSafetyPct: result.marginOfSafetyPct,
      price: price.ok ? price.close : null,
      inputsUsed: {
        ticker,
        fcfBase,
        shares,
        netDebt,
        growth: args.growth,
        discountRate: args.discountRate,
        terminalGrowth: TERMINAL_GROWTH,
        price: price.ok ? price.close : null,
      },
      error: null,
    });
  }
  if (!companies.some((company) => company.ok)) return fail(`No DCF could be run for any of ${tickers.join(", ")}.`);
  return ok({
    tickers,
    count: companies.length,
    growth: args.growth,
    discountRate: args.discountRate,
    terminalGrowth: TERMINAL_GROWTH,
    companies,
  });
}

// ---------- get_current_analysis ----------

// The analysis the dashboard has already rendered for the loaded company:
// Fundamentals (metrics + health), Returns (1y/3y/5y), technicals, the
// Valuation tab's current DCF inputs and results, the computed peer table
// and the retained Report — read from the dashboard's state via the
// injected getter, never re-fetched. This is the only way to see edited
// DCF inputs or what the report concluded.
//
// "No analysis loaded" is a normal state, not a source outage, so it
// returns { available: false } instead of failing: the loop stops on the
// first tool failure, and a run must be able to fall back to resolve_ticker
// and the other tools when nothing is loaded.
async function getCurrentAnalysis(args, deps) {
  void args;
  if (typeof deps?.getCurrentAnalysis !== "function") {
    return ok({ available: false, reason: "No loaded analysis is available: the dashboard has not supplied the current analysis. Load a ticker first." });
  }
  let input;
  try {
    input = await deps.getCurrentAnalysis();
  } catch (err) {
    return fail(`Could not read the loaded analysis: ${err?.message ?? String(err)}`);
  }
  if (input === null || input === undefined) {
    return ok({ available: false, reason: "No company is loaded in the dashboard yet. Load a ticker first." });
  }
  const built = buildCurrentAnalysis(input);
  return built.ok ? ok(built.result) : ok({ available: false, reason: built.error });
}

// ---------- get_eight_k_events ----------
// The 8-K item headlines for one company (SEC submissions, primary source):
// each recent 8-K with its Item codes turned into SEC standard titles —
// e.g. "Item 2.02 — Results of Operations and Financial Condition".
// Distinct from get_recent_filings, which reports form/date metadata only.

async function getEightKEvents(args, deps) {
  const ticker = normTicker(args?.ticker);
  if (!ticker) return fail('A ticker symbol is required: pass a string such as "AAPL".');
  const windowDays = Number.isFinite(args?.windowDays)
    ? Math.min(365, Math.max(1, Math.trunc(args.windowDays)))
    : EIGHT_K_WINDOW_DAYS;
  const limit = Number.isFinite(args?.limit)
    ? Math.min(20, Math.max(1, Math.trunc(args.limit)))
    : EIGHT_K_LIMIT;
  const loaded = await loadTickerMap(deps);
  if (!loaded.ok) return fail(loaded.error);
  const entry = tickerEntry(loaded.map, ticker);
  if (!entry) return fail(`No company named '${ticker}' was found in the SEC company list. Check the ticker and try again.`);
  const cik = padCik(entry.cik ?? entry.CIK);
  if (!cik) {
    return ok({ ticker, name: entry.name ?? entry.title ?? ticker, cik: null, priceOnly: true, windowDays, count: 0, events: [], note: "Price-only symbol: no SEC filings, so there are no 8-K events." });
  }
  if (typeof deps?.fetchSubmissions !== "function") return fail("No SEC filings source is configured.");
  let res;
  try {
    res = await deps.fetchSubmissions(cik);
  } catch (err) {
    return fail(`Could not load SEC filings for ${ticker}: ${err?.message ?? String(err)}`);
  }
  if (!res?.ok || !Array.isArray(res.data?.filings)) {
    return fail(`No SEC filings were returned for ${ticker}. The company may not file with the SEC, or the data source may be unavailable.`);
  }
  const events = extractEightKEvents(res.data.filings, { windowDays, limit, cik });
  return ok({ ticker, name: res.data.name ?? entry.name ?? entry.title ?? ticker, cik, priceOnly: false, windowDays, count: events.length, events });
}

// ---------- get_news ----------
// Headlines for one company from the curated RSS allowlist only
// (per-ticker feeds, keyword-filtered general feeds, and the company's
// newsroom when one is allowlisted). Headlines are reported with their
// source and link; they are not verified facts. The fetch itself is
// injected (deps.fetchNews, bound by run-live.js).

async function getNews(args, deps) {
  const ticker = normTicker(args?.ticker);
  if (!ticker) return fail('A ticker symbol is required: pass a string such as "AAPL".');
  const limit = Number.isFinite(args?.limit) ? Math.min(30, Math.max(1, Math.trunc(args.limit))) : 15;
  const includeMacro = args?.includeMacro === true;
  if (typeof deps?.fetchNews !== "function") return fail("No news source is configured.");
  // Company name only sharpens the general-feed keyword filter; a failed
  // lookup still leaves the ticker matchers, so it is best-effort.
  let name = null;
  const loaded = await loadTickerMap(deps);
  if (loaded.ok) {
    const entry = tickerEntry(loaded.map, ticker);
    name = entry?.name ?? entry?.title ?? null;
  }
  let res;
  try {
    res = await deps.fetchNews(ticker, { companyName: name, limit });
  } catch (err) {
    return fail(`Could not load news for ${ticker}: ${err?.message ?? String(err)}`);
  }
  if (!res?.ok) {
    return fail(res?.reason === "all_feeds_failed"
      ? `Every curated news feed failed for ${ticker}. The sources may be unavailable; try again shortly.`
      : `Could not load news for ${ticker}.`);
  }
  const result = { ticker, name, count: res.company.length, items: res.company, sources: res.sources ?? [], unavailable: res.unavailable ?? [] };
  if (includeMacro) result.macro = res.macro ?? [];
  return ok(result);
}

// ---------- Registry ----------

export const TOOLS = [
  {
    name: "resolve_ticker",
    description: "Resolve a ticker symbol to its 10-digit SEC CIK, company name and SIC industry. Call this before get_fundamentals. A symbol that trades but has no SEC CIK (for example an ETF) returns a price-only result with cik null and priceOnly true.",
    parameters: [{ name: "ticker", type: "string", required: true, description: "Ticker symbol, e.g. AAPL" }],
    required: ["ticker"],
    readOnly: true,
    returns: "{ cik, name, sic, industry, priceOnly }",
    run: resolveTicker,
  },
  {
    name: "get_fundamentals",
    description: "Computed SEC fundamentals for a CIK: latest fiscal year, available metrics (percentages rounded to one decimal), unavailable metric names, and the health score.",
    parameters: [{ name: "cik", type: "string", required: true, description: "10-digit CIK from resolve_ticker" }],
    required: ["cik"],
    readOnly: true,
    returns: "{ latestFy, metrics, missing, metricCount, missingCount, health }",
    run: getFundamentals,
  },
  {
    name: "get_price_history",
    description: "Daily price history for a ticker over a window of days: latest close/date, yearly returns and the five largest daily moves.",
    parameters: [
      { name: "ticker", type: "string", required: true, description: "Ticker symbol, e.g. AAPL" },
      { name: "days", type: "integer", required: false, description: "Window in days, 30-1825 (default 365)" },
    ],
    required: ["ticker"],
    readOnly: true,
    returns: "{ ticker, days, latestDate, latestClose, count, yearlyReturns, topMoves }",
    run: getPriceHistory,
  },
  {
    name: "run_dcf",
    description: "Two-stage DCF valuation from supplied inputs, with bear/base/bull scenarios. Terminal growth is fixed at 3%; the discount rate must exceed it.",
    parameters: [
      { name: "ticker", type: "string", required: true, description: "Ticker symbol, e.g. AAPL" },
      { name: "fcfBase", type: "number", required: true, description: "Base-year free cash flow" },
      { name: "shares", type: "number", required: true, description: "Shares outstanding" },
      { name: "netDebt", type: "number", required: true, description: "Net debt (debt minus cash)" },
      { name: "growth", type: "number", required: true, description: "Annual growth rate (percent) applied in both growth stages" },
      { name: "discountRate", type: "number", required: true, description: "Discount rate (percent), must exceed 3%" },
      { name: "price", type: "number", required: false, description: "Current price, if known, to compute margin of safety" },
    ],
    required: ["ticker", "fcfBase", "shares", "netDebt", "growth", "discountRate"],
    readOnly: true,
    returns: "{ ticker, fairValue, enterpriseValue, marginOfSafetyPct, scenarios, inputsUsed }",
    run: runDcf,
  },
  {
    name: "compare_peers",
    description: "Compare a ticker with its curated peer set on revenue growth, margins and P/E, using tier-one fundamentals and prices.",
    parameters: [{ name: "ticker", type: "string", required: true, description: "Ticker symbol, e.g. AAPL" }],
    required: ["ticker"],
    readOnly: true,
    returns: "{ ticker, count, rows, targetPosition }",
    run: comparePeersTool,
  },
  {
    name: "get_portfolio",
    description: "The user's own holdings priced at the latest close: totals, per-holding gains, and tickers with no price. Use for questions about 'my portfolio' or 'my holdings'.",
    parameters: [],
    required: [],
    readOnly: true,
    returns: "{ count, pricedCount, marketValue, costValue, gain, gainPct, missing, rows, available }",
    run: getPortfolio,
  },
  {
    name: "get_watchlist",
    description: "The user's watchlist tickers with the latest close vs the previous close and a 7-day sparkline of closes. Use for questions about 'my watchlist'.",
    parameters: [],
    required: [],
    readOnly: true,
    returns: "{ count, quotes: [{ ticker, name, available, last, prev, change, changePct, date, sparkCloses }] }",
    run: getWatchlist,
  },
  {
    name: "get_technicals",
    description: "Technical snapshot: RSI (14), 50- and 200-day averages, 52-week range position, momentum label and reasons. Use for overbought/oversold or trend questions.",
    parameters: [
      { name: "ticker", type: "string", required: true, description: "Ticker symbol, e.g. AAPL" },
      { name: "days", type: "integer", required: false, description: "Window in days, 30-1825 (default 730, so the 200-day average is available)" },
    ],
    required: ["ticker"],
    readOnly: true,
    returns: "{ ticker, days, latestDate, latestClose, count, rsi, ma50, ma200, range52w, label, score, reasons }",
    run: getTechnicals,
  },
  {
    name: "get_seasonality",
    description: "Price seasonality from history only: mean monthly and quarterly returns with a note. This describes prices, not business cycles.",
    parameters: [
      { name: "ticker", type: "string", required: true, description: "Ticker symbol, e.g. AAPL" },
      { name: "days", type: "integer", required: false, description: "Window in days, 30-1825 (default 1825)" },
    ],
    required: ["ticker"],
    readOnly: true,
    returns: "{ ticker, days, latestDate, count, months, quarters, note }",
    run: getSeasonality,
  },
  {
    name: "get_recent_filings",
    description: "Recent SEC filings (8-K, 10-Q, 10-K) newest first. Pass a ticker for one company, or omit it to check the user's portfolio holdings.",
    parameters: [
      { name: "ticker", type: "string", required: false, description: "Ticker symbol, e.g. AAPL. Omit to check portfolio holdings." },
      { name: "windowDays", type: "integer", required: false, description: "Lookback in days, 1-365 (default 90)" },
    ],
    required: [],
    readOnly: true,
    returns: "{ source, tickers, alerts, skipped, windowDays }",
    run: getRecentFilings,
  },
  {
    name: "get_market_movers",
    description: "Today's top 5 gainers, losers and most-active tickers across the liquid movers universe (latest close vs previous close).",
    parameters: [],
    required: [],
    readOnly: true,
    returns: "{ gainers, losers, mostActive }",
    run: getMarketMovers,
  },
  {
    name: "get_dcf_sensitivity",
    description: "Fair-value grid over growth and discount-rate assumptions, from the same inputs as run_dcf. Terminal growth stays fixed at 3%; invalid cells (discount rate at or below it) are null.",
    parameters: [
      { name: "ticker", type: "string", required: true, description: "Ticker symbol, e.g. AAPL" },
      { name: "fcfBase", type: "number", required: true, description: "Base-year free cash flow" },
      { name: "shares", type: "number", required: true, description: "Shares outstanding" },
      { name: "netDebt", type: "number", required: true, description: "Net debt (debt minus cash)" },
      { name: "growth", type: "number", required: true, description: "Base annual growth rate (percent) applied in both growth stages" },
      { name: "discountRate", type: "number", required: true, description: "Base discount rate (percent), must exceed 3%" },
      { name: "price", type: "number", required: false, description: "Current price, if known, to compute margin of safety" },
      { name: "discountRates", type: "array", required: false, description: "Discount rates (percents) for the grid rows; default base ±2, ±1" },
      { name: "growthRates", type: "array", required: false, description: "Growth rates (percents) for the grid columns; default base ±3, ±1" },
    ],
    required: ["ticker", "fcfBase", "shares", "netDebt", "growth", "discountRate"],
    readOnly: true,
    returns: "{ ticker, price, discountRates, growthRates, rows, base, terminalGrowth }",
    run: getDcfSensitivity,
  },
  {
    name: "compare_companies",
    description: "Fundamentals side by side for 2-4 tickers in one call: latest fiscal year, computed metrics, health score and latest close for each. A company that cannot be loaded degrades to a per-row error instead of failing the whole comparison.",
    parameters: [
      { name: "tickers", type: "array", required: true, description: "2-4 distinct ticker symbols, e.g. [\"NVDA\", \"AMD\"]" },
    ],
    required: ["tickers"],
    readOnly: true,
    returns: "{ tickers, count, availableCount, rows: [{ ticker, name, cik, priceOnly, available, latestFy, metrics, missing, metricCount, missingCount, health, latestDate, latestClose, error }] }",
    run: compareCompanies,
  },
  {
    name: "compare_dcfs",
    description: "DCF fair values for 2-4 companies on shared growth and discount-rate assumptions, one call. FCF base, shares and net debt come from each company's SEC fundamentals; the price from the price source. A company missing an input degrades to a per-row error.",
    parameters: [
      { name: "tickers", type: "array", required: true, description: "2-4 distinct ticker symbols, e.g. [\"NVDA\", \"AMD\"]" },
      { name: "growth", type: "number", required: true, description: "Annual growth rate (percent) applied in both growth stages, shared by every company" },
      { name: "discountRate", type: "number", required: true, description: "Discount rate (percent), must exceed the fixed 3% terminal growth" },
    ],
    required: ["tickers", "growth", "discountRate"],
    readOnly: true,
    returns: "{ tickers, count, growth, discountRate, terminalGrowth, companies: [{ ticker, name, cik, priceOnly, ok, fairValue, enterpriseValue, marginOfSafetyPct, price, inputsUsed, error }] }",
    run: compareDcfs,
  },
  {
    name: "get_current_analysis",
    description: "The analysis already rendered in the dashboard for the loaded company: latest price, SEC fundamentals and health score, 1/3/5-year returns, technicals, the Valuation tab's current DCF inputs and results (including user edits), the computed peer table and the retained Report (verdict, confidence, sections). Use first for questions about 'this stock', the tabs, the current DCF, or what the report concluded; a section is null when the tab has no data yet.",
    parameters: [],
    required: [],
    readOnly: true,
    returns: "{ available: false, reason } | { company, price, fundamentals, returns, technicals, valuation, peers, report }",
    run: getCurrentAnalysis,
  },
  {
    name: "get_eight_k_events",
    description: "Recent SEC Form 8-K filings for one company with item headlines (SEC standard titles, e.g. Item 2.02 — Results of Operations and Financial Condition), newest first, with filing links. Primary-source company events from SEC submissions; use for 'what did they file' / earnings-event questions. get_recent_filings only reports form and date metadata.",
    parameters: [
      { name: "ticker", type: "string", required: true, description: "Ticker symbol, e.g. AAPL" },
      { name: "windowDays", type: "integer", required: false, description: "Lookback in days, 1-365 (default 90)" },
      { name: "limit", type: "integer", required: false, description: "Maximum events to return, 1-20 (default 10)" },
    ],
    required: ["ticker"],
    readOnly: true,
    returns: "{ ticker, name, cik, priceOnly, windowDays, count, events: [{ filingDate, accessionNumber, primaryDocument, url, items: [{ code, title, headline }] }] }",
    run: getEightKEvents,
  },
  {
    name: "get_news",
    description: "Recent news headlines for one company from a curated, allowlisted set of RSS feeds (per-ticker feeds, keyword-filtered general feeds, company newsroom when allowlisted). Each headline carries its source and link. Headlines are reported as headlines — do not present them as verified facts. Use for 'what is the news on' questions.",
    parameters: [
      { name: "ticker", type: "string", required: true, description: "Ticker symbol, e.g. AAPL" },
      { name: "limit", type: "integer", required: false, description: "Maximum headlines to return, 1-30 (default 15)" },
      { name: "includeMacro", type: "boolean", required: false, description: "Also return Federal Reserve / ECB policy releases as `macro` (default false)" },
    ],
    required: ["ticker"],
    readOnly: true,
    returns: "{ ticker, name, count, items: [{ title, link, publishedAt, source, feed, description }], sources, unavailable, macro? }",
    run: getNews,
  },
];

export function toolByName(name) {
  return TOOLS.find((tool) => tool.name === name) ?? null;
}

export async function runTool(name, args, deps = {}) {
  const tool = toolByName(name);
  if (!tool) return fail(`Unknown tool '${name}'. Available tools: ${TOOLS.map((t) => t.name).join(", ")}.`);
  try {
    const result = await tool.run(args ?? {}, deps ?? {});
    if (result && typeof result === "object" && "ok" in result) return result;
    return ok(result);
  } catch (err) {
    return fail(err?.message ?? String(err));
  }
}

export function toolListForPrompt() {
  return TOOLS.map((tool) => {
    const signature = tool.parameters.map((p) => `${p.name}: ${p.type}${p.required ? "" : "?"}`).join(", ");
    const lines = [`- ${tool.name}(${signature}) — ${tool.description}`];
    // Per-parameter descriptions go to the model too: a bare signature
    // ("days: integer?") does not say the window is 30-1825 or what the
    // default is, and the model cannot infer that from the tool description.
    for (const p of tool.parameters) {
      if (p.description) lines.push(`  - ${p.name}: ${p.type}${p.required ? "" : "?"} — ${p.description}`);
    }
    lines.push(`  Returns: ${tool.returns}`);
    return lines.join("\n");
  }).join("\n");
}

export function assertReadOnly() {
  return TOOLS.length > 0 && TOOLS.every((tool) => tool.readOnly === true);
}

