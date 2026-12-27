import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOLS, runTool, toolListForPrompt, assertReadOnly, TERMINAL_GROWTH } from "../src/agent/tools.js";

function series(entries) {
  return { available: true, series: entries.map(([fy, val]) => ({ fy, val })) };
}

// Fundamentals shape assembleFundamentals() returns: { ok, metrics, latestFy }.
function fakeFundamentals() {
  return {
    ok: true,
    latestFy: 2024,
    metrics: {
      revenue: series([[2021, 80], [2023, 95], [2024, 100]]),
      net_income: series([[2023, 9], [2024, 10]]),
      operating_income: series([[2023, 12], [2024, 15]]),
      eps_diluted: series([[2021, 1.5], [2023, 1.8], [2024, 2]]),
      operating_cash_flow: series([[2024, 20]]),
      capex: series([[2024, 5]]),
      cash: series([[2024, 8]]),
      debt: series([[2024, 12]]),
      equity: series([[2024, 50]]),
      shares: series([[2024, 5]]),
    },
  };
}

function makeCandles(start, end, closeFn) {
  const out = [];
  const d = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  let i = 0;
  while (d <= last) {
    const date = d.toISOString().slice(0, 10);
    out.push({ date, close: closeFn(i) });
    d.setUTCDate(d.getUTCDate() + 1);
    i += 1;
  }
  return out;
}

const TICKER_MAP = {
  NVDA: { cik: "1045815", name: "NVIDIA Corporation" },
  AMD: { cik: "0000002488", name: "Advanced Micro Devices, Inc." },
  INTC: { cik: "0000050862", name: "Intel Corporation" },
};

const baseDeps = () => ({
  fetchTickerMap: async () => ({ ok: true, map: TICKER_MAP }),
  fetchSubmissions: async () => ({ ok: true, data: { sic: "3674", sicDescription: "Semiconductors and Related Devices" } }),
  assembleFundamentals: async () => fakeFundamentals(),
  fetchPrices: async () => ({ ok: true, candles: makeCandles("2024-01-01", "2024-12-31", (i) => 100 + i) }),
});

test("runTool: unknown tool names the available tools", async () => {
  const res = await runTool("teleport", {}, {});
  assert.equal(res.ok, false);
  assert.match(res.error, /Unknown tool 'teleport'/);
  assert.match(res.error, /resolve_ticker/);
});

test("runTool: a throwing dep becomes a typed failure, never a throw", async () => {
  const res = await runTool("resolve_ticker", { ticker: "NVDA" }, { fetchTickerMap: async () => { throw new Error("boom"); } });
  assert.equal(res.ok, false);
  assert.match(res.error, /boom/);
});

test("resolve_ticker: pads the CIK and reads SIC from submissions", async () => {
  const res = await runTool("resolve_ticker", { ticker: "nvda" }, baseDeps());
  assert.equal(res.ok, true);
  assert.equal(res.result.cik, "0001045815");
  assert.equal(res.result.name, "NVIDIA Corporation");
  assert.equal(res.result.sic, "3674");
  assert.equal(res.result.industry, "Semiconductors and Related Devices");
});

test("resolve_ticker: unknown symbol reports no company found when prices fail too", async () => {
  // baseDeps() returns prices for every symbol, so the unknown-symbol path
  // needs a price source that also fails — only then is the symbol unusable.
  const deps = { ...baseDeps(), fetchPrices: async () => ({ ok: false, reason: "no_data" }) };
  const res = await runTool("resolve_ticker", { ticker: "ZZZZ" }, deps);
  assert.equal(res.ok, false);
  assert.match(res.error, /No company named 'ZZZZ'/);
});

test("resolve_ticker: SEC hit reports priceOnly false", async () => {
  const res = await runTool("resolve_ticker", { ticker: "NVDA" }, baseDeps());
  assert.equal(res.ok, true);
  assert.equal(res.result.priceOnly, false);
});

test("resolve_ticker: a traded symbol absent from the SEC list resolves price-only", async () => {
  const res = await runTool("resolve_ticker", { ticker: "spym" }, baseDeps());
  assert.equal(res.ok, true);
  assert.equal(res.result.ticker, "SPYM");
  assert.equal(res.result.cik, null);
  assert.equal(res.result.name, "SPYM");
  assert.equal(res.result.sic, null);
  assert.equal(res.result.industry, null);
  assert.equal(res.result.priceOnly, true);
});

