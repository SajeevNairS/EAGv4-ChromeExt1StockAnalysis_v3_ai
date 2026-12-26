import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCurrentAnalysis, fundamentalsSummary } from "../src/agent/analysis-snapshot.js";

function series(entries) {
  return { available: true, series: entries.map(([fy, val]) => ({ fy, val })) };
}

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

function makeCandles(days = 600) {
  const out = [];
  const d = new Date("2023-01-01T00:00:00Z");
  for (let i = 0; i < days; i += 1) {
    out.push({ date: d.toISOString().slice(0, 10), close: 100 + i * 0.1 });
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

const DCF_INPUTS = {
  fcfBase: 15e9, shares: 5e9, netDebt: 4e9,
  growthYears1to5: 0.08, growthYears6to10: 0.04, terminalGrowth: 0.03, discountRate: 0.10,
};

const fullInput = () => ({
  ticker: "nvda",
  name: "NVIDIA Corporation",
  priceOnly: false,
  priceSource: "stooq",
  candles: makeCandles(),
  fundamentals: fakeFundamentals(),
  dcfInputs: DCF_INPUTS,
  dcfSource: "tab",
  peers: {
    rows: [
      { ticker: "NVDA", name: "NVIDIA Corporation", revenueGrowth: 5.2631578947, netMargin: 10, operatingMargin: 15, pe: 80.05, isTarget: true },
      { ticker: "AMD", name: "Advanced Micro Devices", revenueGrowth: 2.34, netMargin: 3.4, operatingMargin: 6.7, pe: 41.26, isTarget: false },
    ],
    medians: { revenueGrowth: 3.8, netMargin: 6.7, operatingMargin: 10.85, pe: 60.66 },
  },
  report: {
    verdict: "buy",
    confidence: 0.72,
    sections: { executive_summary: "Summary text.", risks: "Risk text." },
    citations: [{ metric: "metrics.revenue_growth_yoy", value: 5.3 }],
    storedAt: 1700000000000,
    source: "cached",
  },
});

test("buildCurrentAnalysis: full input assembles every section", () => {
  const built = buildCurrentAnalysis(fullInput());
  assert.equal(built.ok, true);
  const r = built.result;
  assert.deepEqual(r.company, { ticker: "NVDA", name: "NVIDIA Corporation", priceOnly: false, priceSource: "stooq" });
  assert.equal(r.price.close, 159.9);
  assert.equal(r.price.bars, 600);
  assert.equal(r.fundamentals.latestFy, 2024);
  assert.ok(r.fundamentals.health && Number.isFinite(r.fundamentals.health.score));
  assert.equal(r.returns.oneYearPct, 18.7);
  assert.equal(r.returns.yearlyReturns.length, 2);
  assert.equal(r.returns.topMoves.length, 5);
  assert.equal(r.technicals.latestClose, 159.9);
  assert.equal(r.technicals.rsi.available, true);
  assert.equal(typeof r.technicals.label, "string");
  assert.equal(r.valuation.available, true);
  assert.equal(r.valuation.source, "tab");
  assert.equal(r.valuation.inputs.discountRatePct, 10);
  assert.equal(r.valuation.inputs.growthYears1to5Pct, 8);
  assert.ok(Number.isFinite(r.valuation.base.fairValue));
  assert.equal(Number.isFinite(r.valuation.base.marginOfSafetyPct), true);
  assert.ok(Number.isFinite(r.valuation.scenarios.bear.fairValue));
  assert.ok(Number.isFinite(r.valuation.scenarios.bull.fairValue));
  assert.equal(r.valuation.schedule.length, 10);
  assert.deepEqual(r.valuation.sensitivity.discountRates, [6, 8, 10, 12, 14]);
  assert.deepEqual(r.valuation.sensitivity.growthRates, [4, 6, 8, 10, 12]);
  assert.equal(r.valuation.sensitivity.rows.length, 5);
  assert.equal(r.valuation.sensitivity.rows[0].length, 5);
  assert.deepEqual(r.peers.rows[0], { ticker: "NVDA", name: "NVIDIA Corporation", revenueGrowth: 5.3, netMargin: 10, operatingMargin: 15, pe: 80.1, isTarget: true });
  assert.equal(r.peers.medians.pe, 60.7);
  assert.equal(r.report.verdict, "buy");
  assert.equal(r.report.confidence, 0.72);
  assert.equal(r.report.citationCount, 1);
  assert.deepEqual(r.report.sections, { executive_summary: "Summary text.", risks: "Risk text." });
});

test("buildCurrentAnalysis: missing or empty ticker fails cleanly", () => {
  assert.equal(buildCurrentAnalysis(null).ok, false);
  assert.equal(buildCurrentAnalysis({ ticker: "  " }).ok, false);
  assert.match(buildCurrentAnalysis({}).error, /No company is loaded/);
});

test("buildCurrentAnalysis: price-only ticker keeps price sections, nulls the rest", () => {
  const built = buildCurrentAnalysis({
    ticker: "SPYM", priceOnly: true, candles: makeCandles(100), fundamentals: null,
    dcfInputs: null, dcfSource: "seeded", peers: null, report: null,
  });
  assert.equal(built.ok, true);
  assert.equal(built.result.company.priceOnly, true);
  assert.equal(built.result.fundamentals, null);
  assert.equal(built.result.valuation, null);
  assert.equal(built.result.peers, null);
  assert.equal(built.result.report, null);
  assert.ok(Number.isFinite(built.result.returns.sinceFirstPct));
  assert.equal(built.result.returns.oneYearPct, null); // fewer than 253 bars
});

test("buildCurrentAnalysis: a refused DCF reports available:false with the reason", () => {
  const built = buildCurrentAnalysis({
    ticker: "NVDA", candles: makeCandles(10), fundamentals: null,
    dcfInputs: { ...DCF_INPUTS, discountRate: 0.03 }, dcfSource: "tab",
  });
  assert.equal(built.result.valuation.available, false);
  assert.equal(built.result.valuation.reason, "discount_rate_must_exceed_terminal_growth");
  assert.equal(built.result.valuation.inputs.discountRatePct, 3);
});

test("buildCurrentAnalysis: seeded valuation is labelled as seeded", () => {
  const built = buildCurrentAnalysis({
    ticker: "NVDA", candles: makeCandles(10), fundamentals: null,
    dcfInputs: DCF_INPUTS, dcfSource: "seeded",
  });
  assert.equal(built.result.valuation.source, "seeded");
});

test("buildCurrentAnalysis: no candles nulls price, returns and technicals", () => {
  const built = buildCurrentAnalysis({ ticker: "NVDA", candles: [], fundamentals: fakeFundamentals() });
  assert.equal(built.result.price, null);
  assert.equal(built.result.returns, null);
  assert.equal(built.result.technicals, null);
  assert.ok(built.result.fundamentals);
});

test("fundamentalsSummary: shared shape used by get_fundamentals", () => {
  const summary = fundamentalsSummary(fakeFundamentals());
  assert.equal(summary.ok, true);
  assert.equal(summary.latestFy, 2024);
  assert.equal(summary.metrics.revenue_growth_yoy, 5.3);
  assert.equal(summary.health.score > 0, true);
  assert.deepEqual(fundamentalsSummary(null), { ok: false, reason: "no_source" });
});
