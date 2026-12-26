// src/agent/loop.js — the agent loop: ask, validate, act, repeat.
//
//   model reply ──► parseAgentReply ──► action: run tool, record step, feed
//        ▲                                              the result back
//        └──────────── final: return (optionally number-checked)
//
// Guardrails: at most `maxSteps` tool calls, exactly one retry after an
// invalid reply, a failed first tool call stops the run, and later failures
// are reported back to the model so it can recover. `llm` and `tools` are
// injected, so the whole loop is testable with fakes. Pure apart from
// those injections — no chrome, window, fetch or document.
import { buildAgentMessages } from "./prompt.js";
import { parseAgentReply } from "./reply-schema.js";
import { TOOLS } from "./tools.js";

export async function runAgent({ question, llm, tools, maxSteps = 8, onStep, checkAnswer, toolNames, signal, context } = {}) {
  const steps = [];
  if (typeof question !== "string" || question.trim() === "") {
    return { final: null, steps, stopped: "invalid_question", error: "Question is required: ask the agent something about a company.", answerWarning: null, retries: 0 };
  }
  const names = Array.isArray(toolNames) && toolNames.length > 0 ? toolNames : TOOLS.map((t) => t.name);
  const messages = buildAgentMessages(question, context);
  let retries = 0;

  const callModel = async (msgs) => {
    const reply = await llm({ messages: msgs });
    return typeof reply === "string" ? reply : reply?.text ?? "";
  };

  for (let stepNumber = 1; stepNumber <= maxSteps; stepNumber += 1) {
    if (signal?.aborted) {
      return { final: null, steps, stopped: "aborted", error: "Stopped.", answerWarning: null, retries };
    }
    let raw;
    try {
      raw = await callModel(messages);
    } catch (err) {
      return { final: null, steps, stopped: "llm_error", error: err?.message ?? String(err), answerWarning: null, retries };
    }
    let parsed = parseAgentReply(raw, { toolNames: names });
    if (!parsed.ok) {
      // Exactly one retry: tell the model what failed and ask again.
      retries += 1;
      messages.push({ role: "assistant", content: raw });
      messages.push({
        role: "user",
        content: `That reply was invalid: ${parsed.errors.join("; ")}. Reply again with exactly one JSON object containing a "thought" and exactly one of "action" or "final".`,
      });
      try {
        raw = await callModel(messages);
      } catch (err) {
        return { final: null, steps, stopped: "llm_error", error: err?.message ?? String(err), answerWarning: null, retries };
      }
      parsed = parseAgentReply(raw, { toolNames: names });
      if (!parsed.ok) {
        return { final: null, steps, stopped: "invalid_reply", error: parsed.errors.join("; "), answerWarning: null, retries };
      }
    }
    const value = parsed.value;
    if ("final" in value) {
      let answerWarning = null;
      if (typeof checkAnswer === "function") {
        try {
          const check = await checkAnswer(value.final, steps);
          if (check && check.ok === false) answerWarning = check.warning ?? "This answer contains figures we could not trace to a tool result. Treat them with caution.";
        } catch { /* a broken checker must not swallow a good answer */ }
      }
      return { final: value.final, steps, stopped: "final", error: null, answerWarning, retries };
    }
    const { tool, args } = value.action;
    let outcome;
    try {
      outcome = await tools(tool, args);
    } catch (err) {
      outcome = { ok: false, error: err?.message ?? String(err) };
    }
    const succeeded = Boolean(outcome?.ok);
    const step = {
      index: stepNumber,
      thought: value.thought,
      tool,
      args: args ?? {},
      result: succeeded ? (outcome.result ?? null) : null,
      error: succeeded ? null : (outcome?.error ?? "Tool call failed."),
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
    if (!succeeded && stepNumber === 1) {
      return { final: null, steps, stopped: "tool_failed", error: step.error, answerWarning: null, retries };
    }
  }
  return {
    final: null,
    steps,
    stopped: "max_steps",
    error: `Stopped after ${maxSteps} steps without a final answer`,
    answerWarning: null,
    retries,
  };
}
