import { test } from "node:test";
import assert from "node:assert/strict";
import { mapBatched, normalizeConcurrency, DEFAULT_BATCH_SIZE } from "../src/lib/batch.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("default batch size is 5 and bad concurrency values fall back to it", () => {
  assert.equal(DEFAULT_BATCH_SIZE, 5);
  assert.equal(normalizeConcurrency(3), 3);
  assert.equal(normalizeConcurrency(0), 5);
  assert.equal(normalizeConcurrency(-2), 5);
  assert.equal(normalizeConcurrency(NaN), 5);
  assert.equal(normalizeConcurrency(2.9), 2);
});

test("never runs more than `concurrency` workers at once", async () => {
  let active = 0;
  let maxActive = 0;
  const results = await mapBatched([1, 2, 3, 4, 5, 6, 7, 8], async (n) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await sleep(10);
    active -= 1;
    return n * 2;
  }, { concurrency: 3 });
  assert.equal(maxActive, 3);
  assert.deepEqual(results.map((r) => r.value), [2, 4, 6, 8, 10, 12, 14, 16]);
});

test("preserves input order even when later items finish first", async () => {
  const results = await mapBatched([0, 1, 2, 3], async (n) => {
    await sleep((4 - n) * 8); // item 0 slowest, item 3 fastest
    return n;
  }, { concurrency: 4 });
  assert.deepEqual(results.map((r) => r.value), [0, 1, 2, 3]);
});

test("captures rejections per item without failing the batch", async () => {
  const results = await mapBatched(["a", "b", "c"], async (s) => {
    if (s === "b") throw new Error("boom");
    return s.toUpperCase();
  }, { concurrency: 2 });
  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "rejected", "fulfilled"]);
  assert.equal(results[0].value, "A");
  assert.equal(results[1].reason.message, "boom");
});

test("onSettled fires as each item lands, with its index and item", async () => {
  const seen = [];
  await mapBatched(["x", "y"], async (s) => s, {
    concurrency: 1,
    onSettled: (settled, index, item) => seen.push([index, item, settled.status]),
  });
  assert.deepEqual(seen, [[0, "x", "fulfilled"], [1, "y", "fulfilled"]]);
});

test("empty and non-array input resolve to an empty result list", async () => {
  assert.deepEqual(await mapBatched([], async () => 1), []);
  assert.deepEqual(await mapBatched(null, async () => 1), []);
});
