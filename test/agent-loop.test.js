import { test } from "node:test";
import assert from "node:assert/strict";
import { runAgent } from "../src/agent/loop.js";

const action = (tool, args, thought = "Next step") => JSON.stringify({ thought, action: { tool, args } });
const final = (text) => JSON.stringify({ thought: "I have enough evidence", final: text });
const clarify = (question, fields) => JSON.stringify({ thought: "I need the user before assuming a number", clarify: { question, fields } });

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
  const llm = scriptedLlm([
    final("NVDA revenue grew by 42% last year."),
    final("NVDA revenue still grew by 43% last year."),
  ]);
  const result = await runAgent({
    question: "NVDA growth?",
    llm,
    tools: fakeTools({}),
    checkAnswer: async () => ({ ok: false, warning: "This answer contains figures we could not trace to a tool result: 42. Treat them with caution." }),
  });
  assert.equal(result.stopped, "final");
  assert.match(result.answerWarning, /42/);
  // One repair was attempted; the restated answer still failed the check.
  assert.equal(result.repairs, 1);
  assert.equal(llm.calls.length, 2);
});

test("loop: an untraced final is repaired once and the warning clears", async () => {
  const llm = scriptedLlm([
    action("get_fundamentals", { cik: "0001045815" }),
    final("NVDA revenue grew by 42% last year."),
    final("NVDA revenue grew by 5.3% last year."),
  ]);
  const result = await runAgent({
    question: "NVDA growth?",
    llm,
    tools: fakeTools({
      get_fundamentals: async () => ({ ok: true, result: { metrics: { revenue_growth_yoy: 5.3 } } }),
    }),
    checkAnswer: async (text) => (text.includes("5.3")
      ? { ok: true, warning: null }
      : { ok: false, warning: "This answer contains figures we could not trace to a tool result: 42. Treat them with caution." }),
  });
  assert.equal(result.stopped, "final");
  assert.match(result.final, /5\.3%/);
  assert.equal(result.answerWarning, null);
  assert.equal(result.repairs, 1);
  // The repair prompt fed the untraced figure back to the model.
  assert.match(JSON.stringify(llm.calls[2]), /42/);
  assert.equal(llm.calls.length, 3);
});

test("loop: a clarify reply pauses, records the answers, and resumes", async () => {
  const seen = [];
  const llm = scriptedLlm([
    action("resolve_ticker", { ticker: "NVDA" }),
    clarify("What growth rate should I assume?", [{ name: "growth", label: "Annual growth rate", type: "percent" }]),
    action("run_dcf", { ticker: "NVDA", fcfBase: 100, shares: 5, netDebt: 10, growth: 8, discountRate: 10 }),
    final("The DCF fair value is 20.5 per share."),
  ]);
  const result = await runAgent({
    question: "Run a DCF on NVDA",
    llm,
    tools: fakeTools({
      resolve_ticker: async () => ({ ok: true, result: { cik: "0001045815" } }),
      run_dcf: async (args) => ({ ok: true, result: { fairValue: 20.5, growth: args.growth } }),
    }),
    onStep: (step) => seen.push(step),
    onClarify: async (request) => {
      assert.equal(request.clarify.question, "What growth rate should I assume?");
      return { answers: { growth: 8 } };
    },
  });
  assert.equal(result.stopped, "final");
  assert.equal(result.steps.length, 3);
  assert.equal(result.steps[1].tool, "clarify");
  assert.deepEqual(result.steps[1].result, { answers: { growth: 8 } });
  assert.equal(seen.length, 3);
  // The run_dcf call used the user's answer, and the model saw it fed back.
  assert.equal(result.steps[2].args.growth, 8);
  const answersMessage = llm.calls[2].find((m) => m.content.startsWith("User answers:"));
  assert.deepEqual(JSON.parse(answersMessage.content.slice("User answers: ".length)), { growth: 8 });
});

test("loop: a clarify without a handler stops as clarify_unavailable", async () => {
  const llm = scriptedLlm([clarify("What growth rate should I assume?", [{ name: "growth", label: "Growth" }])]);
  const result = await runAgent({ question: "Run a DCF on NVDA", llm, tools: fakeTools({}) });
  assert.equal(result.stopped, "clarify_unavailable");
  assert.equal(result.final, null);
  assert.equal(result.clarification.question, "What growth rate should I assume?");
  assert.equal(llm.calls.length, 1);
});

test("loop: a cancelled clarification stops the run", async () => {
  const llm = scriptedLlm([clarify("What growth rate should I assume?", [{ name: "growth", label: "Growth" }])]);
  const result = await runAgent({
    question: "Run a DCF on NVDA",
    llm,
    tools: fakeTools({}),
    onClarify: async () => ({ cancelled: true }),
  });
  assert.equal(result.stopped, "clarify_cancelled");
  assert.equal(result.final, null);
});

