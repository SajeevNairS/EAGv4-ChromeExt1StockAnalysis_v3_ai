import { test } from "node:test";
import assert from "node:assert/strict";
import { monthAverages, quarterAverages, quarterlyRanking, seasonalityNote, monthName } from "../src/lib/seasonality.js";

const matrix = (cells) => ({ years: [...new Set(Object.keys(cells).map((k) => Number(k.split("-")[0])))], months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], cells });

test("monthAverages on a known two-year matrix", () => {
  const out = monthAverages(matrix({ "2023-1": 2, "2024-1": 4, "2023-2": -1, "2024-2": 1 }));
  assert.equal(out.find((r) => r.month === 1).meanPct, 3);
  assert.equal(out.find((r) => r.month === 1).years, 2);
  assert.equal(out.find((r) => r.month === 2).meanPct, 0);
});
test("null cells are excluded from the mean", () => {
  const out = monthAverages(matrix({ "2023-1": 6, "2024-1": null }));
  assert.equal(out[0].meanPct, 6);
  assert.equal(out[0].years, 1);
});
test("year count is correct per month", () => {
  const out = monthAverages(matrix({ "2022-1": 1, "2023-1": 1, "2024-1": 1, "2023-2": 1 }));
  assert.equal(out.find((r) => r.month === 1).years, 3);
  assert.equal(out.find((r) => r.month === 2).years, 1);
});
test("best and worst are reported", () => {
  const out = monthAverages(matrix({ "2023-1": 5, "2024-1": -3 }));
  assert.equal(out[0].best, 5);
  assert.equal(out[0].worst, -3);
});
test("quarterAverages groups daily returns by quarter", () => {
  const out = quarterAverages([{ date: "2024-01-10", pct: 2 }, { date: "2024-03-10", pct: 4 }, { date: "2024-04-10", pct: -2 }]);
  assert.equal(out.find((r) => r.quarter === 1).meanPct, 3);
  assert.equal(out.find((r) => r.quarter === 1).observations, 2);
  assert.equal(out.find((r) => r.quarter === 2).meanPct, -2);
});
test("quarterlyRanking sorts descending and assigns ranks", () => {
  const out = quarterlyRanking([{ date: "2024-01-10", pct: 1 }, { date: "2024-04-10", pct: 5 }]);
  assert.equal(out[0].quarter, 2);
  assert.equal(out[0].rank, 1);
  assert.equal(out[1].rank, 2);
});
test("seasonalityNote names the strongest month", () => {
  const averages = [{ month: 1, meanPct: 2, years: 3 }, { month: 2, meanPct: -1, years: 3 }];
  const note = seasonalityNote(averages);
  assert.match(note, /Jan/);
  assert.match(note, /Feb/);
  assert.match(note, /3 years/);
});
test("insufficient history message below three years", () => {
  const note = seasonalityNote([{ month: 1, meanPct: 2, years: 2 }]);
  assert.match(note, /Not enough history/);
});
test("empty averages produce an insufficient-history note", () => {
  assert.match(seasonalityNote([]), /Not enough history/);
  assert.deepEqual(monthAverages(null), []);
  assert.deepEqual(quarterAverages([]), []);
});
test("monthName maps months", () => {
  assert.equal(monthName(12), "Dec");
  assert.equal(monthName(1), "Jan");
});
