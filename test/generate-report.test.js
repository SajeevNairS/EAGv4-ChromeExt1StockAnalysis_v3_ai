import { test } from "node:test";
import assert from "node:assert/strict";
import { generateReport } from "../src/llm/generate-report.js";
import { buildTestFactSheet, buildValidReport } from "./factories.js";

const sheet = buildTestFactSheet();
const valid = () => JSON.stringify(buildValidReport());

test("valid first reply: one attempt, ok", async () => {
  let calls = 0;
  const result = await generateReport({ factSheet: sheet, transport: async () => { calls += 1; return valid(); } });
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 1);
  assert.equal(calls, 1);
  assert.equal(result.report.verdict, "hold");
});

test("fenced JSON is accepted", async () => {
  const result = await generateReport({ factSheet: sheet, transport: async () => `\`\`\`json\n${valid()}\n\`\`\`` });
  assert.equal(result.ok, true);
});

test("invalid first reply retries once with the errors appended", async () => {
  const seen = [];
  const bad = { ...buildValidReport(), risks: "short" };
  const result = await generateReport({
    factSheet: sheet,
    transport: async (messages) => {
      seen.push(messages);
      return seen.length === 1 ? JSON.stringify(bad) : valid();
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 2);
  assert.match(seen[1].map((m) => m.content).join("\n"), /risks: is 5 characters/);
});

test("fabricated number triggers the retry path", async () => {
  let calls = 0;
  const bad = buildValidReport();
  bad.financial_performance = `${bad.financial_performance} Versus 3% last year.`;
  const result = await generateReport({
    factSheet: sheet,
    transport: async () => { calls += 1; return calls === 1 ? JSON.stringify(bad) : valid(); },
  });
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 2);
});

test("two invalid replies fail with the second reply's errors", async () => {
  const result = await generateReport({ factSheet: sheet, transport: async () => "not json at all" });
  assert.equal(result.ok, false);
  assert.equal(result.attempts, 2);
  assert.ok(result.errors.some((e) => e.includes("not valid JSON")));
});

test("transport failure reports the request error without retrying", async () => {
  let calls = 0;
  const result = await generateReport({
    factSheet: sheet,
    transport: async () => { calls += 1; throw new Error("HTTP 404: no such model"); },
  });
  assert.equal(result.ok, false);
  assert.equal(result.attempts, 1);
  assert.equal(calls, 1);
  assert.ok(result.errors.some((e) => e.includes("HTTP 404")));
});

test("transport usage is forwarded into the result", async () => {
  const usage = { prompt_tokens: 900, completion_tokens: 600, total_tokens: 1500 };
  const result = await generateReport({
    factSheet: sheet,
    transport: async (_messages, callbacks) => {
      callbacks?.onUsage?.(usage);
      return valid();
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.usage, usage);
});

test("transport may return { text }", async () => {
  const result = await generateReport({ factSheet: sheet, transport: async () => ({ text: valid() }) });
  assert.equal(result.ok, true);
});
