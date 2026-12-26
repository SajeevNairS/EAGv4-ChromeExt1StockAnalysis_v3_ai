import { test } from "node:test";
import assert from "node:assert/strict";
import { runAgent } from "../src/agent/loop.js";

const action = (tool, args, thought = "Next step") => JSON.stringify({ thought, action: { tool, args } });
const final = (text) => JSON.stringify({ thought: "I have enough evidence", final: text });

function scriptedLlm(replies) {
  const queue = [...replies];
  const calls = [];
  const llm = async ({ messages }) => {
    calls.push(messages);
    if (queue.length === 0) throw new Error("llm called more than scripted");
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return { text: next };
  };
  llm.calls = calls;
  return llm;
}

function fakeTools(impls) {
  return async (name, args) => {
    const impl = impls[name];
    if (!impl) return { ok: false, error: `Unknown tool '${name}'.` };
    return impl(args);
  };
}

test("loop: two tool calls then a final answer, steps recorded", async () => {
  const seen = [];
  const llm = scriptedLlm([
    action("resolve_ticker", { ticker: "NVDA" }),
    action("get_fundamentals", { cik: "0001045815" }),
    final("NVDA's revenue growth is 5.3% and its health score is 4 of 6."),
  ]);
  const result = await runAgent({
    question: "How is NVDA doing?",
    llm,
    tools: fakeTools({
      resolve_ticker: async () => ({ ok: true, result: { cik: "0001045815" } }),
      get_fundamentals: async () => ({ ok: true, result: { metrics: { revenue_growth_yoy: 5.3 }, health: { score: 4, total: 6 } } }),
    }),
    onStep: (step) => seen.push(step),
  });
  assert.equal(result.stopped, "final");
  assert.match(result.final, /5\.3%/);
  assert.equal(result.steps.length, 2);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].tool, "resolve_ticker");
  assert.equal(seen[1].result.health.score, 4);
  // The second model call saw the first tool result.
  assert.match(JSON.stringify(llm.calls[1]), /0001045815/);
});

test("loop: an invalid reply is retried exactly once and can recover", async () => {
  const llm = scriptedLlm(["not json", action("resolve_ticker", { ticker: "NVDA" }), final("NVDA resolves to a CIK in the SEC list.")]);
  const result = await runAgent({
    question: "Resolve NVDA",
    llm,
    tools: fakeTools({ resolve_ticker: async () => ({ ok: true, result: { cik: "0001045815" } }) }),
  });
  assert.equal(result.stopped, "final");
  assert.equal(result.retries, 1);
  assert.equal(llm.calls.length, 3);
});

test("loop: two invalid replies stop with invalid_reply after one retry", async () => {
  const llm = scriptedLlm(["garbage", '{"thought": "hi"}']);
  const result = await runAgent({ question: "Resolve NVDA", llm, tools: fakeTools({}) });
  assert.equal(result.stopped, "invalid_reply");
  assert.equal(llm.calls.length, 2);
  assert.equal(result.final, null);
});

test("loop: a failed first tool call stops without another model call", async () => {
  const llm = scriptedLlm([action("resolve_ticker", { ticker: "ZZZZ" })]);
  const result = await runAgent({
    question: "Resolve ZZZZ",
    llm,
    tools: fakeTools({ resolve_ticker: async () => ({ ok: false, error: "No company named 'ZZZZ' was found" }) }),
  });
  assert.equal(result.stopped, "tool_failed");
  assert.match(result.error, /ZZZZ/);
  assert.equal(llm.calls.length, 1);
});

test("loop: a later tool failure is fed back and the model can recover", async () => {
  const llm = scriptedLlm([
    action("resolve_ticker", { ticker: "NVDA" }),
    action("get_fundamentals", { cik: "0001045815" }),
    final("NVDA's fundamentals were unavailable, so I can only report the CIK."),
  ]);
  const result = await runAgent({
    question: "How is NVDA doing?",
    llm,
    tools: fakeTools({
      resolve_ticker: async () => ({ ok: true, result: { cik: "0001045815" } }),
      get_fundamentals: async () => ({ ok: false, error: "No SEC fundamentals were returned" }),
    }),
  });
  assert.equal(result.stopped, "final");
  assert.equal(result.steps[1].error, "No SEC fundamentals were returned");
  assert.match(JSON.stringify(llm.calls[2]), /No SEC fundamentals were returned/);
});

test("loop: exhausting maxSteps stops with max_steps", async () => {
  const llm = scriptedLlm([
    action("resolve_ticker", { ticker: "NVDA" }),
    action("get_fundamentals", { cik: "0001045815" }),
    action("get_price_history", { ticker: "NVDA" }),
  ]);
  const result = await runAgent({
    question: "Keep going",
    llm,
    maxSteps: 2,
    tools: fakeTools({
      resolve_ticker: async () => ({ ok: true, result: { cik: "0001045815" } }),
      get_fundamentals: async () => ({ ok: true, result: {} }),
      get_price_history: async () => ({ ok: true, result: {} }),
    }),
  });
  assert.equal(result.stopped, "max_steps");
  assert.equal(result.steps.length, 2);
  assert.match(result.error, /Stopped after 2 steps/);
});

test("loop: a throwing llm stops with llm_error", async () => {
  const llm = scriptedLlm([new Error("connection refused")]);
  const result = await runAgent({ question: "Hi", llm, tools: fakeTools({}) });
  assert.equal(result.stopped, "llm_error");
  assert.equal(result.error, "connection refused");
});

test("loop: a failing checkAnswer keeps the answer but sets answerWarning", async () => {
  const llm = scriptedLlm([final("NVDA revenue grew by 42% last year.")]);
  const result = await runAgent({
    question: "NVDA growth?",
    llm,
    tools: fakeTools({}),
    checkAnswer: async () => ({ ok: false, warning: "This answer contains figures we could not trace to a tool result: 42. Treat them with caution." }),
  });
  assert.equal(result.stopped, "final");
  assert.match(result.answerWarning, /42/);
});

test("loop: context reaches the first model call as the default company", async () => {
  const llm = scriptedLlm([final("Resolved NVDA.")]);
  const result = await runAgent({
    question: "How is it doing?",
    llm,
    tools: fakeTools({}),
    context: { ticker: "NVDA", name: "NVIDIA Corporation" },
  });
  assert.equal(result.stopped, "final");
  assert.match(llm.calls[0][0].content, /Current analysis loaded in the dashboard: NVDA \(NVIDIA Corporation\)/);
  assert.equal(llm.calls[0][1].content, "How is it doing?");
});

test("loop: an empty question is rejected without calling the model", async () => {
  const llm = scriptedLlm([]);
  const result = await runAgent({ question: "   ", llm, tools: fakeTools({}) });
  assert.equal(result.stopped, "invalid_question");
  assert.equal(llm.calls.length, 0);
});
