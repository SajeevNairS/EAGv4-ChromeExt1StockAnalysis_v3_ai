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

test("registry: five read-only tools, prompt list names each", () => {
  assert.equal(TOOLS.length, 5);
  assert.deepEqual(TOOLS.map((t) => t.name), ["resolve_ticker", "get_fundamentals", "get_price_history", "run_dcf", "compare_peers"]);
  assert.equal(assertReadOnly(), true);
  const prompt = toolListForPrompt();
  for (const name of TOOLS.map((t) => t.name)) assert.match(prompt, new RegExp(name));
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

test("resolve_ticker: unknown symbol reports no company found", async () => {
  const res = await runTool("resolve_ticker", { ticker: "ZZZZ" }, baseDeps());
  assert.equal(res.ok, false);
  assert.match(res.error, /No company named 'ZZZZ'/);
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

