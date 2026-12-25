import { test } from "node:test";
import assert from "node:assert/strict";
import { runDCF, scenarioInputs, marginOfSafety, sensitivityMatrix, SCENARIO_ADJUSTMENTS } from "../src/lib/dcf.js";

const base = { fcfBase: 100, shares: 10, netDebt: 0, growthYears1to5: 0.1, growthYears6to10: 0.05, terminalGrowth: 0.03, discountRate: 0.1 };

test("hand-checked simple case: constant growth reduces to single-stage model", () => {
  // growth == terminal growth == 5%: FCF1 = 105, value = 105 / (0.1 - 0.05) = 2100
  const r = runDCF({ ...base, growthYears1to5: 0.05, growthYears6to10: 0.05, terminalGrowth: 0.05 });
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.fairValue - 210) < 1e-6, `got ${r.fairValue}`);
  assert.ok(Math.abs(r.enterpriseValue - 2100) < 1e-6);
});
test("discount rate equal to terminal growth is refused with exact reason", () => {
  const r = runDCF({ ...base, discountRate: 0.03, terminalGrowth: 0.03 });
  assert.deepEqual(r, { ok: false, reason: "discount_rate_must_exceed_terminal_growth" });
});
test("discount rate below terminal growth is refused", () => {
  assert.equal(runDCF({ ...base, discountRate: 0.02 }).reason, "discount_rate_must_exceed_terminal_growth");
});
test("zero shares refused", () => {
  assert.equal(runDCF({ ...base, shares: 0 }).reason, "shares_must_be_positive");
  assert.equal(runDCF({ ...base, shares: -5 }).reason, "shares_must_be_positive");
});
test("non-finite input refused as invalid_input", () => {
  assert.equal(runDCF({ ...base, fcfBase: NaN }).reason, "invalid_input");
  assert.equal(runDCF({ ...base, discountRate: Infinity }).reason, "invalid_input");
  assert.equal(runDCF(null).reason, "invalid_input");
});
test("net debt reduces equity value", () => {
  const withDebt = runDCF({ ...base, netDebt: 200 });
  const noDebt = runDCF({ ...base, netDebt: 0 });
  assert.equal(withDebt.enterpriseValue, noDebt.enterpriseValue);
  assert.equal(withDebt.equityValue, noDebt.equityValue - 200);
  assert.equal(withDebt.fairValue, noDebt.fairValue - 20);
});
test("negative FCF still computes but warns", () => {
  const r = runDCF({ ...base, fcfBase: -10 });
  assert.equal(r.ok, true);
  assert.ok(r.warnings.some((w) => w.includes("negative_base_fcf")));
});
test("scenario adjustments are named constants", () => {
  assert.equal(SCENARIO_ADJUSTMENTS.bear.growthDelta, -0.03);
  assert.equal(SCENARIO_ADJUSTMENTS.bull.growthDelta, 0.03);
  assert.equal(SCENARIO_ADJUSTMENTS.bear.discountDelta, 0.02);
  assert.equal(SCENARIO_ADJUSTMENTS.bull.discountDelta, -0.02);
});
test("bear produces lower fair value than bull", () => {
  const bear = runDCF(scenarioInputs(base, "bear"));
  const bull = runDCF(scenarioInputs(base, "bull"));
  const mid = runDCF(scenarioInputs(base, "base"));
  assert.ok(bear.fairValue < mid.fairValue);
  assert.ok(bull.fairValue > mid.fairValue);
  assert.equal(mid.fairValue, runDCF(base).fairValue);
});
test("sensitivityMatrix 5x5 produces 25 cells", () => {
  const m = sensitivityMatrix(base, [0.08, 0.09, 0.1, 0.11, 0.12], [0.02, 0.04, 0.06, 0.08, 0.1]);
  assert.equal(m.length, 5);
  assert.ok(m.every((row) => row.length === 5));
  const flat = m.flat();
  assert.equal(flat.length, 25);
  assert.ok(flat.every((c) => c && Number.isFinite(c.fairValue)));
});
test("sensitivityMatrix skips invalid cells (discount <= terminal growth)", () => {
  const m = sensitivityMatrix(base, [0.03, 0.1], [0.05]);
  assert.equal(m[0][0], null);
  assert.ok(m[1][0]);
});
test("margin of safety labels at boundaries", () => {
  assert.equal(marginOfSafety(200, 150).label, "undervalued"); // +25%
  assert.equal(marginOfSafety(200, 159).label, "undervalued"); // +20.5%
  assert.equal(marginOfSafety(200, 160).label, "fair"); // exactly +20%
  assert.equal(marginOfSafety(200, 222).label, "overvalued"); // -11%
});
test("margin of safety overvalued below -10", () => {
  assert.equal(marginOfSafety(200, 230).label, "overvalued");
  assert.equal(marginOfSafety(200, 220).label, "fair"); // -10% boundary is fair
});
test("margin of safety unavailable for bad inputs", () => {
  assert.equal(marginOfSafety(null, 100).available, false);
  assert.equal(marginOfSafety(200, 0).available, false);
});
test("schedule has 10 explicit years", () => {
  const r = runDCF(base);
  assert.equal(r.schedule.length, 10);
  assert.equal(r.schedule[0].year, 1);
  assert.equal(r.schedule[9].year, 10);
});
