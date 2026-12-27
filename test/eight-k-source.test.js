import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchEightKEvents } from "../src/sources/eight-k.js";

const NOW = Date.parse("2026-12-27T12:00:00Z");

function depsFor(filings) {
  return {
    now: NOW,
    fetchTickerMap: async () => ({ ok: true, map: { AAPL: { cik: "0000320193", name: "Apple Inc." } } }),
    fetchSubmissions: async () => ({ ok: true, data: { name: "Apple Inc.", filings } }),
  };
}

test("fetchEightKEvents: resolves CIK and returns item headlines", async () => {
  const res = await fetchEightKEvents("aapl", depsFor([
    { form: "8-K", filingDate: "2026-11-02", accessionNumber: "0000320193-26-000024", primaryDocument: "aapl.htm", items: "2.02,9.01" },
    { form: "10-Q", filingDate: "2026-11-02", accessionNumber: "0000320193-26-000025", primaryDocument: "q.htm", items: "" },
  ]));
  assert.equal(res.ok, true);
  assert.equal(res.ticker, "AAPL");
  assert.equal(res.cik, "0000320193");
  assert.equal(res.events.length, 1);
  assert.equal(res.events[0].items[0].headline, "Item 2.02 — Results of Operations and Financial Condition");
  assert.match(res.events[0].url, /\/320193\/000032019326000024\/aapl\.htm/);
});

test("fetchEightKEvents: a symbol with no SEC entry is price-only, not a failure", async () => {
  const res = await fetchEightKEvents("SPYM", depsFor([]));
  assert.equal(res.ok, true);
  assert.equal(res.priceOnly, true);
  assert.deepEqual(res.events, []);
});

test("fetchEightKEvents: source failures are typed, never thrown", async () => {
  const mapFail = await fetchEightKEvents("AAPL", { fetchTickerMap: async () => { throw new Error("boom"); } });
  assert.equal(mapFail.ok, false);
  assert.equal(mapFail.reason, "ticker_map_failed");
  const subFail = await fetchEightKEvents("AAPL", {
    fetchTickerMap: async () => ({ ok: true, map: { AAPL: { cik: "0000320193", name: "Apple Inc." } } }),
    fetchSubmissions: async () => ({ ok: false, reason: "http_error" }),
  });
  assert.equal(subFail.ok, false);
  assert.equal(subFail.reason, "http_error");
  const blank = await fetchEightKEvents("  ", {});
  assert.equal(blank.ok, false);
  assert.equal(blank.reason, "invalid_ticker");
});
