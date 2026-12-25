import { test } from "node:test";
import assert from "node:assert/strict";
import { checkAnswerNumbers } from "../src/agent/answer-check.js";

const steps = [
  { index: 1, tool: "get_fundamentals", result: { latestFy: 2024, metrics: { revenue_growth_yoy: 5.3, net_margin: 10, eps_diluted: 2 }, health: { score: 4, total: 6 } }, error: null },
  { index: 2, tool: "get_price_history", result: { latestClose: 465, yearlyReturns: [{ year: 2024, pct: 12.5 }] }, error: null },
];

test("answer-check: numbers from tool results pass, including a year", () => {
  const res = checkAnswerNumbers("In 2024 revenue grew 5.3% and the close was 465, a health score of 4 out of 6.", steps);
  assert.deepEqual(res, { ok: true, warning: null });
});

test("answer-check: nested result values are gathered", () => {
  const res = checkAnswerNumbers("The yearly return was 12.5%.", steps);
  assert.equal(res.ok, true);
});

test("answer-check: an invented figure warns with the exact wording", () => {
  const res = checkAnswerNumbers("Revenue grew 42% last year.", steps);
  assert.equal(res.ok, false);
  assert.equal(res.warning, "This answer contains figures we could not trace to a tool result: 42%. Treat them with caution.");
});

test("answer-check: a match at a different precision fails", () => {
  // The result has 5.3; inventing a different figure at finer precision
  // (5.31) does not trace to it.
  const res = checkAnswerNumbers("Revenue grew 5.31%.", steps);
  assert.equal(res.ok, false);
  assert.match(res.warning, /5\.31/);
  const exact = checkAnswerNumbers("Revenue grew 5.3%.", steps);
  assert.equal(exact.ok, true);
});

test("answer-check: failed steps contribute no numbers", () => {
  const res = checkAnswerNumbers("Revenue grew 5.3%.", [
    { index: 1, tool: "get_fundamentals", result: null, error: "No SEC fundamentals were returned" },
  ]);
  assert.equal(res.ok, false);
});
