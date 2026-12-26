// src/llm/client.js — one streaming chat request against an
// OpenAI-compatible local endpoint. The transport (fetchFn) is injected
// by the caller so this module never owns a network call and can be
// tested with a fake response. No chrome/window/document access.
import { createSSEParser } from "./sse.js";
import { DEFAULT_MAX_TOKENS } from "../sources/settings.js";

function isAbortError(err) {
  return err?.name === "AbortError" || err?.code === 20;
}

function errorMessage(err) {
  return err?.message ?? String(err);
}

// Accept either the full chat-completions URL or the OpenAI-compatible base
// URL (e.g. http://localhost:8000/v1/): normalize to .../chat/completions
// so entering the base URL in Settings works too. Mirrors eval/run-eval.mjs.
export function chatCompletionsUrl(baseUrl) {
  const base = String(baseUrl ?? "").replace(/\/+$/, "");
  return base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
}

// Stream one chat completion. Calls onDelta for each text fragment,
// onDone once when the stream ends, or onError once on a real failure.
// Resolves (never throws) in all cases; an aborted request is quiet.
export async function streamChat({ messages, settings, onDelta, onDone, onError, onUsage, signal, fetchFn } = {}) {
  const baseUrl = chatCompletionsUrl(settings?.baseUrl ?? "http://localhost:8000/v1/chat/completions");
  const model = settings?.model ?? "";
  const temperature = Number.isFinite(settings?.temperature) ? settings.temperature : 0;
  // 32K by default so long fact sheets / agent traces are not cut short by
  // the server's smaller built-in default; a valid stored value wins.
  const maxTokens = Number.isInteger(settings?.maxTokens) && settings.maxTokens > 0 ? settings.maxTokens : DEFAULT_MAX_TOKENS;
  const doFetch = fetchFn ?? globalThis.fetch;
  if (typeof doFetch !== "function") {
    onError?.(new Error(`No fetch implementation is available to call ${baseUrl}.`));
    return;
  }
  let response;
  try {
    response = await doFetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // stream_options asks OpenAI-compatible servers (vLLM, Ollama) to send a
      // trailing usage chunk; without it they stream text only and the token
      // counts in the report never populate.
      body: JSON.stringify({ model, messages, temperature, max_tokens: maxTokens, stream: true, stream_options: { include_usage: true } }),
      signal,
    });
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) return;
    onError?.(new Error(`${baseUrl}: ${errorMessage(err)}. Is the local model server running and does it allow this extension origin?`));
    return;
  }
  if (!response || typeof response.status !== "number") {
    onError?.(new Error(`${baseUrl}: the server returned an unreadable response.`));
    return;
  }
  if (response.status < 200 || response.status >= 300) {
    let detail = "";
    try {
      detail = typeof response.text === "function" ? await response.text() : "";
    } catch { /* keep the status alone */ }
    onError?.(new Error(`HTTP ${response.status}: ${String(detail).slice(0, 200)}`));
    return;
  }
  if (!response.body || typeof response.body.getReader !== "function") {
    onError?.(new Error(`${baseUrl}: the server did not return a streaming body.`));
    return;
  }
  const parser = createSSEParser();
  const decoder = new TextDecoder();
  let fullText = "";
  let unparsedFrames = 0;
  let usage;
  let doneCalled = false;
  const noteUsage = (frame) => {
    if (frame && typeof frame === "object" && frame.usage && typeof frame.usage === "object") {
      usage = frame.usage;
      onUsage?.(frame.usage);
    }
  };
  const finish = () => {
    if (doneCalled) return;
    doneCalled = true;
    onDone?.({ fullText, unparsedFrames, usage });
  };
  try {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const payloads = parser.push(decoder.decode(value, { stream: true }));
      for (const payload of payloads) {
        if (payload === "[DONE]") { finish(); return; }
        let frame;
        try { frame = JSON.parse(payload); } catch { unparsedFrames += 1; continue; }
        noteUsage(frame);
        const delta = frame?.choices?.[0]?.delta?.content;
        if (typeof delta === "string" && delta !== "") {
          fullText += delta;
          onDelta?.(delta);
        }
      }
    }
    for (const payload of parser.push(decoder.decode())) {
      if (payload === "[DONE]") { finish(); return; }
      try {
        const frame = JSON.parse(payload);
        noteUsage(frame);
        const delta = frame?.choices?.[0]?.delta?.content;
        if (typeof delta === "string" && delta !== "") { fullText += delta; onDelta?.(delta); }
      } catch { unparsedFrames += 1; }
    }
    for (const payload of parser.flush()) {
      if (payload === "[DONE]") { finish(); return; }
      try {
        const frame = JSON.parse(payload);
        noteUsage(frame);
        const delta = frame?.choices?.[0]?.delta?.content;
        if (typeof delta === "string" && delta !== "") { fullText += delta; onDelta?.(delta); }
      } catch { unparsedFrames += 1; }
    }
    finish();
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) return;
    onError?.(new Error(`${baseUrl}: the stream failed (${errorMessage(err)}).`));
  }
}

// Transport adapter for generateReport/scanArticle: resolves with the
// full reply text, rejects with the real error so the caller can report
// it instead of retrying a dead server.
export function makeStreamingTransport({ settings, fetchFn } = {}) {
  return (messages, callbacks = {}) => new Promise((resolve, reject) => {
    streamChat({
      messages,
      settings,
      fetchFn,
      signal: callbacks.signal,
      onDelta: callbacks.onDelta,
      onUsage: callbacks.onUsage,
      onDone: ({ fullText }) => resolve(fullText),
      onError: (err) => reject(err),
    });
  });
}
