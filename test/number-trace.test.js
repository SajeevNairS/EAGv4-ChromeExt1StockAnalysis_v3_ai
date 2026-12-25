import { test } from "node:test";
import assert from "node:assert/strict";
import { extractNumbers, findUntracedNumbers, buildTraceError } from "../src/lib/number-trace.js";
import { buildTestFactSheet } from "./factories.js";

test("extractNumbers keeps percent tokens and ignores numbers inside words", () => {
  assert.deepEqual(extractNumbers("Growth of 6.1% in AAPL2 and x3y, price 189.2"), ["6.1%", "189.2"]);
});

test("period labels like 50-day are not figures", () => {
  assert.deepEqual(extractNumbers("Above the 50-day and 200-day averages, RSI 58.4"), ["58.4"]);
});

test("years between 1900 and 2100 always trace", () => {
  const sheet = buildTestFactSheet();
  assert.deepEqual(findUntracedNumbers("In 2025 the company reported results.", sheet), []);
  assert.deepEqual(findUntracedNumbers("In 1899 nothing happened.", sheet), ["1899"]);
});

test("a correctly rounded match traces, a fabricated figure does not", () => {
  const sheet = { metrics: { revenue_growth_yoy: { value: 6.14, unit: "percent" } } };
  assert.deepEqual(findUntracedNumbers("Revenue grew 6.1% year over year.", sheet), []);
  assert.deepEqual(findUntracedNumbers("Revenue grew 3% versus 3% last year.", sheet), ["3%", "3%"]);
});

test("supplied figures trace against a real fact sheet", () => {
  const sheet = buildTestFactSheet();
  assert.deepEqual(findUntracedNumbers("EPS was 6.75 and fair value 214.5.", sheet), []);
  assert.deepEqual(findUntracedNumbers("EPS was 7.25 and fair value 214.5.", sheet), ["7.25"]);
});

test("buildTraceError quotes the token and the first available metric", () => {
  const sheet = buildTestFactSheet();
  const message = buildTraceError(["3%"], sheet);
  assert.match(message, /number-trace: the figure "3%"/);
  assert.match(message, /revenue_growth_yoy = 6\.1/);
  assert.equal(buildTraceError([], sheet), null);
});