test("resolve_ticker: price-only fallback needs a price source; a throwing probe stays an error", async () => {
  const noPrices = { ...baseDeps() };
  delete noPrices.fetchPrices;
  const miss = await runTool("resolve_ticker", { ticker: "SPYM" }, noPrices);
  assert.equal(miss.ok, false);
  assert.match(miss.error, /No company named 'SPYM'/);
  const throwing = await runTool("resolve_ticker", { ticker: "SPYM" }, { ...baseDeps(), fetchPrices: async () => { throw new Error("offline"); } });
  assert.equal(throwing.ok, false);
  assert.match(throwing.error, /No company named 'SPYM'/);
});

test("resolve_ticker: missing ticker is a clear error", async () => {
  const res = await runTool("resolve_ticker", {}, baseDeps());
  assert.equal(res.ok, false);
  assert.match(res.error, /ticker symbol is required/);
});

test("get_fundamentals: computes metrics, rounds percents, reports missing", async () => {
  const res = await runTool("get_fundamentals", { cik: "0001045815" }, baseDeps());
  assert.equal(res.ok, true);
  assert.equal(res.result.latestFy, 2024);
  assert.equal(res.result.metrics.revenue_growth_yoy, 5.3);
  assert.equal(res.result.metrics.net_margin, 10);
  assert.equal(res.result.metrics.eps_diluted, 2);
  assert.ok(res.result.metricCount >= 10);
  assert.equal(res.result.health.total, 6);
  assert.equal(typeof res.result.health.score, "number");
});

test("get_fundamentals: failed source and empty metrics are typed errors", async () => {
  const failed = await runTool("get_fundamentals", { cik: "0001045815" }, { assembleFundamentals: async () => ({ ok: false }) });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /No SEC fundamentals were returned/);
  const empty = await runTool("get_fundamentals", { cik: "0001045815" }, { assembleFundamentals: async () => ({ ok: true, metrics: {}, latestFy: null }) });
  assert.equal(empty.ok, false);
  assert.match(empty.error, /No usable fundamentals/);
});

test("get_price_history: latest close, yearly returns and top moves", async () => {
  const res = await runTool("get_price_history", { ticker: "AAPL", days: 365 }, baseDeps());
  assert.equal(res.ok, true);
  assert.equal(res.result.latestDate, "2024-12-31");
  assert.equal(res.result.latestClose, 465);
  assert.equal(res.result.count, 366);
  assert.equal(res.result.yearlyReturns.length, 1);
  assert.equal(res.result.yearlyReturns[0].year, 2024);
  assert.ok(res.result.topMoves.length <= 5);
});

test("get_price_history: the days window trims the result", async () => {
  const res = await runTool("get_price_history", { ticker: "AAPL", days: 30 }, baseDeps());
  assert.equal(res.ok, true);
  assert.equal(res.result.days, 30);
  assert.equal(res.result.count, 31);
});

test("get_price_history: no candles is a typed error", async () => {
  const res = await runTool("get_price_history", { ticker: "ZZZZ" }, { fetchPrices: async () => ({ ok: true, candles: [] }) });
  assert.equal(res.ok, false);
  assert.match(res.error, /No price history was returned for ZZZZ/);
});

test("run_dcf: returns base value plus three scenarios with inputs echoed", async () => {
  const res = await runTool("run_dcf", { ticker: "AAPL", fcfBase: 10000, shares: 1000, netDebt: 0, growth: 8, discountRate: 10, price: 100 }, {});
  assert.equal(res.ok, true);
  assert.ok(Number.isFinite(res.result.fairValue));
  assert.deepEqual(Object.keys(res.result.scenarios).sort(), ["base", "bear", "bull"]);
  assert.equal(res.result.inputsUsed.terminalGrowth, TERMINAL_GROWTH);
  assert.equal(TERMINAL_GROWTH, 0.03);
  assert.equal(res.result.inputsUsed.growth, 8);
});

test("run_dcf: discount rate at terminal growth is a translated refusal", async () => {
  const res = await runTool("run_dcf", { ticker: "AAPL", fcfBase: 10000, shares: 1000, netDebt: 0, growth: 8, discountRate: 3 }, {});
  assert.equal(res.ok, false);
  assert.equal(res.error, "Cannot run a valuation with these inputs: the discount rate does not exceed the terminal growth rate (3%). A discount rate must exceed the terminal growth rate, and shares must be positive.");
});

test("run_dcf: missing inputs are named, not coerced", async () => {
  const res = await runTool("run_dcf", { ticker: "AAPL", fcfBase: 10000 }, {});
  assert.equal(res.ok, false);
  assert.match(res.error, /shares, netDebt, growth, discountRate/);
});

