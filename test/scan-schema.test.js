import { test } from "node:test";
import assert from "node:assert/strict";
import { validateScan, normaliseScan } from "../src/llm/scan-schema.js";
import { buildValidScan, SAMPLE_ARTICLE } from "./factories.js";

test("a valid scan passes", () => {
  assert.deepEqual(validateScan(buildValidScan(), SAMPLE_ARTICLE), []);
});

test("a quoted sentence that is not in the article fails", () => {
  const scan = buildValidScan();
  scan.companies[0].sentence = "Acme Corp said revenue fell sharply this quarter.";
  const errors = validateScan(scan, SAMPLE_ARTICLE);
  assert.ok(errors.includes("companies[0].sentence: quoted sentence does not appear in the article"));
});

test("sentence matching ignores case and extra whitespace", () => {
  const scan = buildValidScan();
  scan.companies[0].sentence = "  acme corp   said revenue rose sharply this quarter. ";
  assert.deepEqual(validateScan(scan, SAMPLE_ARTICLE), []);
});

test("lowercase tickers are normalised, not rejected", () => {
  const scan = buildValidScan();
  scan.companies[0].ticker = "aapl";
  assert.deepEqual(validateScan(scan, SAMPLE_ARTICLE), []);
  assert.equal(normaliseScan(scan).companies[0].ticker, "AAPL");
  assert.equal(normaliseScan(scan).companies[1].ticker, "unlisted");
  assert.equal(normaliseScan({ companies: [{ ticker: "UNLISTED" }] }).companies[0].ticker, "unlisted");
});

test("duplicate tickers and malformed tickers fail", () => {
  const scan = buildValidScan();
  scan.companies.push({ ...scan.companies[0] });
  assert.ok(validateScan(scan, SAMPLE_ARTICLE).some((e) => e.includes("duplicate ticker ACME")));
  const bad = buildValidScan();
  bad.companies[0].ticker = "TOOLONGTICKER";
  assert.ok(validateScan(bad, SAMPLE_ARTICLE).some((e) => e.includes(".ticker:")));
});

test("summary must be 60-400 characters and contain no digits", () => {
  const scan = buildValidScan();
  scan.summary = "Too short.";
  assert.ok(validateScan(scan, SAMPLE_ARTICLE).some((e) => e.startsWith("summary:")));
  scan.summary = `${"A story about the market. ".repeat(3)}Shares rose 3 percent yesterday.`;
  const errors = validateScan(scan, SAMPLE_ARTICLE);
  assert.ok(errors.includes("summary: must not contain digits; describe the story without figures"));
});

test("more than eight companies fails", () => {
  const scan = buildValidScan();
  for (let i = 0; i < 7; i += 1) scan.companies.push({ name: `Co ${i}`, ticker: `C${i}`, sentence: "Globex declined to comment on the report.", confidence: 0.5 });
  assert.ok(validateScan(scan, SAMPLE_ARTICLE).some((e) => e.startsWith("companies:")));
});
