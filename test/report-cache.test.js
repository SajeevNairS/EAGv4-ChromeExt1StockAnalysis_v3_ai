import { test } from "node:test";
import assert from "node:assert/strict";
import { getReport, getReportEntry, setReport, REPORT_TTL_MS } from "../src/sources/report-cache.js";
import { buildValidReport } from "./factories.js";

function fakeStorage() {
  const map = new Map();
  return {
    map,
    async get(keys) {
      if (keys === null || keys === undefined) return Object.fromEntries(map);
      if (Array.isArray(keys)) return Object.fromEntries(keys.filter((k) => map.has(k)).map((k) => [k, map.get(k)]));
      return map.has(keys) ? { [keys]: map.get(keys) } : {};
    },
    async set(obj) { for (const [k, v] of Object.entries(obj)) map.set(k, v); },
    async remove(keys) { for (const k of Array.isArray(keys) ? keys : [keys]) map.delete(k); },
    async clear() { map.clear(); },
  };
}

test("reports round-trip under ticker + fingerprint, TTL is 14 days", async () => {
  assert.equal(REPORT_TTL_MS, 14 * 24 * 60 * 60 * 1000);
  const storage = fakeStorage();
  const report = buildValidReport();
  await setReport("ACME", "abc123", report, { storage });
  assert.deepEqual(await getReport("ACME", "abc123", { storage }), report);
});

test("getReportEntry returns the report with its retention window", async () => {
  const storage = fakeStorage();
  const report = buildValidReport();
  await setReport("ACME", "abc123", report, { storage });
  const found = await getReportEntry("ACME", "abc123", { storage });
  assert.deepEqual(found.report, report);
  assert.ok(Number.isFinite(found.storedAt));
  assert.equal(found.expiresAt - found.storedAt, REPORT_TTL_MS);
  assert.equal(await getReportEntry("ACME", "missing", { storage }), null);
  // Past the 14-day history the analysis expires and is no longer shown.
  await storage.set({ "el:rep:ACME:abc123": { value: report, storedAt: Date.now() - 15 * 24 * 60 * 60 * 1000, expiresAt: Date.now() - 24 * 60 * 60 * 1000 } });
  assert.equal(await getReportEntry("ACME", "abc123", { storage }), null);
  assert.equal(await getReport("ACME", "abc123", { storage }), null);
});

test("a different fingerprint is a cache miss", async () => {
  const storage = fakeStorage();
  await setReport("ACME", "abc123", buildValidReport(), { storage });
  assert.equal(await getReport("ACME", "different", { storage }), null);
  assert.equal(await getReport("OTHER", "abc123", { storage }), null);
});
