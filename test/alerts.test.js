import { test } from "node:test";
import assert from "node:assert/strict";
import { filingUrl, extractAlerts, fetchAlerts, newSinceLastCheck } from "../src/sources/alerts.js";

const NOW = Date.parse("2026-12-18T12:00:00Z");

function fakeStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    map,
    async get(key) {
      if (typeof key === "string") return map.has(key) ? { [key]: map.get(key) } : {};
      return Object.fromEntries(map);
    },
    async set(obj) { for (const [k, v] of Object.entries(obj)) map.set(k, v); },
  };
}

function filing(form, filingDate, accessionNumber, primaryDocument = "doc.htm") {
  return { form, filingDate, accessionNumber, primaryDocument, items: [] };
}

const TICKER_MAP = { AAPL: { cik: "0000320193", name: "Apple Inc." }, MSFT: { cik: "0000789019", name: "Microsoft Corp." } };

function depsFor(submissionsByCik) {
  return {
    now: NOW,
    fetchTickerMap: async () => ({ ok: true, map: TICKER_MAP }),
    fetchSubmissions: async (cik) => ({ ok: true, data: { filings: submissionsByCik[cik] ?? [] } }),
  };
}

test("filingUrl builds the SEC archive URL with dashes stripped", () => {
  assert.equal(
    filingUrl("0000320193", "0000320193-26-000001", "aapl-20261218.htm"),
    "https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/aapl-20261218.htm",
  );
  assert.equal(filingUrl("320193", "0000320193-26-000001"), "https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/");
});

test("extractAlerts keeps only 8-K, 10-Q and 10-K", () => {
  const alerts = extractAlerts([
    filing("8-K", "2026-12-17", "0000000001-26-000001"),
    filing("4", "2026-12-17", "0000000001-26-000002"),
    filing("10-Q", "2026-12-16", "0000000001-26-000003"),
    filing("DEF 14A", "2026-12-16", "0000000001-26-000004"),
    filing("10-K", "2026-12-15", "0000000001-26-000005"),
  ], "aapl", "0000320193", { now: NOW });
  assert.deepEqual(alerts.map((a) => a.form), ["8-K", "10-Q", "10-K"]);
  assert.equal(alerts[0].ticker, "AAPL");
  assert.ok(alerts[0].url.includes("Archives/edgar/data/320193/"));
});

test("extractAlerts drops filings outside the 90-day window and future dates", () => {
  const alerts = extractAlerts([
    filing("8-K", "2026-09-19", "0000000001-26-000010"), // 90 days before NOW — boundary, kept
    filing("8-K", "2026-09-18", "0000000001-26-000011"), // 91 days — dropped
    filing("8-K", "2026-12-19", "0000000001-26-000012"), // future — dropped
  ], "AAPL", "0000320193", { now: NOW });
  assert.deepEqual(alerts.map((a) => a.accessionNumber), ["0000000001-26-000010"]);
});

test("fetchAlerts is newest first across holdings", async () => {
  const res = await fetchAlerts([{ ticker: "AAPL" }, { ticker: "MSFT" }], depsFor({
    "0000320193": [filing("8-K", "2026-12-10", "0000320193-26-000100")],
    "0000789019": [filing("10-Q", "2026-12-15", "0000789019-26-000200")],
  }));
  assert.equal(res.ok, true);
  assert.deepEqual(res.alerts.map((a) => a.ticker), ["MSFT", "AAPL"]);
  assert.deepEqual(res.skipped, []);
});

test("fetchAlerts skips holdings with no CIK", async () => {
  const res = await fetchAlerts([{ ticker: "SPYM" }, { ticker: "AAPL" }], depsFor({
    "0000320193": [filing("8-K", "2026-12-17", "0000320193-26-000001")],
  }));
  assert.deepEqual(res.skipped, ["SPYM"]);
  assert.equal(res.alerts.length, 1);
});

test("fetchAlerts caps the combined list at 20", async () => {
  const many = Array.from({ length: 25 }, (_, i) => filing("8-K", `2026-12-${String(18 - (i % 18)).padStart(2, "0")}`, `0000320193-26-${String(i).padStart(6, "0")}`));
  const res = await fetchAlerts([{ ticker: "AAPL" }], depsFor({ "0000320193": many }));
  assert.equal(res.alerts.length, 20);
});

test("newSinceLastCheck returns all on first check, none on second, new ones later", async () => {
  const storage = fakeStorage();
  const alerts = [
    { ticker: "AAPL", form: "8-K", filingDate: "2026-12-17", accessionNumber: "0000320193-26-000001", url: "u1" },
    { ticker: "AAPL", form: "10-Q", filingDate: "2026-12-10", accessionNumber: "0000320193-26-000002", url: "u2" },
  ];
  assert.deepEqual(await newSinceLastCheck(alerts, { storage }), alerts);
  assert.deepEqual(await newSinceLastCheck(alerts, { storage }), []);
  const newer = [{ ticker: "AAPL", form: "8-K", filingDate: "2026-12-18", accessionNumber: "0000320193-26-000003", url: "u3" }, ...alerts];
  assert.deepEqual(await newSinceLastCheck(newer, { storage }), [newer[0]]);
  assert.deepEqual(await newSinceLastCheck(newer, { storage }), []);
});
