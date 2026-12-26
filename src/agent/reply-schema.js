// src/agent/reply-schema.js — the one JSON shape the model may reply in.
//
//   { "thought": "...", "action": { "tool": "resolve_ticker", "args": { "ticker": "NVDA" } } }
//   { "thought": "...", "final": "..." }
//   { "thought": "...", "clarify": { "question": "What growth rate should I assume?", "fields": [{ "name": "growth", "label": "Annual growth rate", "type": "percent" }] } }
//
// Exactly one of `action` / `final` / `clarify` per reply, `thought` always
// present. A clarify pauses the loop so the user can supply an assumption
// (above all a DCF growth or discount rate) instead of the model inventing one.
// Pure: no I/O, no chrome, no fetch.
const KNOWN_FIELDS = new Set(["thought", "action", "final", "clarify"]);
const CLARIFY_FIELD_TYPES = new Set(["number", "string", "percent"]);
const MAX_CLARIFY_FIELDS = 6;
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function validateClarify(clarify, errors) {
  if (!isObject(clarify)) {
    errors.push("clarify: must be an object with 'question' and 'fields'");
    return;
  }
  if (typeof clarify.question !== "string" || clarify.question.trim().length < 3) {
    errors.push("clarify.question: must be a string of at least 3 characters");
  }
  if (!Array.isArray(clarify.fields) || clarify.fields.length === 0 || clarify.fields.length > MAX_CLARIFY_FIELDS) {
    errors.push(`clarify.fields: must be a non-empty array of at most ${MAX_CLARIFY_FIELDS} fields`);
    return;
  }
  clarify.fields.forEach((field, i) => {
    const at = `clarify.fields[${i}]`;
    if (!isObject(field)) {
      errors.push(`${at}: must be an object with 'name' and 'label'`);
      return;
    }
    if (typeof field.name !== "string" || field.name.trim() === "" || /\s/.test(field.name.trim())) {
      errors.push(`${at}.name: must be a non-empty string without spaces`);
    }
    if (typeof field.label !== "string" || field.label.trim() === "") {
      errors.push(`${at}.label: must be a non-empty string`);
    }
    if (field.type !== undefined && !CLARIFY_FIELD_TYPES.has(field.type)) {
      errors.push(`${at}.type: must be one of ${[...CLARIFY_FIELD_TYPES].join(", ")}`);
    }
    if (field.required !== undefined && typeof field.required !== "boolean") {
      errors.push(`${at}.required: must be a boolean`);
    }
    if (field.default !== undefined && typeof field.default !== "string" && typeof field.default !== "number") {
      errors.push(`${at}.default: must be a string or a number`);
    }
    if (field.placeholder !== undefined && typeof field.placeholder !== "string") {
      errors.push(`${at}.placeholder: must be a string`);
    }
  });
}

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
  const hasClarify = "clarify" in value;
  if ([hasAction, hasFinal, hasClarify].filter(Boolean).length !== 1) {
    errors.push("reply: exactly one of 'action', 'final' or 'clarify' must be present");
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
  if (hasClarify) validateClarify(value.clarify, errors);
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
