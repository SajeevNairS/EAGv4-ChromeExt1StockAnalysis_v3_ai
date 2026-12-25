import { test } from "node:test";
import assert from "node:assert/strict";
import { rsi, movingAverage, movingAverages, rangePosition, momentumSummary } from "../src/lib/technicals.js";

function candlesFromCloses(closes, start = "2024-01-01") {
  const d = new Date(start);
  return closes.map((close, i) => {
    const date = new Date(d.getTime() + i * 86400000).toISOString().slice(0, 10);
    return { date, open: close, high: close * 1.01, low: close * 0.99, close, volume: 1000 };
  });
}

test("rising series produces RSI above 70", () => {
  const closes = Array.from({ length: 30 }, (_, i) => 100 + i * 2);
  const result = rsi(candlesFromCloses(closes));
  assert.equal(result.available, true);
  assert.ok(result.value > 70, `RSI ${result.value} should exceed 70`);
});
test("falling series produces RSI below 30", () => {
  const closes = Array.from({ length: 30 }, (_, i) => 200 - i * 2);
  const result = rsi(candlesFromCloses(closes));
  assert.ok(result.value < 30, `RSI ${result.value} should be below 30`);
});
test("insufficient series returns unavailable", () => {
  const result = rsi(candlesFromCloses([100, 101, 102]));
  assert.equal(result.available, false);
  assert.equal(result.value, null);
  assert.equal(result.reason, "insufficient_history");
});
test("flat series does not divide by zero in rangePosition", () => {
  const candles = Array.from({ length: 30 }, (_, i) => ({ date: `2024-01-${String(i + 1).padStart(2, "0")}`, open: 100, high: 100, low: 100, close: 100, volume: 1 }));
  const range = rangePosition(candles);
  assert.equal(range.available, false);
  assert.equal(range.reason, "flat_range");
});
test("price above the 50-day average is detected", () => {
  const closes = [...Array.from({ length: 49 }, () => 100), 160];
  const ma = movingAverage(candlesFromCloses(closes), 50);
  assert.equal(ma.available, true);
  assert.equal(ma.above, true);
  assert.equal(ma.value, 101.2);
});
test("movingAverages returns ma50 and ma200", () => {
  const closes = Array.from({ length: 210 }, (_, i) => 100 + i);
  const { ma50, ma200 } = movingAverages(candlesFromCloses(closes));
  assert.equal(ma50.available, true);
  assert.equal(ma200.available, true);
  assert.equal(ma50.window, 50);
});
test("short series marks ma200 unavailable", () => {
  const { ma200 } = movingAverages(candlesFromCloses([100, 101, 102]));
  assert.equal(ma200.available, false);
});
test("rangePosition reports high, low and position", () => {
  const candles = candlesFromCloses(Array.from({ length: 60 }, (_, i) => 100 + i)).map((c) => ({ ...c, high: c.close, low: c.close }));
  const range = rangePosition(candles, 60);
  assert.equal(range.available, true);
  assert.equal(range.high, 159);
  assert.equal(range.low, 100);
  assert.equal(range.positionPct, 100);
});
test("momentum label is strong for a rising series", () => {
  const closes = Array.from({ length: 220 }, (_, i) => 100 + i * 1.2);
  const summary = momentumSummary(candlesFromCloses(closes));
  assert.equal(summary.label, "strong");
  assert.ok(summary.reasons.length >= 3);
});
test("momentum label is oversold for a falling series", () => {
  const closes = Array.from({ length: 220 }, (_, i) => 400 - i * 1.2);
  const summary = momentumSummary(candlesFromCloses(closes));
  assert.equal(summary.label, "oversold");
});
test("momentumSummary never returns NaN", () => {
  const summary = momentumSummary(candlesFromCloses([100, 101]));
  assert.equal(typeof summary.label, "string");
  assert.ok(Number.isFinite(summary.score));
});
test("RSI series has one entry per warm-up point", () => {
  const result = rsi(candlesFromCloses(Array.from({ length: 20 }, (_, i) => 100 + i)));
  assert.equal(result.series.length, 6);
});
