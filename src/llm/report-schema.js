// src/llm/report-schema.js — the report contract. A model reply is
// accepted only if it matches REPORT_SCHEMA exactly, its citations point
// at fact-sheet paths within tolerance, and every number in its prose
// traces to the fact sheet. Pure validation only.
import { factSheetPaths } from "../lib/fact-sheet.js";
import { findUntracedNumbers, buildTraceError } from "../lib/number-trace.js";

export const PROSE_SECTIONS = [
  "executive_summary",
  "investment_thesis",
  "financial_performance",
  "balance_sheet_cash_flow",
  "valuation",
  "ownership_and_returns",
  "technical_position",
  "risks",
];

export const REPORT_SCHEMA = {
  type: "object",
  required: [
    "executive_summary",
    "investment_thesis",
    "financial_performance",
    "balance_sheet_cash_flow",
    "valuation",
    "ownership_and_returns",
    "technical_position",
    "risks",
    "verdict",
    "confidence",
    "citations",
  ],
  additionalProperties: false,
  properties: {
    executive_summary: { type: "string", minLength: 80, maxLength: 600 },
    investment_thesis: { type: "string", minLength: 120, maxLength: 1200 },
    financial_performance: { type: "string", minLength: 120, maxLength: 1200 },
    balance_sheet_cash_flow: { type: "string", minLength: 120, maxLength: 1200 },
    valuation: { type: "string", minLength: 120, maxLength: 1200 },
    ownership_and_returns: { type: "string", minLength: 80, maxLength: 1200 },
    technical_position: { type: "string", minLength: 80, maxLength: 1200 },
    risks: { type: "string", minLength: 120, maxLength: 1200 },
    verdict: { type: "string", enum: ["strong_buy", "buy", "hold", "caution", "avoid"] },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    citations: {
      type: "array",
      minItems: 1,
      maxItems: 12,
      items: {
        type: "object",
        required: ["metric", "value"],
        additionalProperties: false,
        properties: {
          metric: { type: "string" },
          value: { type: "number" },
        },
      },
    },
  },
};

const VERDICTS = new Set(REPORT_SCHEMA.properties.verdict.enum);

function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function contextAround(text, token) {
  const index = text.indexOf(token);
  if (index === -1) return "";
  return text.slice(Math.max(0, index - 40), Math.min(text.length, index + token.length + 40)).trim();
}

function validateCitations(citations, paths) {
  const errors = [];
  const validKeys = [...paths.keys()].sort().join(", ");
  citations.forEach((citation, index) => {
    if (!isPlainObject(citation)) {
      errors.push(`citations[${index}]: must be an object with exactly metric and value`);
      return;
    }
    const keys = Object.keys(citation);
    if (keys.length !== 2 || !("metric" in citation) || !("value" in citation)) {
      errors.push(`citations[${index}]: must have exactly the keys metric and value`);
      return;
    }
    if (typeof citation.metric !== "string" || !citation.metric) {
      errors.push(`citations[${index}]: metric must be a non-empty string`);
      return;
    }
    if (typeof citation.value !== "number" || !Number.isFinite(citation.value)) {
      errors.push(`citations[${index}]: value must be a finite number`);
      return;
    }
    if (!paths.has(citation.metric)) {
      errors.push(`citations[${index}]: metric "${citation.metric}" is not a key in the fact sheet. Valid keys: ${validKeys}`);
      return;
    }
    const actual = paths.get(citation.metric);
    const tolerance = Math.abs(actual) * 0.005;
    if (Math.abs(citation.value - actual) > tolerance) {
      errors.push(`citations[${index}]: value ${citation.value} does not match the fact sheet value ${actual} for "${citation.metric}" (within 0.5%)`);
    }
  });
  return errors;
}

// Returns an array of error strings; empty means the report is valid.
// Every problem is reported, not just the first.
export function validateReport(value, factSheet) {
  if (!isPlainObject(value)) return ["report: must be a JSON object matching REPORT_SCHEMA"];
  const errors = [];
  for (const key of Object.keys(value)) {
    if (!REPORT_SCHEMA.required.includes(key)) {
      errors.push(`${key}: unexpected property; only the ${REPORT_SCHEMA.required.length} schema keys are allowed`);
    }
  }
  for (const key of REPORT_SCHEMA.required) {
    if (!(key in value)) errors.push(`${key}: is required`);
  }
  for (const section of PROSE_SECTIONS) {
    if (!(section in value)) continue;
    const spec = REPORT_SCHEMA.properties[section];
    const text = value[section];
    if (typeof text !== "string") {
      errors.push(`${section}: must be a string of ${spec.minLength}-${spec.maxLength} characters`);
      continue;
    }
    if (text.length < spec.minLength) errors.push(`${section}: is ${text.length} characters, below the minimum of ${spec.minLength}`);
    if (text.length > spec.maxLength) errors.push(`${section}: is ${text.length} characters, above the maximum of ${spec.maxLength}`);
  }
  if ("verdict" in value && !VERDICTS.has(value.verdict)) {
    errors.push(`verdict: must be one of ${[...VERDICTS].join(", ")}`);
  }
  if ("confidence" in value) {
    if (typeof value.confidence !== "number" || !Number.isFinite(value.confidence)) {
      errors.push("confidence: must be a number between 0 and 1");
    } else if (value.confidence < 0 || value.confidence > 1) {
      errors.push(`confidence: ${value.confidence} is outside the range 0-1`);
    } else if (value.verdict === "strong_buy" && value.confidence < 0.5) {
      errors.push(`confidence: strong_buy requires confidence of at least 0.5, got ${value.confidence}`);
    }
  }
  const paths = factSheetPaths(factSheet);
  if ("citations" in value) {
    if (!Array.isArray(value.citations)) {
      errors.push("citations: must be an array of 1-12 citations");
    } else {
      if (value.citations.length < 1) errors.push("citations: at least one citation is required");
      if (value.citations.length > 12) errors.push(`citations: ${value.citations.length} citations, above the maximum of 12`);
      errors.push(...validateCitations(value.citations, paths));
    }
  }
  // Number trace: every figure in every prose section must come from
  // the fact sheet. The verdict and citations are checked separately.
  for (const section of PROSE_SECTIONS) {
    const text = value[section];
    if (typeof text !== "string") continue;
    for (const token of findUntracedNumbers(text, factSheet)) {
      errors.push(`${section}: ${buildTraceError([token], factSheet, contextAround(text, token))}`);
    }
  }
  return errors;
}

export function buildReportRetryMessage(errors) {
  const list = (Array.isArray(errors) ? errors : [errors]).map((e) => `- ${e}`).join("\n");
  return [
    "Your previous reply failed validation:",
    list,
    "Reply again with JSON only, correcting every error above. Use only numbers from the fact sheet, cite fact-sheet key paths exactly, and do not add any other properties.",
  ].join("\n");
}

