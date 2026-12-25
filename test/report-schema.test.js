import { test } from "node:test";
import assert from "node:assert/strict";
import { validateReport, buildReportRetryMessage, REPORT_SCHEMA } from "../src/llm/report-schema.js";
import { buildTestFactSheet, buildValidReport } from "./factories.js";

const sheet = buildTestFactSheet();

test("a valid report passes", () => {
  assert.deepEqual(validateReport(buildValidReport(), sheet), []);
});

test("schema requires all eleven keys and no extras", () => {
  assert.equal(REPORT_SCHEMA.required.length, 11);
  const report = buildValidReport();
  delete report.risks;
  report.extra = "nope";
  const errors = validateReport(report, sheet);
  assert.ok(errors.some((e) => e.startsWith("risks:")));
  assert.ok(errors.some((e) => e.startsWith("extra:")));
});

test("short prose and bad verdict/confidence are reported", () => {
  const report = buildValidReport();
  report.executive_summary = "Too short.";
  report.verdict = "moon";
  report.confidence = 1.5;
  const errors = validateReport(report, sheet);
  assert.ok(errors.some((e) => e.startsWith("executive_summary:")));
  assert.ok(errors.some((e) => e.startsWith("verdict:")));
  assert.ok(errors.some((e) => e.startsWith("confidence:")));
});

test("strong_buy with low confidence is inconsistent", () => {
  const report = buildValidReport();
  report.verdict = "strong_buy";
  report.confidence = 0.4;
  assert.ok(validateReport(report, sheet).some((e) => e.startsWith("confidence:")));
});

test("unknown citation path lists the valid keys", () => {
  const report = buildValidReport();
  report.citations = [{ metric: "revenue_growth", value: 6.1 }];
  const errors = validateReport(report, sheet);
  assert.ok(errors.some((e) => e.includes("revenue_growth") && e.includes("metrics.revenue_growth_yoy")));
});

test("citation value must match within 0.5%", () => {
  const report = buildValidReport();
  report.citations = [{ metric: "metrics.revenue_growth_yoy", value: 6.2 }];
  assert.ok(validateReport(report, sheet).some((e) => e.startsWith("citations[0]:")));
  report.citations = [{ metric: "metrics.revenue_growth_yoy", value: 6.12 }];
  assert.deepEqual(validateReport(report, sheet), []);
});

test("fabricated number in prose fails with a number-trace error quoting it", () => {
  const report = buildValidReport();
  report.financial_performance = `${report.financial_performance} Versus 3% last year, the company also said it would grow by 99% next year.`;
  const errors = validateReport(report, sheet);
  assert.ok(errors.some((e) => e.startsWith("financial_performance:") && e.includes('"3%"')));
  assert.ok(errors.some((e) => e.includes('"99%"')));
});

test("every problem is reported, not just the first", () => {
  const report = buildValidReport();
  report.verdict = "moon";
  report.citations = [];
  report.valuation = "short";
  assert.ok(validateReport(report, sheet).length >= 3);
});

test("non-object replies are rejected", () => {
  assert.equal(validateReport("nope", sheet).length, 1);
  assert.equal(validateReport(null, sheet).length, 1);
});

test("buildReportRetryMessage lists every error", () => {
  const message = buildReportRetryMessage(['a: first problem', 'b: second problem']);
  assert.match(message, /first problem/);
  assert.match(message, /second problem/);
  assert.match(message, /JSON only/);
});
