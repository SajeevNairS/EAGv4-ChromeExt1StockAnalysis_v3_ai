import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchMovers } from "../src/sources/movers-source.js";
import { MOVERS_UNIVERSE } from "../src/lib/movers.js";

// Fake price source keyed by ticker: changePct = close change, volume fixed.
const fakeFetch = (plan) => async (ticker, opts) => {
  plan.seen.push({ ticker, useCache: opts?.useCache });
  if (plan.fail?.has(ticker)) throw new Error("boom");
  if (plan.missing?.has(ticker)) return { ok: false, reason: "no_data" };
  const [prev, last, volume] = plan.quotes.get(ticker) ?? [100, 100, 1000];
  return {
    ok: true,
    candles: [
      { date: "2026-01-01", open: prev, high: prev, low: prev, close: prev, volume: volume - 100 },
      { date: "2026-01-02", open: last, high: last, low: last, close: last, volume },
    ],
  };
};

test("fetchMovers ranks every fetched ticker and forwards useCache", async () => {
  const plan = { seen: [], quotes: new Map(MOVERS_UNIVERSE.map((t, i) => [t, [100, 100 + (i % 5), 1000 + i]])) };
  const rankings = await fetchMovers({ fetchFn: fakeFetch(plan), useCache: false });
  assert.equal(plan.seen.length, MOVERS_UNIVERSE.length);
  assert.ok(plan.seen.every((s) => s.useCache === false));
  assert.equal(rankings.gainers.length, 5);
  assert.ok(rankings.gainers.every((e) => e.changePct > 0));
  assert.deepEqual(rankings.mostActive.map((e) => e.ticker).length, 5);
});

test("fetchMovers isolates failures: one bad ticker does not sink the rest", async () => {
  const plan = {
    seen: [],
    fail: new Set([MOVERS_UNIVERSE[0]]),
    missing: new Set([MOVERS_UNIVERSE[1]]),
    quotes: new Map(MOVERS_UNIVERSE.map((t) => [t, [100, 110, 2000]])),
  };
  const rankings = await fetchMovers({ fetchFn: fakeFetch(plan), concurrency: 3 });
  assert.equal(rankings.gainers.length, 5);
  assert.ok(!rankings.gainers.some((e) => e.ticker === MOVERS_UNIVERSE[0] || e.ticker === MOVERS_UNIVERSE[1]));
});

test("fetchMovers reports progressively via onSettled", async () => {
  const plan = { seen: [], quotes: new Map(MOVERS_UNIVERSE.map((t, i) => [t, [100, 100 + (i % 3), 1000 + i]])) };
  const snapshots = [];
  await fetchMovers({ fetchFn: fakeFetch(plan), onSettled: (r) => snapshots.push(r) });
  assert.ok(snapshots.length >= MOVERS_UNIVERSE.length);
  // Early snapshots have fewer movers than the final ranking.
  assert.ok(snapshots[0].gainers.length + snapshots[0].losers.length <= snapshots.at(-1).gainers.length + snapshots.at(-1).losers.length);
});