test("compare_peers: rows, count and target position", async () => {
  const deps = baseDeps();
  deps.fetchPeerSets = async () => ({ ok: true, sets: { NVDA: ["AMD", "INTC"] } });
  deps.fetchPrices = async (ticker) => ({ ok: true, candles: [{ date: "2024-12-31", close: { NVDA: 200, AMD: 100, INTC: 50 }[ticker] }] });
  const res = await runTool("compare_peers", { ticker: "NVDA" }, deps);
  assert.equal(res.ok, true);
  assert.equal(res.result.count, 3);
  assert.equal(res.result.rows.length, 3);
  assert.equal(res.result.rows.find((r) => r.isTarget).ticker, "NVDA");
  assert.equal(res.result.rows.find((r) => r.ticker === "NVDA").pe, 100);
  assert.equal(res.result.targetPosition.revenueGrowth, "at median");
});

test("compare_peers: unconfigured ticker lists the available peer sets", async () => {
  const res = await runTool("compare_peers", { ticker: "AAPL" }, { fetchPeerSets: async () => ({ ok: true, sets: { NVDA: ["AMD"] } }) });
  assert.equal(res.ok, false);
  assert.equal(res.error, "No peer set is configured for 'AAPL'. Available peer sets are: NVDA.");
});

test("run_dcf: marginOfSafetyPct is a number when a price is supplied", async () => {
  const res = await runTool("run_dcf", { ticker: "AAPL", fcfBase: 10000, shares: 1000, netDebt: 0, growth: 8, discountRate: 10, price: 100 }, {});
  assert.equal(res.ok, true);
  assert.ok(Number.isFinite(res.result.marginOfSafetyPct));
  assert.equal(res.result.marginOfSafetyPct, res.result.scenarios.base.marginOfSafetyPct);
  assert.ok(Number.isFinite(res.result.scenarios.bull.marginOfSafetyPct));
  const noPrice = await runTool("run_dcf", { ticker: "AAPL", fcfBase: 10000, shares: 1000, netDebt: 0, growth: 8, discountRate: 10 }, {});
  assert.equal(noPrice.ok, true);
  assert.equal(noPrice.result.marginOfSafetyPct, null);
});

// ---------- get_portfolio ----------

const PORTFOLIO_HOLDINGS = [
  { ticker: "NVDA", shares: 10, costBasis: 100 },
  { ticker: "AMD", shares: 20, costBasis: 50 },
  { ticker: "ZZZZ", shares: 5, costBasis: 10 },
];

test("get_portfolio: prices holdings, totals gains, unpriced holdings are missing", async () => {
  const deps = {
    loadHoldings: async () => PORTFOLIO_HOLDINGS,
    fetchPrices: async (ticker) => (ticker === "ZZZZ"
      ? { ok: false }
      : { ok: true, candles: [{ date: "2024-12-31", close: { NVDA: 120, AMD: 40 }[ticker] }] }),
  };
  const res = await runTool("get_portfolio", {}, deps);
  assert.equal(res.ok, true);
  assert.equal(res.result.count, 3);
  assert.equal(res.result.pricedCount, 2);
  assert.equal(res.result.marketValue, 2000);
  assert.equal(res.result.costValue, 2000);
  assert.equal(res.result.gain, 0);
  assert.equal(res.result.gainPct, 0);
  assert.deepEqual(res.result.missing, ["ZZZZ"]);
  assert.equal(res.result.rows.find((r) => r.ticker === "NVDA").gainPct, 20);
  assert.equal(res.result.rows.find((r) => r.ticker === "ZZZZ").available, false);
});

test("get_portfolio: empty holdings and unconfigured source", async () => {
  const empty = await runTool("get_portfolio", {}, { loadHoldings: async () => [] });
  assert.equal(empty.ok, true);
  assert.equal(empty.result.count, 0);
  assert.equal(empty.result.gainPct, null);
  const unconfigured = await runTool("get_portfolio", {}, {});
  assert.equal(unconfigured.ok, false);
  assert.match(unconfigured.error, /No portfolio source is configured/);
});
// ---------- get_watchlist ----------

