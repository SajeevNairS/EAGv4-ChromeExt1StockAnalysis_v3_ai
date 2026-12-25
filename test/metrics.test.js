import { test } from "node:test";
import assert from "node:assert/strict";
import { computeMetrics, healthScore } from "../src/lib/metrics.js";

const S = (pairs) => pairs.map(([fy, val]) => ({ fy, val, end: `${fy}-09-30`, form: "10-K", tag: "test", filed: `${fy}-11-01` }));
function strongFundamentals() {
  return {
    latestFy: 2024,
    metrics: {
      revenue: { series: S([[2021, 200], [2022, 240], [2023, 280], [2024, 320]]) },
      net_income: { series: S([[2021, 30], [2022, 38], [2023, 44], [2024, 52]]) },
      operating_income: { series: S([[2021, 45], [2022, 55], [2023, 62], [2024, 80]]) },
      eps_diluted: { series: S([[2021, 2.0], [2022, 2.5], [2023, 2.8], [2024, 3.3]]) },
      operating_cash_flow: { series: S([[2024, 90]]) },
      capex: { series: S([[2024, 15]]) },
      cash: { series: S([[2024, 60]]) },
      debt: { series: S([[2024, 50]]) },
      equity: { series: S([[2024, 100]]) },
      shares: { series: S([[2024, 15.7e9]]) },
    },
  };
}

test("normal set: growth, margins, FCF, net debt computed", () => {
  const { metrics, latestFy } = computeMetrics(strongFundamentals());
  assert.equal(latestFy, 2024);
  assert.ok(Math.abs(metrics.revenue_growth_yoy.value - (40 / 280) * 100) < 1e-9);
  assert.ok(Math.abs(metrics.net_margin.value - (52 / 320) * 100) < 1e-9);
  assert.ok(Math.abs(metrics.operating_margin.value - 25) < 1e-9);
  assert.equal(metrics.free_cash_flow.value, 75);
  assert.equal(metrics.net_debt.value, -10);
  assert.equal(metrics.debt_to_equity.value, 0.5);
  assert.equal(metrics.eps_diluted.value, 3.3);
});
test("zero prior-year revenue gives unavailable, not Infinity", () => {
  const f = strongFundamentals();
  f.metrics.revenue.series = [{ fy: 2023, val: 0 }, { fy: 2024, val: 320 }];
  const { metrics } = computeMetrics(f);
  assert.equal(metrics.revenue_growth_yoy.available, false);
  assert.equal(metrics.revenue_growth_yoy.value, null);
});
test("negative free cash flow is reported as a negative value", () => {
  const f = strongFundamentals();
  f.metrics.capex.series = [{ fy: 2024, val: 100 }];
  const { metrics } = computeMetrics(f);
  assert.equal(metrics.free_cash_flow.value, -10);
  assert.ok(metrics.free_cash_flow.available);
});
test("3-year CAGR uses values three years apart", () => {
  const { metrics } = computeMetrics(strongFundamentals());
  assert.ok(Math.abs(metrics.revenue_cagr_3y.value - ((320 / 200) ** (1 / 3) - 1) * 100) < 1e-9);
});
test("missing metric propagates as unavailable, never NaN", () => {
  const { metrics } = computeMetrics({ latestFy: 2024, metrics: { revenue: { series: [{ fy: 2024, val: 320 }] } } });
  for (const m of Object.values(metrics)) {
    assert.ok(!(typeof m.value === "number" && !Number.isFinite(m.value)), "no NaN/Infinity anywhere");
  }
  assert.equal(metrics.net_margin.available, false);
  assert.equal(metrics.free_cash_flow.available, false);
});
test("health score of 6 for a strong company", () => {
  const health = healthScore(computeMetrics(strongFundamentals()));
  assert.equal(health.score, 6);
  assert.equal(health.total, 6);
  assert.equal(health.label, "healthy");
});
test("healthScore also accepts raw fundamentals instead of reporting 0/6", () => {
  // Regression: dashboard once passed raw SEC fundamentals (series, not
  // computed metrics), so every criterion missed and scored 0/6.
  const health = healthScore(strongFundamentals());
  assert.equal(health.score, 6);
  assert.equal(health.label, "healthy");
  assert.ok(health.criteria.every((c) => c.passed && Number.isFinite(c.actual)));
});
test("health score of 2 for a weak company", () => {
  const f = strongFundamentals();
  f.metrics.revenue.series = [{ fy: 2023, val: 320 }, { fy: 2024, val: 330 }];
  f.metrics.net_income.series = [{ fy: 2023, val: 52 }, { fy: 2024, val: 40 }];
  f.metrics.operating_income.series = [{ fy: 2023, val: 62 }, { fy: 2024, val: 20 }];
  f.metrics.capex.series = [{ fy: 2024, val: 100 }];
  f.metrics.debt.series = [{ fy: 2024, val: 200 }];
  const health = healthScore(computeMetrics(f));
  assert.equal(health.score, 2);
  assert.equal(health.label, "weak");
});
test("every criterion appears with its threshold and actual", () => {
  const health = healthScore(computeMetrics(strongFundamentals()));
  assert.equal(health.criteria.length, 6);
  for (const c of health.criteria) {
    assert.equal(typeof c.name, "string");
    assert.equal(typeof c.threshold, "string");
    assert.equal(typeof c.passed, "boolean");
    assert.ok("actual" in c);
  }
});
test("chart series are arrays of {fy, value}", () => {
  const { series } = computeMetrics(strongFundamentals());
  assert.deepEqual(series.revenue_series.map((p) => p.fy), [2021, 2022, 2023, 2024]);
  assert.equal(series.eps_series[3].value, 3.3);
});
