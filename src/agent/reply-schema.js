// src/agent/reply-schema.js — the one JSON shape the model may reply in.
//
//   { "thought": "...", "action": { "tool": "resolve_ticker", "args": { "ticker": "NVDA" } } }
//   { "thought": "...", "final": "..." }
//
// Exactly one of `action` / `final` per reply, `thought` always present.
// Pure: no I/O, no chrome, no fetch.
const KNOWN_FIELDS = new Set(["thought", "action", "final"]);
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export function validateAgentReply(value, context = {}) {
  const toolNames = Array.isArray(context?.toolNames) ? context.toolNames : [];
  const errors = [];
  if (!isObject(value)) return ["reply: must be a JSON object"];
  for (const key of Object.keys(value)) {
    if (!KNOWN_FIELDS.has(key)) errors.push(`unknown property '${key}'`);
  }
  if (typeof value.thought !== "string" || value.thought.trim().length < 3) {
    errors.push("thought: must be a string of at least 3 characters");
  }
  const hasAction = "action" in value;
  const hasFinal = "final" in value;
  if (hasAction === hasFinal) {
    errors.push("reply: exactly one of 'action' or 'final' must be present");
  }
  if (hasAction) {
    if (!isObject(value.action)) {
      errors.push("action: must be an object with 'tool' and 'args'");
    } else {
      if (typeof value.action.tool !== "string" || value.action.tool === "") {
        errors.push("action.tool: must be a non-empty string");
      } else if (toolNames.length > 0 && !toolNames.includes(value.action.tool)) {
        errors.push(`action.tool: '${value.action.tool}' is not a known tool (valid: ${toolNames.join(", ")})`);
      }
      if (!isObject(value.action.args)) {
        errors.push("action.args: must be an object");
      }
    }
  }
  if (hasFinal && (typeof value.final !== "string" || value.final.trim().length < 10)) {
    errors.push("final: must be a string of at least 10 characters");
  }
  return errors;
}

function stripFences(text) {
  let cleaned = String(text ?? "").trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return cleaned.trim();
}

export function parseAgentReply(text, context = {}) {
  const cleaned = stripFences(text);
  let value;
  try {
    value = JSON.parse(cleaned);
  } catch {
    return { ok: false, errors: [`response was not valid JSON: ${cleaned.slice(0, 100)}`] };
  }
  const errors = validateAgentReply(value, context);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value };
}
