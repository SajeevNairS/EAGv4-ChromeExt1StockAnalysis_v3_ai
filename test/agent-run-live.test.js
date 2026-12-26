import { test } from "node:test";
import assert from "node:assert/strict";
import { runLive } from "../src/agent/run-live.js";

const action = (tool, args) => JSON.stringify({ thought: "Next step", action: { tool, args } });
const final = (text) => JSON.stringify({ thought: "I have enough evidence", final: text });

test("runLive: no configured model returns no_model without touching tools", async () => {
  const result = await runLive({ question: "How is NVDA?" });
  assert.equal(result.stopped, "no_model");
  assert.equal(result.final, null);
  assert.match(result.error, /No local model configured/);
});

test("runLive: with a model it delegates to the loop with real-shaped results", async () => {
  const replies = [
    action("resolve_ticker", { ticker: "NVDA" }),
    final("NVDA is NVIDIA Corporation."),
  ];
  const result = await runLive({
    question: "Resolve NVDA",
    deps: {
      getModelConfig: async () => ({ baseUrl: "http://localhost:8000/v1/chat/completions", model: "muse-glimmer-1.5-30b", temperature: 0 }),
      makeTransport: () => async () => replies.shift(),
      buildToolDeps: async () => ({
        fetchTickerMap: async () => ({ ok: true, map: { NVDA: { cik: "1045815", name: "NVIDIA Corporation" } } }),
        fetchSubmissions: async () => ({ ok: true, data: { sic: "3674", sicDescription: "Semiconductors" } }),
        peerSets: {},
      }),
    },
  });
  assert.equal(result.stopped, "final");
  assert.equal(result.final, "NVDA is NVIDIA Corporation.");
  assert.equal(result.steps.length, 1);
  assert.equal(result.steps[0].result.cik, "0001045815");
});

test("runLive: the loaded analysis is forwarded as context", async () => {
  const seen = [];
  const result = await runLive({
    question: "How is it doing?",
    context: { ticker: "NVDA", name: "NVIDIA Corporation" },
    deps: {
      getModelConfig: async () => ({ baseUrl: "http://localhost:8000/v1/chat/completions", model: "muse-glimmer-1.5-30b", temperature: 0 }),
      makeTransport: () => async (messages) => { seen.push(messages); return final("NVDA is NVIDIA Corporation."); },
      buildToolDeps: async () => ({ peerSets: {} }),
    },
  });
  assert.equal(result.stopped, "final");
  assert.match(seen[0][0].content, /Current analysis loaded in the dashboard: NVDA \(NVIDIA Corporation\)/);
  assert.equal(seen[0][1].content, "How is it doing?");
});

test("runLive: a check warning is surfaced beside the answer after one repair", async () => {
  const replies = [final("NVDA revenue grew 42% last year."), final("NVDA revenue still grew 42% last year.")];
  const result = await runLive({
    question: "NVDA growth?",
    deps: {
      getModelConfig: async () => ({ baseUrl: "http://localhost:8000/v1/chat/completions", model: "muse-glimmer-1.5-30b", temperature: 0 }),
      makeTransport: () => async () => replies.shift(),
      buildToolDeps: async () => ({ peerSets: {} }),
    },
  });
  assert.equal(result.stopped, "final");
  assert.match(result.answerWarning, /42/);
  assert.equal(result.repairs, 1);
});