test("get_watchlist: quotes use latest vs previous close, changePct rounded", async () => {
  const deps = {
    loadWatchlist: async () => ["nvda", "AMD", "nvda"],
    fetchTickerMap: async () => ({ ok: true, map: TICKER_MAP }),
    fetchPrices: async () => ({ ok: true, candles: [
      { date: "2024-12-30", close: 100 },
      { date: "2024-12-31", close: 102.34 },
    ] }),
  };
  const res = await runTool("get_watchlist", {}, deps);
  assert.equal(res.ok, true);
  assert.equal(res.result.count, 2);
  assert.equal(res.result.quotes[0].ticker, "NVDA");
  assert.equal(res.result.quotes[0].name, "NVIDIA Corporation");
  assert.equal(res.result.quotes[0].last, 102.34);
  assert.equal(res.result.quotes[0].changePct, 2.3);
  assert.deepEqual(res.result.quotes[0].sparkCloses, [100, 102.34]);
});

test("get_watchlist: empty list and unconfigured source", async () => {
  const empty = await runTool("get_watchlist", {}, { watchlist: [] });
  assert.equal(empty.ok, true);
  assert.deepEqual(empty.result, { count: 0, quotes: [] });
  const unconfigured = await runTool("get_watchlist", {}, {});
  assert.equal(unconfigured.ok, false);
  assert.match(unconfigured.error, /No watchlist source is configured/);
});

// ---------- get_technicals ----------

test("get_technicals: RSI, moving averages and range position from candles", async () => {
  const deps = { fetchPrices: async () => ({ ok: true, candles: makeCandles("2023-01-01", "2024-12-31", (i) => 100 + i) }) };
  const res = await runTool("get_technicals", { ticker: "NVDA" }, deps);
  assert.equal(res.ok, true);
  assert.equal(res.result.ticker, "NVDA");
  assert.equal(res.result.days, 730);
  assert.equal(res.result.rsi.available, true);
  assert.equal(res.result.rsi.value, 100);
  assert.equal(res.result.ma50.available, true);
  assert.equal(res.result.ma200.available, true);
  assert.equal(res.result.ma50.above, true);
  assert.equal(res.result.range52w.available, true);
  assert.equal(res.result.range52w.positionPct, 100);
  assert.equal(typeof res.result.label, "string");
  assert.ok(res.result.reasons.length > 0);
});

test("get_technicals: short history reports unavailable indicators instead of failing", async () => {
  const deps = { fetchPrices: async () => ({ ok: true, candles: makeCandles("2024-12-20", "2024-12-31", (i) => 100 + i) }) };
  const res = await runTool("get_technicals", { ticker: "NVDA", days: 30 }, deps);
  assert.equal(res.ok, true);
  assert.equal(res.result.rsi.available, false);
  assert.equal(res.result.rsi.value, null);
  assert.equal(res.result.ma200.available, false);
  assert.equal(res.result.ma200.value, null);
});

// ---------- get_seasonality ----------

test("get_seasonality: monthly and quarterly averages with a seasonality note", async () => {
  const deps = { fetchPrices: async () => ({ ok: true, candles: makeCandles("2022-01-01", "2024-12-31", (i) => 100 + i) }) };
  const res = await runTool("get_seasonality", { ticker: "NVDA" }, deps);
  assert.equal(res.ok, true);
  assert.equal(res.result.months.length, 12);
  assert.equal(res.result.months[0].name, "Jan");
  assert.equal(res.result.months[0].years, 3);
  assert.ok(Number.isFinite(res.result.months[0].meanPct));
  assert.equal(res.result.quarters.length, 4);
  assert.equal(res.result.quarters[0].rank, 1);
  assert.match(res.result.note, /strongest month/);
});

// ---------- get_recent_filings ----------

function filing(form, filingDate, accessionNumber) {
  return { form, filingDate, accessionNumber, primaryDocument: "x.htm" };
}

function filingDeps() {
  const today = new Date().toISOString().slice(0, 10);
  const old = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return {
    fetchTickerMap: async () => ({ ok: true, map: TICKER_MAP }),
    fetchSubmissions: async () => ({ ok: true, data: { filings: [
      filing("8-K", today, "0001045815-26-000001"),
      filing("4", today, "0001045815-26-000002"),
      filing("10-Q", old, "0001045815-26-000003"),
    ] } }),
    loadHoldings: async () => [{ ticker: "NVDA", shares: 1, costBasis: 1 }],
  };
}

