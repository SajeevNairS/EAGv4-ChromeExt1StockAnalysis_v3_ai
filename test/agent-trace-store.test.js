import { test } from "node:test";
import assert from "node:assert/strict";
import {
  saveAgentTrace, loadAgentTraces, deleteAgentTrace, clearAgentTraces,
  AGENT_TRACE_KEY, AGENT_TRACE_MAX, AGENT_TRACE_TTL_MS,
} from "../src/sources/agent-trace-store.js";

function fakeStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    async get(keys) {
      if (Array.isArray(keys)) return Object.fromEntries(keys.filter((k) => map.has(k)).map((k) => [k, map.get(k)]));
      if (keys === null || keys === undefined) return Object.fromEntries(map);
      return map.has(keys) ? { [keys]: map.get(keys) } : {};
    },
    async set(obj) { for (const [k, v] of Object.entries(obj)) map.set(k, v); },
    async remove(keys) { for (const k of Array.isArray(keys) ? keys : [keys]) map.delete(k); },
    _map: map,
  };
}

const NOW = Date.now();

const entry = (overrides = {}) => ({
  question: "Run a DCF on NVDA",
  ticker: "NVDA",
  createdAt: NOW,
  stopped: "final",
  final: "The fair value is 20.5.",
  steps: [{ index: 1, thought: "t", tool: "run_dcf", args: { ticker: "NVDA" }, result: { fairValue: 20.5 }, error: null }],
  usage: { calls: 2, promptTokens: 300, completionTokens: 40, totalTokens: 340, maxPromptTokens: 200 },
  markdown: "# Agent trace\n",
  ...overrides,
});

test("trace store: save then load round-trips a completed run", async () => {
  const storage = fakeStorage();
  assert.equal(await saveAgentTrace(entry(), { storage }), true);
  const loaded = await loadAgentTraces({ storage });
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].question, "Run a DCF on NVDA");
  assert.equal(loaded[0].ticker, "NVDA");
  assert.equal(loaded[0].final, "The fair value is 20.5.");
  assert.equal(loaded[0].steps.length, 1);
  assert.equal(loaded[0].usage.totalTokens, 340);
  assert.equal(loaded[0].markdown, "# Agent trace\n");
  assert.equal(typeof loaded[0].id, "string");
  assert.ok(loaded[0].id.length > 0);
});

test("trace store: loads newest first", async () => {
  const storage = fakeStorage();
  await saveAgentTrace(entry({ question: "Older", createdAt: NOW - 2000, id: "old" }), { storage });
  await saveAgentTrace(entry({ question: "Newer", createdAt: NOW - 1000, id: "new" }), { storage });
  const loaded = await loadAgentTraces({ storage });
  assert.deepEqual(loaded.map((e) => e.id), ["new", "old"]);
});

test("trace store: caps the history at AGENT_TRACE_MAX", async () => {
  const storage = fakeStorage();
  for (let i = 0; i < AGENT_TRACE_MAX + 5; i += 1) {
    await saveAgentTrace(entry({ question: `Q${i}`, createdAt: NOW - (AGENT_TRACE_MAX + 10 - i), id: `id-${i}` }), { storage });
  }
  const loaded = await loadAgentTraces({ storage });
  assert.equal(loaded.length, AGENT_TRACE_MAX);
  assert.equal(loaded[0].id, `id-${AGENT_TRACE_MAX + 4}`);
  assert.ok(!loaded.some((e) => e.id === "id-0"), "the oldest entries drop off");
});

test("trace store: expired entries are pruned on load", async () => {
  const now = Date.now();
  const storage = fakeStorage({ [AGENT_TRACE_KEY]: [
    { id: "fresh", question: "Fresh", createdAt: now - 1000, stopped: "final", final: "ok", steps: [{ tool: "resolve_ticker" }], usage: null, markdown: "" },
    { id: "stale", question: "Stale", createdAt: now - AGENT_TRACE_TTL_MS - 1, stopped: "final", final: "ok", steps: [{ tool: "resolve_ticker" }], usage: null, markdown: "" },
  ] });
  const loaded = await loadAgentTraces({ storage });
  assert.deepEqual(loaded.map((e) => e.id), ["fresh"]);
});

test("trace store: malformed stored entries are filtered out", async () => {
  const storage = fakeStorage({ [AGENT_TRACE_KEY]: [
    { id: "good", question: "Good", createdAt: NOW - 1000, steps: [{ tool: "resolve_ticker" }] },
    { id: "no-question", question: "  ", createdAt: NOW - 1000, steps: [] },
    { question: "no id", createdAt: NOW - 1000, steps: [] },
    "not an object",
    null,
  ] });
  assert.deepEqual((await loadAgentTraces({ storage })).map((e) => e.id), ["good"]);
});

test("trace store: save rejects entries with no question or no steps", async () => {
  const storage = fakeStorage();
  assert.equal(await saveAgentTrace({ question: "  ", steps: [{}] }, { storage }), false);
  assert.equal(await saveAgentTrace({ question: "Q", steps: [] }, { storage }), false);
  assert.equal(await saveAgentTrace(null, { storage }), false);
  assert.deepEqual(await loadAgentTraces({ storage }), []);
});

test("trace store: delete removes one entry, clear removes all", async () => {
  const storage = fakeStorage();
  await saveAgentTrace(entry({ question: "A", id: "a" }), { storage });
  await saveAgentTrace(entry({ question: "B", id: "b" }), { storage });
  assert.equal(await deleteAgentTrace("a", { storage }), true);
  assert.deepEqual((await loadAgentTraces({ storage })).map((e) => e.id), ["b"]);
  assert.equal(await deleteAgentTrace("", { storage }), false);
  assert.equal(await clearAgentTraces({ storage }), true);
  assert.deepEqual(await loadAgentTraces({ storage }), []);
});

test("trace store: storage failures never throw", async () => {
  const broken = {
    get: async () => { throw new Error("boom"); },
    set: async () => { throw new Error("boom"); },
    remove: async () => { throw new Error("boom"); },
  };
  assert.equal(await saveAgentTrace(entry(), { storage: broken }), false);
  assert.deepEqual(await loadAgentTraces({ storage: broken }), []);
  assert.equal(await deleteAgentTrace("x", { storage: broken }), false);
  assert.equal(await clearAgentTraces({ storage: broken }), false);
});

test("trace store: empty storage loads as no traces", async () => {
  assert.deepEqual(await loadAgentTraces({ storage: fakeStorage() }), []);
});
