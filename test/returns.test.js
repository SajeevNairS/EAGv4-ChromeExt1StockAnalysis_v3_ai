import { test } from "node:test";
import assert from "node:assert/strict";
import { dailyReturns, yearlyReturns, monthlyMatrix, topMoves } from "../src/lib/returns.js";
const candle = (date, close) => ({ date, open: close, high: close, low: close, close, volume: 1000 });

test("dailyReturns on a three-day series with known percentages", () => {
  const out = dailyReturns([candle("2024-01-01", 100), candle("2024-01-02", 110), candle("2024-01-03", 99)]);
  assert.deepEqual(out, [{ date: "2024-01-02", pct: 10 }, { date: "2024-01-03", pct: -10 }]);
});
test("dailyReturns skips the first candle", () => {
  assert.equal(dailyReturns([candle("2024-01-01", 100), candle("2024-01-02", 101)]).length, 1);
});
test("zero previous close is skipped, not Infinity", () => {
  const out = dailyReturns([candle("2024-01-01", 0), candle("2024-01-02", 100), candle("2024-01-03", 110)]);
  assert.equal(out.length, 1);
  assert.equal(out[0].pct, 10);
  assert.ok(out.every((r) => Number.isFinite(r.pct)));
});
test("yearlyReturns respects year boundaries using first and last close", () => {
  const out = yearlyReturns([candle("2023-01-02", 100), candle("2023-12-29", 120), candle("2024-01-02", 120), candle("2024-06-01", 150)]);
  assert.deepEqual(out.map((r) => r.year), [2023, 2024]);
  assert.equal(out[0].pct, 20);
  assert.equal(out[1].pct, 25);
  assert.equal(out[0].firstDate, "2023-01-02");
  assert.equal(out[0].lastDate, "2023-12-29");
});
test("monthlyMatrix missing month is null, not zero", () => {
  const m = monthlyMatrix([candle("2024-01-02", 100), candle("2024-01-31", 110), candle("2024-03-01", 110), candle("2024-03-29", 121)]);
  assert.equal(m.cells["2024-1"], 10);
  assert.equal(m.cells["2024-3"], 10);
  assert.equal(m.cells["2024-2"], undefined);
  assert.ok(m.years.includes(2024));
  assert.equal(m.months.length, 12);
});
test("single-candle month is null (first == last would fake 0%)", () => {
  const m = monthlyMatrix([candle("2024-02-01", 100)]);
  assert.equal(m.cells["2024-2"], null);
});
test("topMoves orders by absolute value, negative beats smaller positive", () => {
  const out = topMoves([{ date: "a", pct: 3 }, { date: "b", pct: -8 }, { date: "c", pct: 5 }], 2);
  assert.deepEqual(out.map((r) => r.date), ["b", "c"]);
});
test("topMoves respects n", () => {
  assert.equal(topMoves([{ date: "a", pct: 1 }, { date: "b", pct: 2 }], 1).length, 1);
});
test("empty inputs return empty results without throwing", () => {
  assert.deepEqual(dailyReturns([]), []);
  assert.deepEqual(yearlyReturns([]), []);
  assert.deepEqual(topMoves([], 5), []);
  assert.deepEqual(monthlyMatrix([]).years, []);
});
test("unsorted input is handled", () => {
  const out = dailyReturns([candle("2024-01-02", 110), candle("2024-01-01", 100)]);
  assert.equal(out[0].pct, 10);
});