test("get_recent_filings: one ticker filters to 8-K/10-Q/10-K inside the window", async () => {
  const res = await runTool("get_recent_filings", { ticker: "NVDA" }, filingDeps());
  assert.equal(res.ok, true);
  assert.equal(res.result.source, "ticker");
  assert.equal(res.result.windowDays, 90);
  assert.equal(res.result.alerts.length, 1);
  assert.equal(res.result.alerts[0].form, "8-K");
  assert.equal(res.result.alerts[0].ticker, "NVDA");
  assert.match(res.result.alerts[0].url, /sec\.gov\/Archives\/edgar\/data\/1045815\//);
});

test("get_recent_filings: no ticker checks portfolio holdings; unknown tickers are skipped", async () => {
  const portfolio = await runTool("get_recent_filings", {}, filingDeps());
  assert.equal(portfolio.ok, true);
  assert.equal(portfolio.result.source, "portfolio");
  assert.deepEqual(portfolio.result.tickers, ["NVDA"]);
  const unknown = await runTool("get_recent_filings", { ticker: "SPY" }, filingDeps());
  assert.equal(unknown.ok, true);
  assert.deepEqual(unknown.result.alerts, []);
  assert.deepEqual(unknown.result.skipped, ["SPY"]);
});

// ---------- get_eight_k_events ----------

function eightKDeps() {
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const old = new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10);
  return {
    fetchTickerMap: async () => ({ ok: true, map: TICKER_MAP }),
    fetchSubmissions: async () => ({ ok: true, data: { name: "NVIDIA Corporation", filings: [
      { form: "8-K", filingDate: today, accessionNumber: "0001045815-26-000001", primaryDocument: "nvda-1.htm", items: "2.02,9.01" },
      { form: "8-K", filingDate: yesterday, accessionNumber: "0001045815-26-000002", primaryDocument: "nvda-2.htm", items: ["5.02"] },
      { form: "8-K", filingDate: old, accessionNumber: "0001045815-26-000003", primaryDocument: "nvda-3.htm", items: "8.01" },
      { form: "10-Q", filingDate: today, accessionNumber: "0001045815-26-000004", primaryDocument: "q.htm", items: "" },
    ] } }),
  };
}

test("get_eight_k_events: item headlines newest first, window and form applied", async () => {
  const res = await runTool("get_eight_k_events", { ticker: "NVDA" }, eightKDeps());
  assert.equal(res.ok, true);
  assert.equal(res.result.ticker, "NVDA");
  assert.equal(res.result.cik, "0001045815");
  assert.equal(res.result.count, 2);
  assert.equal(res.result.events[0].items[0].headline, "Item 2.02 — Results of Operations and Financial Condition");
  assert.equal(res.result.events[0].items[1].code, "9.01");
  assert.equal(res.result.events[1].items[0].headline, "Item 5.02 — Departure of Directors or Certain Officers; Election of Directors; Appointment of Certain Officers");
  assert.match(res.result.events[0].url, /sec\.gov\/Archives\/edgar\/data\/1045815\/000104581526000001\/nvda-1\.htm/);
});

test("get_eight_k_events: unknown ticker fails, missing submissions source fails", async () => {
  const unknown = await runTool("get_eight_k_events", { ticker: "SPY" }, eightKDeps());
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /No company named 'SPY'/);
  const noSource = await runTool("get_eight_k_events", { ticker: "NVDA" }, { fetchTickerMap: eightKDeps().fetchTickerMap });
  assert.equal(noSource.ok, false);
  assert.match(noSource.error, /No SEC filings source is configured/);
});

// ---------- get_news ----------

function newsDeps() {
  return {
    fetchTickerMap: async () => ({ ok: true, map: TICKER_MAP }),
    fetchNews: async (ticker, opts) => ({
      ok: true, ticker, companyName: opts?.companyName, company: [
        { title: "NVDA beats estimates", link: "https://example.com/1", publishedAt: "2026-12-27T00:00:00.000Z", source: "CNBC", feed: "cnbc", description: null },
      ], macro: [
        { title: "Fed decision", link: "https://example.com/fed", publishedAt: null, source: "Federal Reserve", feed: "federal-reserve", description: null },
      ], sources: ["CNBC"], unavailable: [],
    }),
  };
}

test("get_news: passes through company headlines; macro omitted unless requested", async () => {
  const plain = await runTool("get_news", { ticker: "NVDA" }, newsDeps());
  assert.equal(plain.ok, true);
  assert.equal(plain.result.name, "NVIDIA Corporation");
  assert.equal(plain.result.count, 1);
  assert.equal(plain.result.items[0].source, "CNBC");
  assert.equal("macro" in plain.result, false);
  const withMacro = await runTool("get_news", { ticker: "NVDA", includeMacro: true }, newsDeps());
  assert.equal(withMacro.result.macro.length, 1);
});

