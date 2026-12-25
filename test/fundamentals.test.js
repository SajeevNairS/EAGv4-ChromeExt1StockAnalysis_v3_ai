import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchMetric, assembleFundamentals, METRIC_TAGS } from "../src/sources/fundamentals.js";

const annual = (fy, val) => [{ start: `${fy - 1}-10-01`, end: `${fy}-09-30`, val, fy, fp: "FY", form: "10-K", filed: `${fy}-11-01`, accn: "x" }];
const fakeConcept = (byTag) => async (_cik, tag) => ({ ok: true, entries: byTag[tag] ?? [] });

test("METRIC_TAGS matches the spec exactly", () => {
  assert.deepEqual(METRIC_TAGS.revenue, ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet"]);
  assert.deepEqual(METRIC_TAGS.shares, ["WeightedAverageNumberOfDilutedSharesOutstanding", "CommonStockSharesOutstanding"]);
  assert.equal(Object.keys(METRIC_TAGS).length, 10);
});
test("first tag hit wins", async () => {
  const r = await fetchMetric("320193", "revenue", { fetchConcept: fakeConcept({ RevenueFromContractWithCustomerExcludingAssessedTax: annual(2024, 391), Revenues: annual(2024, 999) }) });
  assert.equal(r.available, true);
  assert.equal(r.tag, "RevenueFromContractWithCustomerExcludingAssessedTax");
  assert.equal(r.series[0].val, 391);
});
test("second tag wins when first returns empty", async () => {
  const r = await fetchMetric("320193", "revenue", { fetchConcept: fakeConcept({ Revenues: annual(2024, 391) }) });
  assert.equal(r.available, true);
  assert.equal(r.tag, "Revenues");
  assert.deepEqual(r.tried, ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues"]);
});
test("all tags missing: available false with full tried list", async () => {
  const r = await fetchMetric("320193", "revenue", { fetchConcept: fakeConcept({}) });
  assert.equal(r.available, false);
  assert.deepEqual(r.series, []);
  assert.equal(r.tag, null);
  assert.deepEqual(r.tried, METRIC_TAGS.revenue);
});
test("missing metric never produces a zero value", async () => {
  const r = await fetchMetric("320193", "capex", { fetchConcept: fakeConcept({}) });
  assert.equal(r.available, false);
  assert.ok(!r.series.some((e) => e.val === 0));
});
test("quarterly-only data does not count as a hit", async () => {
  const quarterly = [{ start: "2024-07-01", end: "2024-09-30", val: 97, fy: 2024, fp: "Q3", form: "10-Q", filed: "2024-11-01", accn: "x" }];
  const r = await fetchMetric("320193", "revenue", { fetchConcept: fakeConcept({ RevenueFromContractWithCustomerExcludingAssessedTax: quarterly, Revenues: annual(2024, 391) }) });
  assert.equal(r.tag, "Revenues");
});
test("unknown metric returns unavailable with empty tried", async () => {
  const r = await fetchMetric("320193", "nope", { fetchConcept: fakeConcept({}) });
  assert.equal(r.available, false);
  assert.deepEqual(r.tried, []);
});
test("network failure on one tag falls through to next", async () => {
  const fetchConcept = async (_c, tag) => (tag === "RevenueFromContractWithCustomerExcludingAssessedTax" ? { ok: false, reason: "network_error" } : { ok: true, entries: annual(2024, 391) });
  const r = await fetchMetric("320193", "revenue", { fetchConcept });
  assert.equal(r.tag, "Revenues");
});
test("assembleFundamentals covers all ten metrics and latestFy", async () => {
  const byTag = {};
  for (const chain of Object.values(METRIC_TAGS)) byTag[chain[0]] = annual(2024, 100);
  const r = await assembleFundamentals("320193", { fetchConcept: fakeConcept(byTag) });
  assert.equal(r.ok, true);
  assert.equal(Object.keys(r.metrics).length, 10);
  assert.equal(r.latestFy, 2024);
  assert.ok(Object.values(r.metrics).every((m) => m.available));
});
test("assembleFundamentals with all tags missing marks each unavailable", async () => {
  const r = await assembleFundamentals("320193", { fetchConcept: fakeConcept({}) });
  assert.equal(r.ok, true);
  assert.equal(r.latestFy, null);
  assert.ok(Object.values(r.metrics).every((m) => !m.available && m.series.length === 0));
});
