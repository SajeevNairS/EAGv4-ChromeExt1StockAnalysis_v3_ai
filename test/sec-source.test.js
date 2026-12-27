import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchTickerMap, fetchSubmissions, fetchConcept, padCik, lookupTicker } from "../src/sources/sec-source.js";

function fakeStorage() {
  const map = new Map();
  return {
    map,
    async get(keys) {
      if (Array.isArray(keys)) return Object.fromEntries(keys.filter((k) => map.has(k)).map((k) => [k, map.get(k)]));
      if (keys === null || keys === undefined) return Object.fromEntries(map);
      return map.has(keys) ? { [keys]: map.get(keys) } : {};
    },
    async set(obj) { for (const [k, v] of Object.entries(obj)) map.set(k, v); },
    async remove(keys) { for (const k of Array.isArray(keys) ? keys : [keys]) map.delete(k); },
    async clear() { map.clear(); },
  };
}
const jsonResponse = (json, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => json, text: async () => JSON.stringify(json) });

test("ticker map zero-pads CIK to 10 digits", async () => {
  const fetchFn = async () => jsonResponse({ "0": { cik_str: 320193, ticker: "AAPL", title: "Apple Inc." } });
  const r = await fetchTickerMap({ fetchFn, storage: fakeStorage() });
  assert.equal(r.ok, true);
  assert.equal(r.map.AAPL.cik, "0000320193");
  assert.equal(r.map.AAPL.name, "Apple Inc.");
});
test("ticker map is cached: second call does not refetch", async () => {
  let calls = 0;
  const fetchFn = async () => { calls += 1; return jsonResponse({ "0": { cik_str: 320193, ticker: "AAPL", title: "Apple Inc." } }); };
  const storage = fakeStorage();
  await fetchTickerMap({ fetchFn, storage });
  await fetchTickerMap({ fetchFn, storage });
  assert.equal(calls, 1);
});
test("404 concept returns empty entries, not an error", async () => {
  const fetchFn = async () => jsonResponse({}, 404);
  const r = await fetchConcept("320193", "Revenues", { fetchFn, storage: fakeStorage() });
  assert.equal(r.ok, true);
  assert.deepEqual(r.entries, []);
});
test("concept extracts USD entries", async () => {
  const fetchFn = async () => jsonResponse({ cik: 320193, tag: "NetIncomeLoss", units: { USD: [{ start: "2023-10-01", end: "2024-09-28", val: 93.7e9, fy: 2024, fp: "FY", form: "10-K", filed: "2024-11-01", accn: "x" }] } });
  const r = await fetchConcept("0000320193", "NetIncomeLoss", { fetchFn, storage: fakeStorage() });
  assert.equal(r.entries.length, 1);
  assert.equal(r.entries[0].fy, 2024);
  assert.equal(r.entries[0].val, 93.7e9);
});
test("network error returns ok false with reason", async () => {
  const fetchFn = async () => { throw new Error("boom"); };
  const r = await fetchConcept("320193", "NetIncomeLoss", { fetchFn, storage: fakeStorage() });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "network_error");
  assert.match(r.detail, /boom/);
});
test("HTTP 500 is an http_error", async () => {
  const r = await fetchTickerMap({ fetchFn: async () => jsonResponse({}, 500), storage: fakeStorage() });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "http_error");
});
test("submissions zips recent arrays index-wise", async () => {
  // The live EDGAR shape: singular keys (accessionNumber, filingDate,
  // primaryDocument, form) and `items` as a comma-joined string.
  const fetchFn = async () => jsonResponse({
    name: "Apple Inc.", sic: "3571", sicDescription: "Computer and Office Equipment", fiscalYearEnd: "0930",
    filings: { recent: { accessionNumber: ["a1", "a2"], filingDate: ["2024-11-01", "2024-08-01"], form: ["10-K", "8-K"], primaryDocument: ["d1.htm", "d2.htm"], items: ["", "2.02,9.01"] } },
  });
  const r = await fetchSubmissions("320193", { fetchFn, storage: fakeStorage() });
  assert.equal(r.data.name, "Apple Inc.");
  assert.equal(r.data.filings.length, 2);
  assert.equal(r.data.filings[0].form, "10-K");
  assert.equal(r.data.filings[0].accessionNumber, "a1");
  assert.equal(r.data.filings[0].filingDate, "2024-11-01");
  assert.deepEqual(r.data.filings[0].items, []);
  assert.equal(r.data.filings[1].form, "8-K");
  assert.deepEqual(r.data.filings[1].items, ["2.02", "9.01"]);
});
test("lookupTicker resolves a listed stock to its CIK", () => {
  const map = { AAPL: { cik: "0000320193", name: "Apple Inc." } };
  assert.deepEqual(lookupTicker(map, "aapl"), { ticker: "AAPL", cik: "0000320193", name: "Apple Inc.", priceOnly: false });
});

test("lookupTicker returns a price-only company for an ETF absent from the SEC list (SPYM)", () => {
  // SPYM/QQQ/VOO/VTI are trust series with no per-ticker CIK/XBRL, so they
  // must not be rejected as "not found" before prices are tried.
  const map = { AAPL: { cik: "0000320193", name: "Apple Inc." }, SPY: { cik: "0001156351", name: "SPDR S&P 500 ETF Trust" } };
  for (const etf of ["SPYM", "QQQ", "VOO", "VTI"]) {
    assert.deepEqual(lookupTicker(map, etf), { ticker: etf, cik: null, name: etf, priceOnly: true });
  }
  assert.deepEqual(lookupTicker(map, " spym "), { ticker: "SPYM", cik: null, name: "SPYM", priceOnly: true });
});

test("lookupTicker returns null only for a blank symbol", () => {
  assert.equal(lookupTicker({}, "  "), null);
  assert.equal(lookupTicker({}, ""), null);
  assert.equal(lookupTicker(undefined, "SPYM").priceOnly, true);
});

test("padCik pads and strips non-digits", () => {
  assert.equal(padCik(320193), "0000320193");
  assert.equal(padCik("0000320193"), "0000320193");
});