test("get_news: unconfigured source and total feed failure are typed errors", async () => {
  const missing = await runTool("get_news", { ticker: "NVDA" }, {});
  assert.equal(missing.ok, false);
  assert.match(missing.error, /No news source is configured/);
  const failed = await runTool("get_news", { ticker: "NVDA" }, { fetchTickerMap: newsDeps().fetchTickerMap, fetchNews: async () => ({ ok: false, reason: "all_feeds_failed", company: [], macro: [], sources: [], unavailable: [] }) });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /Every curated news feed failed/);
});

// ---------- get_market_movers ----------

test("get_market_movers: passes through ranked lists with changePct rounded", async () => {
  const deps = {
    fetchMovers: async () => ({
      gainers: [{ ticker: "nvda", date: "2024-12-31", price: 102.34, prevClose: 100, changePct: 2.34, volume: 1000 }],
      losers: [{ ticker: "AMD", date: "2024-12-31", price: 98, prevClose: 100, changePct: -1.99, volume: 500 }],
      mostActive: [{ ticker: "AMD", date: "2024-12-31", price: 98, prevClose: 100, changePct: -1.99, volume: 9000 }],
    }),
  };
  const res = await runTool("get_market_movers", {}, deps);
  assert.equal(res.ok, true);
  assert.equal(res.result.gainers[0].ticker, "NVDA");
  assert.equal(res.result.gainers[0].changePct, 2.3);
  assert.equal(res.result.losers[0].changePct, -2);
  assert.equal(res.result.mostActive[0].volume, 9000);
});

test("get_market_movers: unconfigured source is a typed error", async () => {
  const res = await runTool("get_market_movers", {}, {});
  assert.equal(res.ok, false);
  assert.match(res.error, /No market movers source is configured/);
});

// ---------- get_dcf_sensitivity ----------

test("get_dcf_sensitivity: default 5x5 grid around the base assumptions", async () => {
  const res = await runTool("get_dcf_sensitivity", { ticker: "AAPL", fcfBase: 10000, shares: 1000, netDebt: 0, growth: 8, discountRate: 10, price: 100 }, {});
  assert.equal(res.ok, true);
  assert.deepEqual(res.result.discountRates, [8, 9, 10, 11, 12]);
  assert.deepEqual(res.result.growthRates, [5, 7, 8, 9, 11]);
  assert.equal(res.result.rows.length, 5);
  assert.ok(res.result.rows.every((row) => row.length === 5));
  assert.equal(res.result.rows[2][2].fairValue, res.result.base.fairValue);
  assert.equal(res.result.rows[2][2].discountRate, 10);
  assert.equal(res.result.rows[2][2].growthRate, 8);
  assert.ok(Number.isFinite(res.result.base.marginOfSafetyPct));
  assert.ok(res.result.rows[0][0].fairValue > res.result.rows[4][4].fairValue);
  assert.equal(res.result.terminalGrowth, TERMINAL_GROWTH);
});

test("get_dcf_sensitivity: custom axes and null cells at or below terminal growth", async () => {
  const res = await runTool("get_dcf_sensitivity", { ticker: "AAPL", fcfBase: 10000, shares: 1000, netDebt: 0, growth: 8, discountRate: 10, discountRates: [3, 10], growthRates: [6, 10] }, {});
  assert.equal(res.ok, true);
  assert.deepEqual(res.result.discountRates, [3, 10]);
  assert.deepEqual(res.result.growthRates, [6, 10]);
  assert.equal(res.result.rows[0][0], null);
  assert.ok(Number.isFinite(res.result.rows[1][1].fairValue));
  assert.equal(res.result.base.marginOfSafetyPct, null);
});

test("get_dcf_sensitivity: base refusal and malformed axes are typed errors", async () => {
  const refusal = await runTool("get_dcf_sensitivity", { ticker: "AAPL", fcfBase: 10000, shares: 1000, netDebt: 0, growth: 8, discountRate: 3 }, {});
  assert.equal(refusal.ok, false);
  assert.match(refusal.error, /discount rate does not exceed the terminal growth rate/);
  const badAxis = await runTool("get_dcf_sensitivity", { ticker: "AAPL", fcfBase: 10000, shares: 1000, netDebt: 0, growth: 8, discountRate: 10, discountRates: [] }, {});
  assert.equal(badAxis.ok, false);
  assert.match(badAxis.error, /discountRates must be a non-empty array/);
  const missing = await runTool("get_dcf_sensitivity", { ticker: "AAPL", fcfBase: 10000 }, {});
  assert.equal(missing.ok, false);
  assert.match(missing.error, /shares, netDebt, growth, discountRate/);
});

