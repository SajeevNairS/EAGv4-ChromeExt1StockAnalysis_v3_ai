import { test } from "node:test";
import assert from "node:assert/strict";
import { parseYahooChart } from "../src/lib/yahoo-chart.js";

// Epochs are 2024-01-02T09:30:00-05:00 and 2024-01-03T09:30:00-05:00 (NY),
// i.e. 14:30 UTC — the same shape Yahoo returns for daily bars.
const chartJson = (timestamps, quote) => ({
  chart: {
    result: [{ meta: { exchangeTimezoneName: "America/New_York", symbol: "NVDA" }, timestamp: timestamps, indicators: { quote: [quote] } }],
    error: null,
  },
});
const QUOTE = {
  open: [100, 101], high: [102, 103], low: [99, 100], close: [100.5, 101.5], volume: [1000, 1200],
};

test("parses a chart payload into sorted candles in the exchange timezone", () => {
  const r = parseYahooChart(chartJson([1704186600, 1704273000], QUOTE));
  assert.equal(r.ok, true);
  assert.deepEqual(r.candles, [
    { date: "2024-01-02", open: 100, high: 102, low: 99, close: 100.5, volume: 1000 },
    { date: "2024-01-03", open: 101, high: 103, low: 100, close: 101.5, volume: 1200 },
  ]);
});

test("dates use exchange timezone, not UTC (1704153600 is Jan 1 in New York)", () => {
  const r = parseYahooChart(chartJson([1704153600], { open: [1], high: [1], low: [1], close: [1], volume: [1] }));
  assert.equal(r.ok, true);
  assert.equal(r.candles[0].date, "2024-01-01");
});

test("null/incomplete bars are skipped, not rendered as zero", () => {
  const r = parseYahooChart(chartJson([1704186600, 1704273000], {
    open: [100, null], high: [102, null], low: [99, null], close: [100.5, null], volume: [1000, null],
  }));
  assert.equal(r.ok, true);
  assert.equal(r.candles.length, 1);
});

test("chart.error payload reports chart_error", () => {
  const r = parseYahooChart({ chart: { result: null, error: { code: "Not Found", description: "No data found, symbol may be delisted" } } });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "chart_error");
  assert.match(r.detail, /No data found/);
});

test("missing result / all-null bars are typed failures", () => {
  assert.equal(parseYahooChart({}).reason, "invalid_payload");
  assert.equal(parseYahooChart({ chart: { result: [{ timestamp: [], indicators: { quote: [{}] } }] } }).reason, "no_rows");
  const allNull = parseYahooChart(chartJson([1704186600], { open: [null], high: [null], low: [null], close: [null], volume: [null] }));
  assert.equal(allNull.reason, "no_rows");
});
