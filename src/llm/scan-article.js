// src/llm/scan-article.js — one request, one validated reply, exactly
// one retry. Mirrors generate-report.js for article scans.
import { buildScanMessages } from "./prompts.js";
import { validateScan, normaliseScan, buildScanRetryMessage } from "./scan-schema.js";

function stripFences(text) {
  let cleaned = String(text ?? "").trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return cleaned.trim();
}

function asText(result) {
  if (typeof result === "string") return result;
  if (result && typeof result === "object" && typeof result.text === "string") return result.text;
  return "";
}

export async function scanArticle({ articleText, url, transport, onDelta, onAttempt, onRetry, signal } = {}) {
  if (typeof transport !== "function") return { ok: false, errors: ["transport: no transport supplied"], attempts: 0, raw: "" };
  const messages = buildScanMessages(articleText, url);
  let attempts = 0;
  let raw = "";
  const callTransport = async (msgs) => {
    attempts += 1;
    onAttempt?.(attempts);
    return asText(await transport(msgs, { onDelta, signal }));
  };
  try {
    raw = await callTransport(messages);
  } catch (err) {
    return { ok: false, errors: [`request failed: ${err?.message ?? String(err)}`], attempts, raw };
  }
  const firstErrors = parseAndValidate(raw, articleText);
  if (firstErrors.length === 0) {
    return { ok: true, scan: normaliseScan(JSON.parse(stripFences(raw))), attempts, errors: [], raw };
  }
  const retryMessages = [
    ...messages,
    { role: "assistant", content: raw },
    { role: "user", content: buildScanRetryMessage(firstErrors) },
  ];
  onRetry?.(firstErrors);
  try {
    raw = await callTransport(retryMessages);
  } catch (err) {
    return { ok: false, errors: [`request failed: ${err?.message ?? String(err)}`], attempts, raw };
  }
  const retryErrors = parseAndValidate(raw, articleText);
  if (retryErrors.length === 0) {
    return { ok: true, scan: normaliseScan(JSON.parse(stripFences(raw))), attempts, errors: [], raw };
  }
  return { ok: false, errors: retryErrors, attempts, raw };
}

function parseAndValidate(raw, articleText) {
  const cleaned = stripFences(raw);
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    return [`response was not valid JSON: ${String(err.message ?? err).slice(0, 100)}`];
  }
  return validateScan(parsed, articleText);
}