test("registry: seventeen read-only tools, prompt list names each", () => {
  assert.equal(TOOLS.length, 17);
  assert.deepEqual(TOOLS.map((t) => t.name), ["resolve_ticker", "get_fundamentals", "get_price_history", "run_dcf", "compare_peers", "get_portfolio", "get_watchlist", "get_technicals", "get_seasonality", "get_recent_filings", "get_market_movers", "get_dcf_sensitivity", "compare_companies", "compare_dcfs", "get_current_analysis", "get_eight_k_events", "get_news"]);
  assert.equal(assertReadOnly(), true);
  const prompt = toolListForPrompt();
  for (const name of TOOLS.map((t) => t.name)) assert.match(prompt, new RegExp(name));
});

test("toolListForPrompt: every parameter carries its description to the model", () => {
  const prompt = toolListForPrompt();
  for (const tool of TOOLS) {
    for (const p of tool.parameters) {
      assert.ok(p.description, `${tool.name}.${p.name} has no description`);
      assert.ok(prompt.includes(p.description), `${tool.name}.${p.name} description missing from prompt`);
    }
  }
  assert.match(prompt, /Window in days, 30-1825 \(default 365\)/);
  assert.match(prompt, /10-digit CIK from resolve_ticker/);
});

test("get_current_analysis: without a dashboard dep it reports available:false, not a failure", async () => {
  // A hard failure would stop the run; the loop must fall back to the
  // other tools when nothing is loaded.
  const res = await runTool("get_current_analysis", {}, baseDeps());
  assert.equal(res.ok, true);
  assert.equal(res.result.available, false);
  assert.match(res.result.reason, /No loaded analysis is available/);
});

test("get_current_analysis: a null input reports available:false", async () => {
  const res = await runTool("get_current_analysis", {}, { ...baseDeps(), getCurrentAnalysis: async () => null });
  assert.equal(res.ok, true);
  assert.equal(res.result.available, false);
  assert.match(res.result.reason, /No company is loaded/);
});

test("get_current_analysis: returns the dashboard state, DCF edits included", async () => {
  const input = {
    ticker: "NVDA", name: "NVIDIA Corporation", priceOnly: false, priceSource: "stooq",
    candles: makeCandles("2024-01-01", "2024-12-31", (i) => 100 + i),
    fundamentals: fakeFundamentals(),
    dcfInputs: { fcfBase: 15e9, shares: 5e9, netDebt: 4e9, growthYears1to5: 0.08, growthYears6to10: 0.04, terminalGrowth: 0.03, discountRate: 0.12 },
    dcfSource: "tab",
    peers: null,
    report: { verdict: "buy", confidence: 0.7, sections: { executive_summary: "Text." }, citations: [], storedAt: 1, source: "cached" },
  };
  const res = await runTool("get_current_analysis", {}, { ...baseDeps(), getCurrentAnalysis: async () => input });
  assert.equal(res.ok, true);
  assert.equal(res.result.company.ticker, "NVDA");
  assert.equal(res.result.valuation.source, "tab");
  assert.equal(res.result.valuation.inputs.discountRatePct, 12);
  assert.ok(Number.isFinite(res.result.valuation.base.fairValue));
  assert.equal(res.result.report.verdict, "buy");
  assert.equal(res.result.peers, null);
});

test("compare_companies: fundamentals side by side, normalized and deduped", async () => {
  const res = await runTool("compare_companies", { tickers: ["nvda", "NVDA", " amd "] }, baseDeps());
  assert.equal(res.ok, true);
  assert.deepEqual(res.result.tickers, ["NVDA", "AMD"]);
  assert.equal(res.result.count, 2);
  assert.equal(res.result.availableCount, 2);
  const [nvda, amd] = res.result.rows;
  assert.equal(nvda.cik, "0001045815");
  assert.equal(nvda.available, true);
  assert.equal(nvda.priceOnly, false);
  assert.equal(nvda.latestClose, 465);
  assert.equal(nvda.latestDate, "2024-12-31");
  assert.equal(nvda.metrics.revenue_growth_yoy, 5.3);
  assert.equal(nvda.health.total, 6);
  assert.equal(amd.name, "Advanced Micro Devices, Inc.");
  assert.equal(amd.error, null);
});

test("compare_companies: one bad company degrades to a per-row error", async () => {
  const deps = {
    ...baseDeps(),
    assembleFundamentals: async (cik) => (cik === "0000002488" ? { ok: false } : fakeFundamentals()),
  };
  const res = await runTool("compare_companies", { tickers: ["NVDA", "AMD"] }, deps);
  assert.equal(res.ok, true);
  assert.equal(res.result.availableCount, 1);
  assert.equal(res.result.rows[1].available, false);
  assert.match(res.result.rows[1].error, /No SEC fundamentals were returned for AMD/);
  assert.equal(res.result.rows[1].latestClose, 465);
});

