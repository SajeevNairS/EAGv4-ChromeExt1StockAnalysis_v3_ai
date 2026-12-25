import { test } from "node:test";
import assert from "node:assert/strict";
import { MOVERS_UNIVERSE, moverFromCandles, rankMovers } from "../src/lib/movers.js";

const candles = (pairs) => pairs.map(([date, close, volume]) => ({ date, close, volume }));

test("moverFromCandles: latest vs previous close, sorted input", () => {
  const entry = moverFromCandles("aapl", candles([["2026-01-02", 100, 5000], ["2026-01-01", 90, 4000]]));
  assert.equal(entry.ticker, "AAPL");
  assert.equal(entry.price, 100);
  assert.equal(entry.prevClose, 90);
  assert.ok(Math.abs(entry.changePct - (10 / 90) * 100) < 1e-9);
  assert.equal(entry.volume, 5000);
  assert.equal(entry.date, "2026-01-02");
});

test("moverFromCandles returns null for unusable series", () => {
  assert.equal(moverFromCandles("X", []), null);
  assert.equal(moverFromCandles("X", candles([["2026-01-01", 100, 1]])), null);
  assert.equal(moverFromCandles("X", candles([["2026-01-01", 0, 1], ["2026-01-02", 100, 1]])), null);
  assert.equal(moverFromCandles("X", candles([["2026-01-01", 100, 1], ["2026-01-02", NaN, 1]])), null);
  assert.equal(moverFromCandles("X", null), null);
});

test("moverFromCandles: missing volume becomes null, not NaN", () => {
  const entry = moverFromCandles("X", [{ date: "2026-01-01", close: 10 }, { date: "2026-01-02", close: 11 }]);
  assert.equal(entry.volume, null);
  assert.equal(entry.changePct, 10);
});

const entry = (ticker, changePct, volume = 1000) => ({ ticker, price: 100, prevClose: 100, changePct, volume });

test("rankMovers: gainers descending, losers ascending, capped at 5", () => {
  const entries = [
    entry("AAA", 1), entry("BBB", 9), entry("CCC", 5), entry("DDD", 3), entry("EEE", 7),
    entry("FFF", 2), entry("GGG", 8), entry("HHH", -1), entry("III", -6), entry("JJJ", -2),
    entry("KKK", -4), entry("LLL", -3), entry("MMM", -5), entry("NNN", 0),
  ];
  const { gainers, losers } = rankMovers(entries);
  assert.deepEqual(gainers.map((e) => e.ticker), ["BBB", "GGG", "EEE", "CCC", "DDD"]);
  assert.deepEqual(losers.map((e) => e.ticker), ["III", "MMM", "KKK", "LLL", "JJJ"]);
});

test("rankMovers: most active by latest volume, volume-less entries excluded", () => {
  const entries = [
    entry("AAA", 1, 900), entry("BBB", 2, 5000), entry("CCC", 3, 100),
    { ...entry("DDD", 4), volume: null }, { ...entry("EEE", 5), volume: 0 },
  ];
  assert.deepEqual(rankMovers(entries).mostActive.map((e) => e.ticker), ["BBB", "AAA", "CCC"]);
});

test("rankMovers: ties break by ticker, bad entries ignored", () => {
  const entries = [entry("ZZZ", 5), entry("AAA", 5), null, { ticker: "BAD", changePct: NaN, price: 1 }, { ticker: "NOPRICE" }];
  assert.deepEqual(rankMovers(entries).gainers.map((e) => e.ticker), ["AAA", "ZZZ"]);
  assert.deepEqual(rankMovers(null), { gainers: [], losers: [], mostActive: [] });
});

test("rankMovers honours a custom count", () => {
  const entries = [entry("A", 3), entry("B", 2), entry("C", 1)];
  assert.equal(rankMovers(entries, 2).gainers.length, 2);
});

test("MOVERS_UNIVERSE is a non-trivial, duplicate-free liquid set", () => {
  assert.ok(MOVERS_UNIVERSE.length >= 30);
  assert.equal(new Set(MOVERS_UNIVERSE).size, MOVERS_UNIVERSE.length);
  assert.ok(MOVERS_UNIVERSE.includes("AAPL") && MOVERS_UNIVERSE.includes("SPY"));
});