test("loop: repeated clarifications stop at the cap", async () => {
  const llm = scriptedLlm([
    clarify("What growth rate should I assume?", [{ name: "growth", label: "Growth" }]),
    clarify("What discount rate should I assume?", [{ name: "discountRate", label: "Discount rate" }]),
    clarify("What growth rate should I assume?", [{ name: "growth", label: "Growth" }]),
    final("Should never reach this answer."),
  ]);
  const result = await runAgent({
    question: "Run a DCF on NVDA",
    llm,
    tools: fakeTools({}),
    onClarify: async () => ({ answers: { growth: 8 } }),
  });
  assert.equal(result.stopped, "clarify_limit");
  assert.equal(result.steps.length, 2);
  assert.equal(llm.calls.length, 3);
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

test("loop: a repeated successful call is served from the per-run cache", async () => {
  let calls = 0;
  const llm = scriptedLlm([
    action("resolve_ticker", { ticker: "NVDA" }),
    action("resolve_ticker", { ticker: "NVDA" }),
    final("NVDA is NVIDIA Corporation."),
  ]);
  const result = await runAgent({
    question: "Resolve NVDA twice",
    llm,
    tools: fakeTools({ resolve_ticker: async () => { calls += 1; return { ok: true, result: { cik: "0001045815" } }; } }),
  });
  assert.equal(result.stopped, "final");
  assert.equal(calls, 1, "the second identical call must not re-execute the tool");
  assert.equal(result.steps.length, 2);
  assert.equal(result.steps[0].cached, false);
  assert.equal(result.steps[1].cached, true);
  assert.deepEqual(result.steps[1].result, { cik: "0001045815" });
  // The cached result is still fed back to the model.
  assert.match(JSON.stringify(llm.calls[2]), /0001045815/);
});

test("loop: differing arguments bypass the cache", async () => {
  let calls = 0;
  const llm = scriptedLlm([
    action("get_price_history", { ticker: "NVDA", days: 365 }),
    action("get_price_history", { ticker: "NVDA", days: 730 }),
    final("NVDA's price history is available."),
  ]);
  const result = await runAgent({
    question: "NVDA history at two windows",
    llm,
    tools: fakeTools({ get_price_history: async (args) => { calls += 1; return { ok: true, result: { days: args.days } }; } }),
  });
  assert.equal(result.stopped, "final");
  assert.equal(calls, 2);
  assert.equal(result.steps[1].cached, false);
  assert.equal(result.steps[1].result.days, 730);
});

test("loop: argument key order does not defeat the cache", async () => {
  let calls = 0;
  const llm = scriptedLlm([
    action("get_price_history", { ticker: "NVDA", days: 365 }),
    action("get_price_history", { days: 365, ticker: "NVDA" }),
    final("NVDA's price history is available."),
  ]);
  const result = await runAgent({
    question: "NVDA history, same call reordered",
    llm,
    tools: fakeTools({ get_price_history: async () => { calls += 1; return { ok: true, result: { days: 365 } }; } }),
  });
  assert.equal(result.stopped, "final");
  assert.equal(calls, 1);
  assert.equal(result.steps[1].cached, true);
});

test("loop: failed calls are not cached, so a retry re-executes the tool", async () => {
  let calls = 0;
  const llm = scriptedLlm([
    action("resolve_ticker", { ticker: "NVDA" }),
    action("get_fundamentals", { cik: "0001045815" }),
    action("get_fundamentals", { cik: "0001045815" }),
    final("NVDA's fundamentals are available now."),
  ]);
  const result = await runAgent({
    question: "NVDA fundamentals, retry after a failure",
    llm,
    tools: fakeTools({
      resolve_ticker: async () => ({ ok: true, result: { cik: "0001045815" } }),
      get_fundamentals: async () => { calls += 1; return calls === 1 ? { ok: false, error: "SEC timed out" } : { ok: true, result: { health: { score: 4 } } }; },
    }),
  });
  assert.equal(result.stopped, "final");
  assert.equal(calls, 2, "the failure must not be cached");
  assert.equal(result.steps[1].cached, false);
  assert.equal(result.steps[2].cached, false);
  assert.equal(result.steps[2].result.health.score, 4);
});

test("loop: the result cache is per-run, not shared across runs", async () => {
  let calls = 0;
  const tools = fakeTools({ resolve_ticker: async () => { calls += 1; return { ok: true, result: { cik: "0001045815" } }; } });
  const run = () => runAgent({
    question: "Resolve NVDA",
    llm: scriptedLlm([action("resolve_ticker", { ticker: "NVDA" }), final("NVDA is NVIDIA Corporation.")]),
    tools,
  });
  assert.equal((await run()).stopped, "final");
  assert.equal((await run()).stopped, "final");
  assert.equal(calls, 2);
});