test("runLive: transport usage frames accumulate into result.usage", async () => {
  const replies = [
    action("resolve_ticker", { ticker: "NVDA" }),
    final("NVDA is NVIDIA Corporation."),
  ];
  const result = await runLive({
    question: "Resolve NVDA",
    deps: {
      getModelConfig: async () => ({ baseUrl: "http://localhost:8000/v1/chat/completions", model: "muse-glimmer-1.5-30b", temperature: 0 }),
      makeTransport: () => async (_messages, callbacks) => {
        callbacks?.onUsage?.({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 });
        return replies.shift();
      },
      buildToolDeps: async () => ({
        fetchTickerMap: async () => ({ ok: true, map: { NVDA: { cik: "1045815", name: "NVIDIA Corporation" } } }),
        fetchSubmissions: async () => ({ ok: true, data: { sic: "3674", sicDescription: "Semiconductors" } }),
        peerSets: {},
      }),
    },
  });
  assert.equal(result.stopped, "final");
  assert.deepEqual(result.usage, { calls: 2, promptTokens: 200, completionTokens: 40, totalTokens: 240, maxPromptTokens: 100 });
});

test("runLive: usage counts calls even when the server reports no usage frames", async () => {
  const result = await runLive({
    question: "Resolve NVDA",
    deps: {
      getModelConfig: async () => ({ baseUrl: "http://localhost:8000/v1/chat/completions", model: "muse-glimmer-1.5-30b", temperature: 0 }),
      makeTransport: () => async () => final("NVDA is NVIDIA Corporation."),
      buildToolDeps: async () => ({ peerSets: {} }),
    },
  });
  assert.equal(result.stopped, "final");
  assert.deepEqual(result.usage, { calls: 1, promptTokens: 0, completionTokens: 0, totalTokens: 0, maxPromptTokens: 0 });
});

test("runLive: onClarify is forwarded and the answers feed the next tool call", async () => {
  const replies = [
    JSON.stringify({ thought: "I need the growth assumption", clarify: { question: "What growth rate should I assume?", fields: [{ name: "growth", label: "Annual growth rate", type: "percent" }] } }),
    final("With 8% growth, the DCF says the share is worth 20.5."),
  ];
  const calls = [];
  let requestSeen = null;
  const result = await runLive({
    question: "Run a DCF on NVDA",
    onClarify: async (request) => {
      requestSeen = request;
      return { answers: { growth: 8 } };
    },
    deps: {
      getModelConfig: async () => ({ baseUrl: "http://localhost:8000/v1/chat/completions", model: "muse-glimmer-1.5-30b", temperature: 0 }),
      makeTransport: () => async (messages) => { calls.push(messages); return replies.shift(); },
      buildToolDeps: async () => ({ peerSets: {} }),
    },
  });
  assert.equal(result.stopped, "final");
  assert.equal(requestSeen.clarify.question, "What growth rate should I assume?");
  assert.equal(result.steps[0].tool, "clarify");
  assert.deepEqual(result.steps[0].result, { answers: { growth: 8 } });
  // The second model call saw the user's answers.
  assert.match(JSON.stringify(calls[1]), /User answers/);

test("runLive: getCurrentAnalysis is threaded into the tool deps", async () => {
  const replies = [
    action("get_current_analysis", {}),
    final("The current analysis carries a valuation."),
  ];
  const result = await runLive({
    question: "What does the current analysis show?",
    context: { ticker: "NVDA", name: "NVIDIA Corporation" },
    getCurrentAnalysis: async () => ({
      ticker: "NVDA", candles: [], fundamentals: null,
      dcfInputs: { fcfBase: 15e9, shares: 5e9, netDebt: 4e9, growthYears1to5: 0.08, growthYears6to10: 0.04, terminalGrowth: 0.03, discountRate: 0.10 },
      dcfSource: "tab",
    }),
    deps: {
      getModelConfig: async () => ({ baseUrl: "http://localhost:8000/v1/chat/completions", model: "muse-glimmer-1.5-30b", temperature: 0 }),
      makeTransport: () => async () => replies.shift(),
      buildToolDeps: async () => ({ peerSets: {} }),
    },
  });
  assert.equal(result.stopped, "final");
  assert.equal(result.steps.length, 1);
  assert.equal(result.steps[0].tool, "get_current_analysis");
  assert.equal(result.steps[0].result.valuation.source, "tab");
  assert.equal(result.steps[0].result.valuation.inputs.discountRatePct, 10);
});

});
