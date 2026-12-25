import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWatchlist, saveWatchlist, WATCHLIST_KEY } from "../src/sources/watchlist-store.js";

function fakeStorage() {
  const data = {};
  return {
    data,
    get: async (key) => ({ [key]: data[key] }),
    set: async (obj) => Object.assign(data, obj),
  };
}

test("watchlist round-trips through storage, normalized", async () => {
  const storage = fakeStorage();
  assert.equal(await saveWatchlist(["aapl", "MSFT", "AAPL"], { storage }), true);
  assert.deepEqual(await loadWatchlist({ storage }), ["AAPL", "MSFT"]);
  assert.equal(WATCHLIST_KEY, "el:watchlist");
});
test("loadWatchlist returns [] when unset, no storage, or storage throws", async () => {
  assert.deepEqual(await loadWatchlist({ storage: fakeStorage() }), []);
  assert.deepEqual(await loadWatchlist({ storage: undefined }), []);
  const broken = { get: async () => { throw new Error("boom"); } };
  assert.deepEqual(await loadWatchlist({ storage: broken }), []);
  assert.equal(await saveWatchlist(["AAPL"], { storage: broken }), false);
});
