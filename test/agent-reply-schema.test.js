import { test } from "node:test";
import assert from "node:assert/strict";
import { validateAgentReply, parseAgentReply } from "../src/agent/reply-schema.js";

const TOOL_NAMES = ["resolve_ticker", "get_fundamentals", "get_price_history", "run_dcf", "compare_peers"];
const ctx = { toolNames: TOOL_NAMES };

test("validateAgentReply: a valid action and a valid final both pass", () => {
  assert.deepEqual(validateAgentReply({ thought: "Resolve NVDA first", action: { tool: "resolve_ticker", args: { ticker: "NVDA" } } }, ctx), []);
  assert.deepEqual(validateAgentReply({ thought: "I have enough evidence", final: "NVDA looks expensive on this measure." }, ctx), []);
});

test("validateAgentReply: both action and final is rejected", () => {
  const errors = validateAgentReply({ thought: "Doing both", action: { tool: "resolve_ticker", args: {} }, final: "A sufficiently long final answer." }, ctx);
  assert.ok(errors.some((e) => /exactly one/.test(e)), errors.join("; "));
});

test("validateAgentReply: neither action nor final is rejected", () => {
  const errors = validateAgentReply({ thought: "Only a thought here" }, ctx);
  assert.ok(errors.some((e) => /exactly one/.test(e)), errors.join("; "));
});

test("validateAgentReply: a well-formed clarify passes", () => {
  assert.deepEqual(validateAgentReply({
    thought: "I need the growth assumption before running the DCF",
    clarify: {
      question: "What growth rate should I assume?",
      fields: [
        { name: "growth", label: "Annual growth rate", type: "percent" },
        { name: "discountRate", label: "Discount rate", type: "percent", required: true },
      ],
    },
  }, ctx), []);
});

test("validateAgentReply: clarify combined with action or final is rejected", () => {
  const clarify = { question: "What growth rate should I assume?", fields: [{ name: "growth", label: "Growth" }] };
  assert.ok(validateAgentReply({ thought: "Both at once here", action: { tool: "resolve_ticker", args: {} }, clarify }, ctx).some((e) => /exactly one/.test(e)));
  assert.ok(validateAgentReply({ thought: "Both at once here", final: "A sufficiently long final answer.", clarify }, ctx).some((e) => /exactly one/.test(e)));
});

test("validateAgentReply: malformed clarify fields are named", () => {
  const base = { thought: "Need an assumption from the user" };
  assert.ok(validateAgentReply({ ...base, clarify: "what growth?" }, ctx).some((e) => e.startsWith("clarify:")));
  assert.ok(validateAgentReply({ ...base, clarify: { question: "What growth rate?", fields: [] } }, ctx).some((e) => e.startsWith("clarify.fields:")));
  assert.ok(validateAgentReply({ ...base, clarify: { question: "What growth rate?", fields: [{ label: "Growth" }] } }, ctx).some((e) => /fields\[0\]\.name/.test(e)));
  assert.ok(validateAgentReply({ ...base, clarify: { question: "What growth rate?", fields: [{ name: "growth", label: "Growth", type: "slider" }] } }, ctx).some((e) => /fields\[0\]\.type/.test(e)));
  const seven = Array.from({ length: 7 }, (_, i) => ({ name: `f${i}`, label: `Field ${i}` }));
  assert.ok(validateAgentReply({ ...base, clarify: { question: "What growth rate?", fields: seven } }, ctx).some((e) => e.startsWith("clarify.fields:")));
});

test("parseAgentReply: a clarify reply parses and keeps its fields", () => {
  const res = parseAgentReply('{"thought": "Need the discount rate first", "clarify": {"question": "What discount rate should I use?", "fields": [{"name": "discountRate", "label": "Discount rate", "type": "percent"}]}}', ctx);
  assert.equal(res.ok, true);
  assert.equal(res.value.clarify.fields[0].name, "discountRate");
});

test("validateAgentReply: unknown tool names the valid tools", () => {
  const errors = validateAgentReply({ thought: "Trying something else", action: { tool: "teleport", args: {} } }, ctx);
  assert.ok(errors.some((e) => /teleport/.test(e) && /resolve_ticker/.test(e)), errors.join("; "));
});

test("validateAgentReply: short final and short thought are rejected", () => {
  assert.ok(validateAgentReply({ thought: "Done", final: "Too short" }, ctx).some((e) => e.startsWith("final:")));
  assert.ok(validateAgentReply({ thought: "hi", final: "A sufficiently long final answer." }, ctx).some((e) => e.startsWith("thought:")));
});

test("validateAgentReply: unknown properties are named, non-object args rejected", () => {
  const errors = validateAgentReply({ thought: "Extra field", action: { tool: "resolve_ticker", args: [] }, extra: 1 }, ctx);
  assert.ok(errors.some((e) => /unknown property 'extra'/.test(e)), errors.join("; "));
  assert.ok(errors.some((e) => e.startsWith("action.args:")), errors.join("; "));
});

test("validateAgentReply: non-object replies are rejected without throwing", () => {
  assert.equal(validateAgentReply(null, ctx).length, 1);
  assert.equal(validateAgentReply([1, 2], ctx).length, 1);
  assert.equal(validateAgentReply("text", ctx).length, 1);
});

test("parseAgentReply: parses fenced JSON", () => {
  const res = parseAgentReply('```json\n{"thought": "Resolve NVDA first", "action": {"tool": "resolve_ticker", "args": {"ticker": "NVDA"}}}\n```', ctx);
  assert.equal(res.ok, true);
  assert.equal(res.value.action.tool, "resolve_ticker");
});

test("parseAgentReply: malformed JSON reports the first 100 characters", () => {
  const res = parseAgentReply("not json at all {{{", ctx);
  assert.equal(res.ok, false);
  assert.equal(res.errors[0], "response was not valid JSON: not json at all {{{");
});

test("parseAgentReply: valid JSON with an invalid shape returns schema errors", () => {
  const res = parseAgentReply('{"thought": "hi"}', ctx);
  assert.equal(res.ok, false);
  assert.ok(res.errors.length >= 2);
});
