import { test } from "node:test";
import assert from "node:assert/strict";
import { growthVsValuation, GROWTH_VALUATION_THRESHOLD_PP } from "../src/lib/valuation.js";

test("overvalued when price CAGR exceeds EPS CAGR by more than 10 points", () => {
  const r = growthVsValuation({ priceCagr: 24.1, epsCagr: 9.3 });
  assert.equal(r.label, "overvalued");
  assert.match(r.rule, /24\.1%/);
  assert.match(r.rule, /9\.3%/);
  assert.match(r.rule, /14\.8/);
});
test("catching_up when earnings exceed price by more than 10 points", () => {
  assert.equal(growthVsValuation({ priceCagr: 5, epsCagr: 18 }).label, "catching_up");
});
test("fairly_valued within 10 points", () => {
  assert.equal(growthVsValuation({ priceCagr: 12, epsCagr: 9 }).label, "fairly_valued");
  assert.equal(growthVsValuation({ priceCagr: 9, epsCagr: 12 }).label, "fairly_valued");
});
test("exactly 10 points apart is fairly_valued", () => {
  assert.equal(growthVsValuation({ priceCagr: 19, epsCagr: 9 }).label, "fairly_valued");
});
test("undervalued when price falls while earnings grow", () => {
  assert.equal(growthVsValuation({ priceCagr: -5, epsCagr: 8 }).label, "undervalued");
});
test("unavailable CAGR returns available false", () => {
  const r = growthVsValuation({ priceCagr: null, epsCagr: 9 });
  assert.equal(r.available, false);
  assert.equal(r.label, "unavailable");
  assert.equal(growthVsValuation({ priceCagr: 10 }).available, false);
});
test("threshold constant is 10", () => {
  assert.equal(GROWTH_VALUATION_THRESHOLD_PP, 10);
});
test("rule string is present for every label", () => {
  for (const input of [{ priceCagr: 30, epsCagr: 5 }, { priceCagr: 5, epsCagr: 30 }, { priceCagr: 10, epsCagr: 10 }, { priceCagr: -2, epsCagr: 4 }]) {
    const r = growthVsValuation(input);
    assert.ok(r.rule.length > 10, `rule missing for ${JSON.stringify(input)}`);
  }
});
