// src/agent/answer-check.js — after the loop finishes, every number in the
// final answer must trace to a tool result. A warning never hides the
// answer: it is shown beside it so the user can judge it.
//
// Numbers are gathered recursively from every successful step's `result`,
// extracted from the prose with the tier-two number-trace helpers, and a
// token passes when it matches a gathered value at equal precision (the
// token's own decimals) or is a four-digit year. Pure.
import { extractNumbers, tokenTraces } from "../lib/number-trace.js";

function gatherNumbers(value, out) {
  if (typeof value === "number") {
    if (Number.isFinite(value)) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) gatherNumbers(item, out);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) gatherNumbers(item, out);
  }
}

export function checkAnswerNumbers(finalText, steps) {
  if (typeof finalText !== "string") return { ok: true, warning: null };
  const numbers = [];
  for (const step of Array.isArray(steps) ? steps : []) {
    if (step?.result) gatherNumbers(step.result, numbers);
  }
  const untraced = [];
  for (const token of extractNumbers(finalText)) {
    if (!tokenTraces(token, numbers)) untraced.push(token);
  }
  if (untraced.length === 0) return { ok: true, warning: null };
  return {
    ok: false,
    warning: `This answer contains figures we could not trace to a tool result: ${untraced.join(", ")}. Treat them with caution.`,
  };
}
