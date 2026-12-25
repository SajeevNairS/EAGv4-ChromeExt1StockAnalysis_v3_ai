import { test } from "node:test";
import assert from "node:assert/strict";
import { annualEntries, buildAnnualSeries, latestFor, rangeFor } from "../src/lib/series.js";

const entry = (fy, val, filed, fp = "FY", extra = {}) => ({ start: `${fy - 1}-09-28`, end: `${fy}-09-28`, val, fy, fp, form: "10-K", filed, accn: "x", ...extra });

test("duplicate fiscal year resolves to later filed date", () => {
  const out = annualEntries([entry(2023, 100, "2023-11-01"), entry(2023, 105, "2024-02-01")]);
  assert.equal(out.length, 1);
  assert.equal(out[0].val, 105);
});
test("quarterly entries are excluded", () => {
  const out = annualEntries([entry(2023, 100, "2023-11-01"), entry(2023, 25, "2023-08-01", "Q3")]);
  assert.equal(out.length, 1);
  assert.equal(out[0].val, 100);
});
test("results sorted by fiscal year ascending", () => {
  const out = annualEntries([entry(2024, 3, "2024-11-01"), entry(2022, 1, "2022-11-01"), entry(2023, 2, "2023-11-01")]);
  assert.deepEqual(out.map((e) => e.fy), [2022, 2023, 2024]);
});
test("year-spanning period without FY flag is kept", () => {
  const out = annualEntries([{ start: "2022-10-01", end: "2023-09-30", val: 9, fy: 2023, fp: "FY", form: "10-K", filed: "2023-11-01" }]);
  assert.equal(out.length, 1);
});
test("latestFor returns the entry or null", () => {
  const entries = annualEntries([entry(2022, 1, "2022-11-01"), entry(2023, 2, "2023-11-01")]);
  assert.equal(latestFor(entries, 2023).val, 2);
  assert.equal(latestFor(entries, 2024), null);
});
test("rangeFor is inclusive", () => {
  const entries = annualEntries([2021, 2022, 2023, 2024].map((fy) => entry(fy, fy, `${fy}-11-01`)));
  assert.deepEqual(rangeFor(entries, 2022, 2023).map((e) => e.fy), [2022, 2023]);
});
test("non-finite values are dropped", () => {
  assert.equal(annualEntries([entry(2023, NaN, "2023-11-01")]).length, 0);
});
test("empty and non-array inputs return empty arrays", () => {
  assert.deepEqual(annualEntries([]), []);
  assert.deepEqual(annualEntries(null), []);
  assert.deepEqual(latestFor(null, 2023), null);
});
test("buildAnnualSeries extracts USD units and tags entries", () => {
  const json = { tag: "NetIncomeLoss", units: { USD: [entry(2023, 97, "2023-11-01"), entry(2023, 24, "2023-08-01", "Q3")] } };
  const out = buildAnnualSeries(json);
  assert.equal(out.length, 1);
  assert.equal(out[0].tag, "NetIncomeLoss");
  assert.equal(out[0].val, 97);
});
test("buildAnnualSeries handles non-object input", () => {
  assert.deepEqual(buildAnnualSeries(null), []);
  assert.deepEqual(buildAnnualSeries("nope"), []);
});
