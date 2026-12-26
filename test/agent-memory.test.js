import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeExchange, addExchange, historyMessages, MEMORY_MAX_EXCHANGES, MEMORY_MAX_FINAL_CHARS } from "../src/agent/memory.js";
import { buildAgentMessages } from "../src/agent/prompt.js";
import { runAgent } from "../src/agent/loop.js";
import { runLive } from "../src/agent/run-live.js";

const final = (text) => JSON.stringify({ thought: "I have enough evidence", final: text });

function exchange(n) {
  return {
    question: `Question ${n}?`,
    steps: [{ tool: "resolve_ticker" }, { tool: "get_fundamentals" }, { tool: "resolve_ticker" }],
    final: `Answer ${n} with a figure.`,
    stopped: "final",
  };
}

test("summarizeExchange: keeps question, final, stopped and deduped tools in order", () => {
  const summary = summarizeExchange(exchange(1));
  assert.equal(summary.question, "Question 1?");
  assert.equal(summary.final, "Answer 1 with a figure.");
  assert.equal(summary.stopped, "final");
  assert.deepEqual(summary.tools, ["resolve_ticker", "get_fundamentals"]);
  assert.equal(summary.stepCount, 3);
});

test("summarizeExchange: a stopped run keeps stopped and nulls the final", () => {
  const summary = summarizeExchange({ question: "NVDA DCF?", steps: [{ tool: "resolve_ticker" }], final: null, stopped: "tool_failed" });
  assert.equal(summary.final, null);
  assert.equal(summary.stopped, "tool_failed");
  assert.deepEqual(summary.tools, ["resolve_ticker"]);
});

test("summarizeExchange: blank questions are not remembered, long finals truncate", () => {
  assert.equal(summarizeExchange({ question: "  ", steps: [], final: "x", stopped: "final" }), null);
  assert.equal(summarizeExchange({}), null);
  const long = summarizeExchange({ question: "Q?", steps: [], final: "y".repeat(MEMORY_MAX_FINAL_CHARS + 100), stopped: "final" });
  assert.equal(long.final.length, MEMORY_MAX_FINAL_CHARS);
  assert.ok(long.final.endsWith("…"));
});

test("addExchange: appends without mutating, and caps at the newest exchanges", () => {
  let history = [];
  history = addExchange(history, exchange(1));
  const before = history;
  history = addExchange(history, exchange(2));
  assert.notEqual(history, before);
  assert.equal(before.length, 1);
  for (let n = 3; n <= MEMORY_MAX_EXCHANGES + 2; n += 1) history = addExchange(history, exchange(n));
  assert.equal(history.length, MEMORY_MAX_EXCHANGES);
  assert.equal(history[0].question, "Question 3?");
  assert.equal(history.at(-1).question, `Question ${MEMORY_MAX_EXCHANGES + 2}?`);
});

test("addExchange: unusable runs leave the history alone and non-arrays are tolerated", () => {
  assert.deepEqual(addExchange(undefined, exchange(1)).length, 1);
  assert.deepEqual(addExchange([{ question: "Old?" }], { question: " " }), [{ question: "Old?" }]);
});

test("historyMessages: user/assistant pairs with a tools note, stopped runs noted", () => {
  const messages = historyMessages([
    summarizeExchange(exchange(1)),
    summarizeExchange({ question: "Second?", steps: [{ tool: "run_dcf" }], final: null, stopped: "max_steps" }),
  ]);
  assert.deepEqual(messages.map((m) => m.role), ["user", "assistant", "user", "assistant"]);
  assert.equal(messages[0].content, "Question 1?");
  assert.match(messages[1].content, /Answer 1 with a figure/);
  assert.match(messages[1].content, /\[Tools used: resolve_ticker, get_fundamentals\]/);
  assert.match(messages[3].content, /stopped without an answer: max_steps/);
  assert.match(messages[3].content, /\[Tools used: run_dcf\]/);
  assert.deepEqual(historyMessages([]), []);
  assert.deepEqual(historyMessages([{ question: " " }, null]), []);
});

test("buildAgentMessages: history sits between the system prompt and the question", () => {
  const messages = buildAgentMessages("And AMD?", { ticker: "NVDA" }, [summarizeExchange(exchange(1))]);
  assert.equal(messages[0].role, "system");
  assert.equal(messages[1].role, "user");
  assert.equal(messages[1].content, "Question 1?");
  assert.equal(messages[2].role, "assistant");
  assert.equal(messages.at(-1).role, "user");
  assert.equal(messages.at(-1).content, "And AMD?");
  assert.equal(buildAgentMessages("Solo question?").length, 2);
});

test("runAgent: the first model call sees prior exchanges", async () => {
  const calls = [];
  const llm = async ({ messages }) => {
    calls.push(messages);
    return { text: final("NVDA and AMD compared on the fresh numbers.") };
  };
  const result = await runAgent({
    question: "and how does it compare to AMD?",
    llm,
    tools: async () => ({ ok: false, error: "unused" }),
    history: [summarizeExchange(exchange(1))],
  });
  assert.equal(result.stopped, "final");
  assert.equal(calls.length, 1);
  assert.match(JSON.stringify(calls[0]), /Question 1\?/);
  assert.match(JSON.stringify(calls[0]), /Answer 1 with a figure/);
  assert.equal(calls[0].at(-1).content, "and how does it compare to AMD?");
});

test("runLive: history is forwarded to the loop", async () => {
  const seen = [];
  const result = await runLive({
    question: "and how does it compare to AMD?",
    history: [summarizeExchange(exchange(1))],
    deps: {
      getModelConfig: async () => ({ baseUrl: "http://localhost:8000/v1/chat/completions", model: "muse-glimmer-1.5-30b", temperature: 0 }),
      makeTransport: () => async (messages) => { seen.push(messages); return final("NVDA and AMD compared on the fresh numbers."); },
      buildToolDeps: async () => ({ peerSets: {} }),
    },
  });
  assert.equal(result.stopped, "final");
  assert.equal(seen[0].length, 4);
  assert.equal(seen[0][1].content, "Question 1?");
  assert.match(seen[0][2].content, /Answer 1 with a figure/);
  assert.equal(seen[0][3].content, "and how does it compare to AMD?");
});
