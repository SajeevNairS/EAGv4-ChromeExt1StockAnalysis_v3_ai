import { test } from "node:test";
import assert from "node:assert/strict";
import { createTrace } from "../src/agent/trace.js";
import { analysisContextLine, buildAgentMessages, getAgentSystemPrompt } from "../src/agent/prompt.js";

test("trace: a step renders thought, args and result in order", () => {
  const trace = createTrace("What is NVDA's revenue growth?");
  trace.add({ index: 1, thought: "Resolve the ticker first", tool: "resolve_ticker", args: { ticker: "NVDA" }, result: { cik: "0001045815", name: "NVIDIA Corporation" }, error: null });
  const md = trace.toMarkdown();
  assert.match(md, /# Agent trace/);
  assert.match(md, /Question: What is NVDA's revenue growth\?/);
  assert.match(md, /## Step 1 — resolve_ticker/);
  assert.match(md, /\*Resolve the ticker first\*/);
  assert.match(md, /"ticker": "NVDA"/);
  assert.match(md, /"cik": "0001045815"/);
  assert.ok(md.indexOf("Args:") < md.indexOf("Result:"));
});

test("trace: an error step renders an error block, and finalize appends the answer", () => {
  const trace = createTrace("Compare NVDA and AMD");
  trace.add({ index: 1, thought: "Try AMD", tool: "resolve_ticker", args: { ticker: "AMD" }, result: null, error: "No company named 'AMD' was found" });
  trace.finalize("NVDA has the stronger margin profile.");
  const md = trace.toMarkdown();
  assert.match(md, /Error:/);
  assert.match(md, /No company named 'AMD' was found/);
  assert.match(md, /## Final answer/);
  assert.match(md, /NVDA has the stronger margin profile\./);
});

test("trace: an empty trace renders the header without throwing", () => {
  const md = createTrace("Hello").toMarkdown();
  assert.match(md, /# Agent trace/);
  assert.match(md, /\(No steps yet\.\)/);
});

test("prompt: system prompt lists all twelve tools and the no-estimates rule", () => {
  const prompt = getAgentSystemPrompt();
  for (const name of ["resolve_ticker", "get_fundamentals", "get_price_history", "run_dcf", "compare_peers", "get_portfolio", "get_watchlist", "get_technicals", "get_seasonality", "get_recent_filings", "get_market_movers", "get_dcf_sensitivity"]) {
    assert.match(prompt, new RegExp(name));
  }
  assert.match(prompt, /exactly one of "action", "final" or "clarify"/);
  assert.match(prompt, /Never estimate/);
  assert.match(prompt, /Example action reply/);
  assert.match(prompt, /Example final reply/);
  assert.match(prompt, /clarify/);
  assert.match(prompt, /priceOnly: true/);
  assert.match(prompt, /do not invent it/);
});

test("trace: a clarify step renders the question and the user's answers", () => {
  const trace = createTrace("Run a DCF on NVDA");
  trace.add({ index: 1, thought: "I need the growth assumption first", tool: "clarify", args: { question: "What growth rate should I assume?", fields: [{ name: "growth", label: "Annual growth rate", type: "percent" }] }, result: { answers: { growth: 8 } }, error: null });
  const md = trace.toMarkdown();
  assert.match(md, /## Step 1 — clarify/);
  assert.match(md, /What growth rate should I assume\?/);
  assert.match(md, /"growth": 8/);
});

test("prompt: buildAgentMessages seeds system then the user question", () => {
  const messages = buildAgentMessages("Compare NVDA and AMD");
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, "system");
  assert.equal(messages[1].role, "user");
  assert.equal(messages[1].content, "Compare NVDA and AMD");
});

test("prompt: a loaded analysis is offered as the default company", () => {
  const messages = buildAgentMessages("How is it doing?", { ticker: "nvda", name: "NVIDIA Corporation" });
  assert.match(messages[0].content, /Current analysis loaded in the dashboard: NVDA \(NVIDIA Corporation\)/);
  assert.match(messages[0].content, /If the question does not name a company or ticker, answer about this company/);
  assert.match(messages[0].content, /start by resolving NVDA/);
  assert.match(messages[0].content, /If the question does name a different company or ticker, use that one instead/);
  // The question itself is left untouched.
  assert.equal(messages[1].content, "How is it doing?");
});

test("prompt: no context line without a ticker, and a name is optional", () => {
  assert.equal(analysisContextLine(), null);
  assert.equal(analysisContextLine({}), null);
  assert.equal(analysisContextLine({ ticker: "  " }), null);
  assert.doesNotMatch(buildAgentMessages("Hi")[0].content, /Current analysis loaded/);
  assert.match(analysisContextLine({ ticker: "SPY" }), /Current analysis loaded in the dashboard: SPY\./);
  assert.match(analysisContextLine({ ticker: "AAPL", name: "AAPL" }), /: AAPL\./);
});
