import { test } from "node:test";
import assert from "node:assert/strict";
import { addHolding, updateHolding, removeHolding, holdingValue, portfolioTotals } from "../src/lib/portfolio.js";

test("adding a valid holding returns a new array", () => {
  const base = [];
  const r = addHolding(base, { ticker: "aapl", shares: 10, costBasis: 150 });
  assert.equal(r.ok, true);
  assert.equal(r.holdings[0].ticker, "AAPL");
  assert.equal(base.length, 0); // original untouched
});
test("rejects zero shares", () => {
  assert.equal(addHolding([], { ticker: "AAPL", shares: 0, costBasis: 150 }).ok, false);
});
test("rejects negative or non-finite cost basis", () => {
  assert.equal(addHolding([], { ticker: "AAPL", shares: 10, costBasis: -1 }).ok, false);
  assert.equal(addHolding([], { ticker: "AAPL", shares: 10, costBasis: NaN }).ok, false);
});
test("rejects empty ticker", () => {
  assert.equal(addHolding([], { ticker: "  ", shares: 10, costBasis: 1 }).ok, false);
});
test("rejects duplicate ticker with the edit-instead message", () => {
  const holdings = [{ ticker: "AAPL", shares: 10, costBasis: 150 }];
  const r = addHolding(holdings, { ticker: "aapl", shares: 5, costBasis: 160 });
  assert.equal(r.ok, false);
  assert.equal(r.error, "That ticker is already in your portfolio. Edit the existing holding instead.");
  assert.equal(r.holdings.length, 1);
});
test("updating shares works and returns a new array", () => {
  const holdings = [{ ticker: "AAPL", shares: 10, costBasis: 150 }];
  const r = updateHolding(holdings, "AAPL", { shares: 20 });
  assert.equal(r.ok, true);
  assert.equal(r.holdings[0].shares, 20);
  assert.equal(holdings[0].shares, 10);
});
test("updating an unknown ticker fails", () => {
  assert.equal(updateHolding([], "AAPL", { shares: 5 }).ok, false);
});
test("removing works", () => {
  const r = removeHolding([{ ticker: "AAPL", shares: 10, costBasis: 150 }], "AAPL");
  assert.equal(r.ok, true);
  assert.equal(r.holdings.length, 0);
});
test("holdingValue computes gain percentage correctly", () => {
  const v = holdingValue({ ticker: "AAPL", shares: 10, costBasis: 100 }, 120);
  assert.equal(v.marketValue, 1200);
  assert.equal(v.costValue, 1000);
  assert.equal(v.gain, 200);
  assert.equal(v.gainPct, 20);
  assert.equal(v.available, true);
});
test("holding without a price is unavailable with reason", () => {
  const v = holdingValue({ ticker: "AAPL", shares: 10, costBasis: 100 }, null);
  assert.equal(v.available, false);
  assert.equal(v.reason, "no_price");
  assert.equal(v.marketValue, null);
});
test("portfolioTotals excludes missing holdings and lists them", () => {
  const totals = portfolioTotals(
    [{ ticker: "AAPL", shares: 10, costBasis: 100 }, { ticker: "ZZZZ", shares: 5, costBasis: 50 }],
    { AAPL: 120 },
  );
  assert.deepEqual(totals.missing, ["ZZZZ"]);
  assert.equal(totals.marketValue, 1200); // only AAPL, ZZZZ not counted as zero
  assert.equal(totals.costValue, 1000);
  assert.equal(totals.gainPct, 20);
  assert.equal(totals.rows.length, 2);
});
test("all missing: available false, totals not presented as real", () => {
  const totals = portfolioTotals([{ ticker: "ZZZZ", shares: 5, costBasis: 50 }], {});
  assert.equal(totals.available, false);
  assert.deepEqual(totals.missing, ["ZZZZ"]);
});
test("empty portfolio totals are safe", () => {
  const totals = portfolioTotals([], {});
  assert.deepEqual(totals.rows, []);
  assert.deepEqual(totals.missing, []);
});
