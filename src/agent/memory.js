// src/agent/memory.js — bounded conversation memory for the Agent tab.
//
// Each settled run contributes one *summarized* exchange: the question, the
// final answer (truncated), how the run stopped, and which tools ran. Tool
// results are deliberately NOT re-sent — they are large, and re-quoting stale
// figures is exactly what the answer check guards against. The dashboard
// keeps the history in memory only and resets it when the loaded ticker
// changes, so company context never leaks across stocks. Pure: no I/O.
export const MEMORY_MAX_EXCHANGES = 4;
export const MEMORY_MAX_QUESTION_CHARS = 240;
export const MEMORY_MAX_FINAL_CHARS = 1200;

function clip(text, max) {
  const value = String(text ?? "").trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

// One exchange from a settled run, or null when there is nothing to remember
// (no usable question). The final answer is truncated so a long conversation
// stays inside the 32K token budget; the tool list is deduplicated in the
// order the tools first ran.
export function summarizeExchange({ question, steps, final, stopped } = {}) {
  if (typeof question !== "string" || question.trim() === "") return null;
  const tools = [];
  for (const step of Array.isArray(steps) ? steps : []) {
    if (typeof step?.tool === "string" && !tools.includes(step.tool)) tools.push(step.tool);
  }
  return {
    question: clip(question, MEMORY_MAX_QUESTION_CHARS),
    final: typeof final === "string" && final.trim() ? clip(final, MEMORY_MAX_FINAL_CHARS) : null,
    stopped: typeof stopped === "string" ? stopped : null,
    tools,
    stepCount: Array.isArray(steps) ? steps.length : 0,
  };
}

// Append a settled run to the history, keeping only the newest
// MEMORY_MAX_EXCHANGES. Returns a new array; the input is never mutated.
export function addExchange(history, run) {
  const summary = summarizeExchange(run);
  const base = Array.isArray(history) ? history : [];
  if (!summary) return [...base];
  return [...base, summary].slice(-MEMORY_MAX_EXCHANGES);
}

// History as chat messages, oldest first, for buildAgentMessages: each
// exchange is a user question followed by the assistant's answer (or a
// note that it stopped without one) plus the tools it used.
export function historyMessages(history) {
  const messages = [];
  for (const entry of Array.isArray(history) ? history : []) {
    if (!entry || typeof entry.question !== "string" || entry.question.trim() === "") continue;
    messages.push({ role: "user", content: entry.question });
    const body = entry.final
      ? entry.final
      : `(stopped without an answer: ${typeof entry.stopped === "string" ? entry.stopped : "unknown"})`;
    const tools = Array.isArray(entry.tools) && entry.tools.length > 0
      ? `\n[Tools used: ${entry.tools.join(", ")}]`
      : "";
    messages.push({ role: "assistant", content: body + tools });
  }
  return messages;
}