test("compare_companies: a traded symbol without SEC filings is a price-only row", async () => {
  const res = await runTool("compare_companies", { tickers: ["NVDA", "SPYM"] }, baseDeps());
  assert.equal(res.ok, true);
  const spy = res.result.rows[1];
  assert.equal(spy.priceOnly, true);
  assert.equal(spy.available, false);
  assert.equal(spy.cik, null);
  assert.equal(spy.latestClose, 465);
  assert.match(spy.error, /Price-only symbol/);
});

test("compare_companies: fails only when no row has fundamentals", async () => {
  const deps = { ...baseDeps(), assembleFundamentals: async () => ({ ok: false }), fetchPrices: async () => ({ ok: false }) };
  const res = await runTool("compare_companies", { tickers: ["NVDA", "AMD"] }, deps);
  assert.equal(res.ok, false);
  assert.match(res.error, /No usable fundamentals were returned for any of NVDA, AMD/);
});

test("compare_companies: needs 2-4 distinct tickers and a ticker map source", async () => {
  for (const tickers of [["NVDA"], ["NVDA", "AMD", "INTC", "MSFT", "AAPL"], "NVDA", []]) {
    const res = await runTool("compare_companies", { tickers }, baseDeps());
    assert.equal(res.ok, false);
    assert.match(res.error, /between 2 and 4 distinct tickers/);
  }
  const noMap = await runTool("compare_companies", { tickers: ["NVDA", "AMD"] }, {});
  assert.equal(noMap.ok, false);
  assert.match(noMap.error, /No ticker map source is configured/);
});

test("compare_dcfs: shared assumptions, inputs pulled from fundamentals and prices", async () => {
  const res = await runTool("compare_dcfs", { tickers: ["NVDA", "AMD"], growth: 8, discountRate: 10 }, baseDeps());
  assert.equal(res.ok, true);
  assert.equal(res.result.count, 2);
  assert.equal(res.result.growth, 8);
  assert.equal(res.result.discountRate, 10);
  assert.equal(res.result.terminalGrowth, TERMINAL_GROWTH);
  for (const company of res.result.companies) {
    assert.equal(company.ok, true);
    assert.ok(Number.isFinite(company.fairValue));
    assert.ok(Number.isFinite(company.marginOfSafetyPct));
    assert.equal(company.price, 465);
    assert.equal(company.inputsUsed.fcfBase, 15);
    assert.equal(company.inputsUsed.shares, 5);
    assert.equal(company.inputsUsed.netDebt, 4);
    assert.equal(company.inputsUsed.growth, 8);
    assert.equal(company.inputsUsed.discountRate, 10);
  }
});

test("compare_dcfs: a company missing DCF inputs degrades to a per-row error", async () => {
  const deps = {
    ...baseDeps(),
    assembleFundamentals: async (cik) => (cik === "0000002488" ? { ok: true, metrics: {}, latestFy: 2024 } : fakeFundamentals()),
  };
  const res = await runTool("compare_dcfs", { tickers: ["NVDA", "AMD"], growth: 8, discountRate: 10 }, deps);
  assert.equal(res.ok, true);
  assert.equal(res.result.companies[0].ok, true);
  assert.equal(res.result.companies[1].ok, false);
  assert.match(res.result.companies[1].error, /Missing DCF inputs for AMD: free_cash_flow, shares_latest, net_debt/);
});

test("compare_dcfs: price-only symbols and refusals degrade or fail cleanly", async () => {
  const mixed = await runTool("compare_dcfs", { tickers: ["NVDA", "SPYM"], growth: 8, discountRate: 10 }, baseDeps());
  assert.equal(mixed.ok, true);
  assert.match(mixed.result.companies[1].error, /needs SEC filings/);
  const refused = await runTool("compare_dcfs", { tickers: ["NVDA", "AMD"], growth: 8, discountRate: 3 }, baseDeps());
  assert.equal(refused.ok, false);
  assert.match(refused.error, /No DCF could be run for any of NVDA, AMD/);
  const noArgs = await runTool("compare_dcfs", { tickers: ["NVDA", "AMD"] }, baseDeps());
  assert.equal(noArgs.ok, false);
  assert.match(noArgs.error, /needs finite 'growth' and 'discountRate'/);
});



