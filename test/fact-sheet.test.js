import { test } from "node:test";
import assert from "node:assert/strict";
import { buildFactSheet, factSheetNumbers, factSheetPaths } from "../src/lib/fact-sheet.js";
import { buildTestFactSheet } from "./factories.js";

test("rounds percent and ratio to one decimal, EPS keeps two", () => {
  const sheet = buildTestFactSheet();
  assert.equal(sheet.metrics.revenue_growth_yoy.value, 6.1);
  assert.equal(sheet.metrics.eps_diluted.value, 6.75);
  assert.equal(sheet.metrics.debt_to_equity.value, 0.5);
  assert.equal(sheet.metrics.free_cash_flow.value, 75800000000);
  assert.equal(sheet.metrics.free_cash_flow.unit, "usd");
});

test("unavailable and non-finite metrics are omitted, never NaN", () => {
  const sheet = buildFactSheet({
    ticker: "X",
    metrics: {
      revenue_growth_yoy: { value: null, unit: "percent" },
      net_margin: { value: 24.3, available: false, unit: "percent" },
      operating_margin: { value: Number.NaN, unit: "percent" },
    },
    dcf: { fairValue: Number.POSITIVE_INFINITY },
    technicals: { rsi: "high" },
  });
  assert.equal("metrics" in sheet, false);
  assert.equal("dcf" in sheet, false);
  assert.equal("technicals" in sheet, false);
});

test("fingerprint is stable across key order and changes with values", () => {
  const a = buildTestFactSheet();
  const b = buildFactSheet({
    returns: { worstMonth: { meanPct: -1.1, month: "Feb" }, bestMonth: { meanPct: 1.4, month: "Nov" }, threeYearCagrPct: 9.8, oneYearPct: 18.2 },
    technicals: { rangePositionPct: 62, aboveMa200: true, aboveMa50: true, rsi: 58.4 },
    dcf: { scenarios: { bull: { marginOfSafetyPct: 21.3, fairValue: 260.1 }, base: { marginOfSafetyPct: 11.8, fairValue: 214.5 }, bear: { marginOfSafetyPct: -7.3, fairValue: 175.4 } }, marginOfSafetyPct: 11.8, price: 189.2, fairValue: 214.5 },
    health: { criteria: [{ passed: true, actual: 24.3, threshold: "> 0%", name: "Net margin" }, { passed: true, actual: 0.5, threshold: "< 1", name: "Debt to equity" }], label: "healthy", total: 6, score: 5 },
    metrics: {
      debt_to_equity: { unit: "ratio", value: 0.5 },
      free_cash_flow: { unit: "usd", value: 75800000000 },
      eps_diluted: { unit: "usd", value: 6.75 },
      operating_margin: { unit: "percent", value: 25 },
      net_margin: { unit: "percent", value: 24.3 },
      revenue_growth_yoy: { unit: "percent", value: 6.14 },
    },
    fiscalYear: 2024,
    name: "Acme Corp",
    ticker: "acme",
  });
  assert.equal(a.fingerprint, b.fingerprint);
  const changed = buildFactSheet({ ticker: "ACME", metrics: { revenue_growth_yoy: { value: 7.1, unit: "percent" } } });
  assert.notEqual(changed.fingerprint, a.fingerprint);
});

test("factSheetNumbers excludes the fingerprint and factSheetPaths exposes dotted paths", () => {
  const sheet = buildTestFactSheet();
  const numbers = factSheetNumbers(sheet);
  assert.ok(numbers.includes(6.1) && numbers.includes(214.5));
  assert.ok(!numbers.includes(Number(sheet.fingerprint, 16)));
  const paths = factSheetPaths(sheet);
  assert.equal(paths.get("metrics.revenue_growth_yoy"), 6.1);
  assert.equal(paths.get("dcf.scenarios.bear.fairValue"), 175.4);
  assert.equal(paths.get("returns.bestMonth.meanPct"), 1.4);
  assert.equal(paths.get("health.criteria.0.actual"), 24.3);
});

test("missing ticker returns null", () => {
  assert.equal(buildFactSheet({ metrics: {} }), null);
  assert.equal(buildFactSheet({ ticker: "  " }), null);
});
