import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePartialReport } from "../src/llm/partial-report.js";

test("empty and garbage input yield an empty preview, never throw", () => {
  for (const raw of ["", "not json", "  ", null, undefined, 42, '"just a string"']) {
    assert.deepEqual(parsePartialReport(raw), {
      fields: {}, verdict: undefined, confidence: undefined, citations: [],
    });
  }
});

test("complete sections, verdict, confidence and citations are extracted", () => {
  const raw = '{"executive_summary": "A solid company.", "verdict": "buy", "confidence": 0.62, '
    + '"citations": [{"metric": "metrics.net_margin", "value": 21.5}, {"metric": "metrics.revenue_growth_yoy", "value": 9.1}], "risks": "Watch debt."}';
  const preview = parsePartialReport(raw);
  assert.equal(preview.fields.executive_summary, "A solid company.");
  assert.equal(preview.fields.risks, "Watch debt.");
  assert.equal(preview.verdict, "buy");
  assert.equal(preview.confidence, 0.62);
  assert.deepEqual(preview.citations, [
    { metric: "metrics.net_margin", value: 21.5 },
    { metric: "metrics.revenue_growth_yoy", value: 9.1 },
  ]);
});

test("a half-streamed final string is dropped, earlier sections kept", () => {
  const raw = '{"executive_summary": "Done.", "risks": "Still coming in, cut off mid';
  const preview = parsePartialReport(raw);
  assert.equal(preview.fields.executive_summary, "Done.");
  assert.equal("risks" in preview.fields, false);
});

test("escaped quotes and newlines inside a string are decoded", () => {
  const raw = '{"executive_summary": "He said \\"buy\\" and\\nthen some.", "verdict": "hold"}';
  const preview = parsePartialReport(raw);
  assert.equal(preview.fields.executive_summary, 'He said "buy" and\nthen some.');
  assert.equal(preview.verdict, "hold");
});

test("a verdict still streaming is not reported", () => {
  const preview = parsePartialReport('{"verdict": "bu');
  assert.equal(preview.verdict, undefined);
});

test("confidence is only accepted once the number token is closed", () => {
  assert.equal(parsePartialReport('{"confidence": 0.').confidence, undefined);
  assert.equal(parsePartialReport('{"confidence": 0.7').confidence, undefined);
  assert.equal(parsePartialReport('{"confidence": 0.7,').confidence, 0.7);
  assert.equal(parsePartialReport('{"confidence": 0.7}').confidence, 0.7);
});

test("an incomplete trailing citation is dropped, complete ones kept", () => {
  const raw = '{"citations": [{"metric": "metrics.net_margin", "value": 21.5}, {"metric": "metrics.pe_ratio", "val';
  const preview = parsePartialReport(raw);
  assert.deepEqual(preview.citations, [{ metric: "metrics.net_margin", value: 21.5 }]);
});

test("braces inside prose do not break citation scanning", () => {
  const raw = '{"executive_summary": "A {bracketed} claim with a ] inside.", '
    + '"citations": [{"metric": "metrics.net_margin", "value": 21.5}]}';
  const preview = parsePartialReport(raw);
  assert.equal(preview.fields.executive_summary, "A {bracketed} claim with a ] inside.");
  assert.deepEqual(preview.citations, [{ metric: "metrics.net_margin", value: 21.5 }]);
});

test("markdown fences are tolerated", () => {
  const preview = parsePartialReport('```json\n{"verdict": "avoid", "confidence": 0.8}\n```');
  assert.equal(preview.verdict, "avoid");
  assert.equal(preview.confidence, 0.8);
});
