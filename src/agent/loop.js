// src/agent/loop.js — the agent loop: ask, validate, act, repeat.
//
//   model reply ──► parseAgentReply ──► action: run tool, record step, feed
//        ▲                                              the result back
//        └──────────── final: return (optionally number-checked)
//
// Guardrails: at most `maxSteps` tool calls, exactly one retry after an
// invalid reply, a failed first tool call stops the run, and later failures
// are reported back to the model so it can recover. A `clarify` reply pauses
// the loop for the user (injected `onClarify`, capped at `maxClarify` times,
// and never consumes a tool step); a final answer that fails `checkAnswer`
// is restated once with the untraced figures fed back. Identical tool calls
// within a run reuse the first successful result (a per-run result cache),
// so a repeated call never re-hits the data sources. `llm`, `tools` and
// `onClarify` are injected, so the whole loop is testable with fakes. Pure
// apart from those injections — no chrome, window, fetch or document.
import { buildAgentMessages } from "./prompt.js";
import { parseAgentReply } from "./reply-schema.js";
import { TOOLS } from "./tools.js";

const DEFAULT_ANSWER_WARNING = "This answer contains figures we could not trace to a tool result. Treat them with caution.";
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// Stable serialization for the result-cache key: object keys sorted
// recursively, so { a: 1, b: 2 } and { b: 2, a: 1 } share one entry while
// arrays keep their order. Non-JSON values fall back to the "null" key.
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export async function runAgent({ question, llm, tools, maxSteps = 8, onStep, checkAnswer, toolNames, signal, context, onClarify, maxClarify = 2, history } = {}) {
  const steps = [];
  if (typeof question !== "string" || question.trim() === "") {
    return { final: null, steps, stopped: "invalid_question", error: "Question is required: ask the agent something about a company.", answerWarning: null, retries: 0, repairs: 0 };
  }
  const names = Array.isArray(toolNames) && toolNames.length > 0 ? toolNames : TOOLS.map((t) => t.name);
  const messages = buildAgentMessages(question, context, history);
  let retries = 0;
  let repairs = 0;
  let clarifications = 0;

  const callModel = async (msgs) => {
    const reply = await llm({ messages: msgs });
    return typeof reply === "string" ? reply : reply?.text ?? "";
  };

  // Settle a final answer: check its numbers, and if they do not trace,
  // restate it once with the failing figures fed back. The warning is kept
  // only when the repair also fails (or the model cannot be re-asked).
  const settleFinal = async (value) => {
    if (typeof checkAnswer !== "function") return { final: value.final, answerWarning: null };
    let check;
    try {
      check = await checkAnswer(value.final, steps);
    } catch {
      return { final: value.final, answerWarning: null }; // a broken checker must not swallow a good answer
    }
    if (!check || check.ok !== false) return { final: value.final, answerWarning: null };
    const warning = check.warning ?? DEFAULT_ANSWER_WARNING;
    repairs += 1;
    messages.push({ role: "assistant", content: JSON.stringify(value) });
    messages.push({
      role: "user",
      content: `Your previous answer contained figures we could not trace to a tool result: ${warning} Restate the answer using only numbers from the tool results above. If a number is not in a tool result, say so explicitly instead of estimating. Reply with a "final" answer only.`,
    });
    let repairRaw;
    try {
      repairRaw = await callModel(messages);
    } catch {
      return { final: value.final, answerWarning: warning };
    }
    const repaired = parseAgentReply(repairRaw, { toolNames: names });
    if (!repaired.ok || !("final" in repaired.value)) return { final: value.final, answerWarning: warning };
    try {
      const recheck = await checkAnswer(repaired.value.final, steps);
      if (recheck && recheck.ok === false) return { final: repaired.value.final, answerWarning: recheck.warning ?? DEFAULT_ANSWER_WARNING };
    } catch {
      return { final: repaired.value.final, answerWarning: null };
    }
    return { final: repaired.value.final, answerWarning: null };
  };

  // Per-run result cache: tool + stable args → first successful result.
  // Failures are never cached (a later retry may succeed), and the cache
  // dies with the run — prices and filings change between questions.
  const resultCache = new Map();
  let toolSteps = 0;
  while (toolSteps < maxSteps) {
    if (signal?.aborted) {
      return { final: null, steps, stopped: "aborted", error: "Stopped.", answerWarning: null, retries, repairs };
    }
    let raw;
    try {
      raw = await callModel(messages);
    } catch (err) {
      return { final: null, steps, stopped: "llm_error", error: err?.message ?? String(err), answerWarning: null, retries, repairs };
    }
    let parsed = parseAgentReply(raw, { toolNames: names });
    if (!parsed.ok) {
      // Exactly one retry: tell the model what failed and ask again.
      retries += 1;
      messages.push({ role: "assistant", content: raw });
      messages.push({
        role: "user",
        content: `That reply was invalid: ${parsed.errors.join("; ")}. Reply again with exactly one JSON object containing a "thought" and exactly one of "action", "final" or "clarify".`,
      });
      try {
        raw = await callModel(messages);
      } catch (err) {
        return { final: null, steps, stopped: "llm_error", error: err?.message ?? String(err), answerWarning: null, retries, repairs };
      }
      parsed = parseAgentReply(raw, { toolNames: names });
      if (!parsed.ok) {
        return { final: null, steps, stopped: "invalid_reply", error: parsed.errors.join("; "), answerWarning: null, retries, repairs };
      }
    }
    const value = parsed.value;
    if ("clarify" in value) {
      clarifications += 1;
      if (typeof onClarify !== "function") {
        return { final: null, steps, stopped: "clarify_unavailable", error: "The agent needs your input before it can continue, but no way to ask you is available.", answerWarning: null, retries, repairs, clarification: value.clarify };
      }
      if (clarifications > maxClarify) {
        return { final: null, steps, stopped: "clarify_limit", error: `The agent asked for clarification ${clarifications} times; stopping so the question can be restated with the assumptions included.`, answerWarning: null, retries, repairs, clarification: value.clarify };
      }
      let outcome;
      try {
        outcome = await onClarify({ thought: value.thought, clarify: value.clarify, index: steps.length + 1, signal });
      } catch (err) {
        return { final: null, steps, stopped: "clarify_error", error: err?.message ?? String(err), answerWarning: null, retries, repairs, clarification: value.clarify };
      }
      if (signal?.aborted) {
        return { final: null, steps, stopped: "aborted", error: "Stopped.", answerWarning: null, retries, repairs };
      }
      if (!outcome || outcome.cancelled === true || !isObject(outcome.answers)) {
        return { final: null, steps, stopped: "clarify_cancelled", error: "Clarification was cancelled.", answerWarning: null, retries, repairs, clarification: value.clarify };
      }
      const step = {
        index: steps.length + 1,
        thought: value.thought,
        tool: "clarify",
        args: { question: value.clarify.question, fields: value.clarify.fields },
        result: { answers: outcome.answers },
        error: null,
      };
      steps.push(step);
      onStep?.(step);
      messages.push({ role: "assistant", content: JSON.stringify(value) });
      messages.push({ role: "user", content: `User answers: ${JSON.stringify(outcome.answers)}` });
      continue; // a clarification is not a tool call: it does not consume maxSteps
    }
    if ("final" in value) {
      const settled = await settleFinal(value);
      return { final: settled.final, steps, stopped: "final", error: null, answerWarning: settled.answerWarning, retries, repairs };
    }
    toolSteps += 1;
    const { tool, args } = value.action;
    // A repeat of an earlier successful call reuses its result instead of
    // re-executing the tool (and re-hitting SEC/prices). The step is still
    // recorded and fed back, so the trace and answer check see it as usual.
    const cacheKey = `${tool}\n${stableStringify(args ?? {})}`;
    let outcome;
    let cached = false;
    if (resultCache.has(cacheKey)) {
      outcome = { ok: true, result: resultCache.get(cacheKey) };
      cached = true;
    } else {
      try {
        outcome = await tools(tool, args);
      } catch (err) {
        outcome = { ok: false, error: err?.message ?? String(err) };
      }
      if (Boolean(outcome?.ok)) resultCache.set(cacheKey, outcome.result ?? null);
    }
    const succeeded = Boolean(outcome?.ok);
    const step = {
      index: steps.length + 1,
      thought: value.thought,
      tool,
      args: args ?? {},
      result: succeeded ? (outcome.result ?? null) : null,
      error: succeeded ? null : (outcome?.error ?? "Tool call failed."),
      cached,
    };
    steps.push(step);
    onStep?.(step);
    messages.push({ role: "assistant", content: JSON.stringify(value) });
    messages.push({
      role: "user",
      content: succeeded
        ? `Tool result for ${tool}:\n${JSON.stringify(step.result)}`
        : `Tool ${tool} failed: ${step.error}`,
    });
    if (!succeeded && toolSteps === 1) {
      return { final: null, steps, stopped: "tool_failed", error: step.error, answerWarning: null, retries, repairs };
    }
  }
  return {
    final: null,
    steps,
    stopped: "max_steps",
    error: `Stopped after ${maxSteps} steps without a final answer`,
    answerWarning: null,
    retries,
    repairs,
  };
}
