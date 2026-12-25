import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReportMessages, buildScanMessages, REPORT_SYSTEM_PROMPT, SCAN_SYSTEM_PROMPT } from "../src/llm/prompts.js";
import { buildTestFactSheet } from "./factories.js";

test("report system prompt names every required key", () => {
  for (const key of ["executive_summary", "investment_thesis", "financial_performance", "balance_sheet_cash_flow", "valuation", "ownership_and_returns", "technical_position", "risks", "verdict", "confidence", "citations"]) {
    assert.ok(REPORT_SYSTEM_PROMPT.includes(key), key);
  }
  assert.match(REPORT_SYSTEM_PROMPT, /JSON only/);
  assert.match(REPORT_SYSTEM_PROMPT, /only numbers that appear in the fact sheet/i);
});

test("report messages put the system prompt first and the fact sheet in the user turn", () => {
  const messages = buildReportMessages(buildTestFactSheet());
  assert.equal(messages[0].role, "system");
  assert.equal(messages[0].content, REPORT_SYSTEM_PROMPT);
  assert.equal(messages[1].role, "user");
  assert.match(messages[1].content, /"ticker": "ACME"/);
});

test("scan messages carry the article text and URL", () => {
  const messages = buildScanMessages("Acme Corp said revenue rose sharply this quarter.", "https://example.com/a");
  assert.equal(messages[0].content, SCAN_SYSTEM_PROMPT);
  assert.match(messages[1].content, /https:\/\/example\.com\/a/);
  assert.match(messages[1].content, /revenue rose sharply/);
  assert.match(SCAN_SYSTEM_PROMPT, /exactly as it appears/);
});
