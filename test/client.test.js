import { test } from "node:test";
import assert from "node:assert/strict";
import { streamChat, chatCompletionsUrl } from "../src/llm/client.js";

const SETTINGS = { baseUrl: "http://localhost:11434/v1/chat/completions", model: "llama3.1:8b", temperature: 0 };

function sseResponse(chunks, status = 200) {
  const encoder = new TextEncoder();
  let index = 0;
  return {
    status,
    body: {
      getReader() {
        return {
          async read() {
            if (index >= chunks.length) return { done: true, value: undefined };
            const value = encoder.encode(chunks[index]);
            index += 1;
            return { done: false, value };
          },
        };
      },
    },
    async text() { return "not found: model 'llama3.1:8b'"; },
  };
}

function frame(content) {
  return `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
}

test("streams deltas and reports the full text on [DONE]", async () => {
  const deltas = [];
  let done = null;
  await streamChat({
    messages: [{ role: "user", content: "hi" }],
    settings: SETTINGS,
    fetchFn: async (url, options) => {
      assert.equal(url, SETTINGS.baseUrl);
      const body = JSON.parse(options.body);
      assert.equal(body.model, "llama3.1:8b");
      assert.equal(body.stream, true);
      assert.deepEqual(body.stream_options, { include_usage: true });
      assert.equal(body.temperature, 0);
      assert.equal(body.max_tokens, 32768, "32K default when settings omit maxTokens");
      return sseResponse([frame("Hel"), frame("lo"), "data: [DONE]\n"]);
    },
    onDelta: (d) => deltas.push(d),
    onDone: (info) => { done = info; },
    onError: () => assert.fail("onError must not fire"),
  });
  assert.deepEqual(deltas, ["Hel", "lo"]);
  assert.equal(done.fullText, "Hello");
  assert.equal(done.unparsedFrames, 0);
});

test("chatCompletionsUrl normalizes base and full URLs", () => {
  assert.equal(chatCompletionsUrl("http://localhost:8000/v1/"), "http://localhost:8000/v1/chat/completions");
  assert.equal(chatCompletionsUrl("http://localhost:8000/v1"), "http://localhost:8000/v1/chat/completions");
  assert.equal(chatCompletionsUrl("http://localhost:8000/v1/chat/completions"), "http://localhost:8000/v1/chat/completions");
  assert.equal(chatCompletionsUrl("http://localhost:8000/v1/chat/completions/"), "http://localhost:8000/v1/chat/completions");
});

test("streamChat accepts the base URL and posts to /chat/completions", async () => {
  const seen = [];
  await streamChat({
    messages: [{ role: "user", content: "hi" }],
    settings: { ...SETTINGS, baseUrl: "http://127.0.0.1:8000/v1/" },
    fetchFn: async (url) => { seen.push(url); return sseResponse([frame("ok"), "data: [DONE]\n"]); },
    onError: () => assert.fail("onError must not fire"),
  });
  assert.deepEqual(seen, ["http://127.0.0.1:8000/v1/chat/completions"]);
});

test("an explicit maxTokens is sent, and an invalid one falls back to 32768", async () => {
  const seen = [];
  const capture = async (url, options) => {
    seen.push(JSON.parse(options.body).max_tokens);
    return sseResponse([frame("ok"), "data: [DONE]\n"]);
  };
  await streamChat({ messages: [], settings: { ...SETTINGS, maxTokens: 4096 }, fetchFn: capture, onError: () => assert.fail("onError must not fire") });
  await streamChat({ messages: [], settings: { ...SETTINGS, maxTokens: 0 }, fetchFn: capture, onError: () => assert.fail("onError must not fire") });
  await streamChat({ messages: [], settings: { ...SETTINGS, maxTokens: 8192.5 }, fetchFn: capture, onError: () => assert.fail("onError must not fire") });
  assert.deepEqual(seen, [4096, 32768, 32768]);
});

test("usage frames are reported via onUsage and onDone", async () => {
  const usageFrame = `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 } })}\n\n`;
  let seenUsage = null;
  let done = null;
  await streamChat({
    messages: [], settings: SETTINGS,
    fetchFn: async () => sseResponse([frame("Hi"), usageFrame, "data: [DONE]\n"]),
    onUsage: (u) => { seenUsage = u; },
    onDone: (info) => { done = info; },
    onError: () => assert.fail("onError must not fire"),
  });
  assert.deepEqual(seenUsage, { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 });
  assert.deepEqual(done.usage, { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 });
  assert.equal(done.fullText, "Hi");
});

test("malformed JSON frames are counted, not fatal", async () => {
  let done = null;
  await streamChat({
    messages: [], settings: SETTINGS,
    fetchFn: async () => sseResponse(["data: {not json}\n", frame("ok"), "data: [DONE]\n"]),
    onDone: (info) => { done = info; },
    onError: () => assert.fail("onError must not fire"),
  });
  assert.equal(done.fullText, "ok");
  assert.equal(done.unparsedFrames, 1);
});

test("non-2xx surfaces the real status and body", async () => {
  let error = null;
  let done = false;
  await streamChat({
    messages: [], settings: SETTINGS,
    fetchFn: async () => sseResponse([], 404),
    onDone: () => { done = true; },
    onError: (err) => { error = err; },
  });
  assert.equal(done, false);
  assert.match(error.message, /HTTP 404/);
  assert.match(error.message, /not found: model/);
});

test("network failure names the URL and suggests the server is down", async () => {
  let error = null;
  await streamChat({
    messages: [], settings: SETTINGS,
    fetchFn: async () => { throw new TypeError("fetch failed"); },
    onError: (err) => { error = err; },
  });
  assert.match(error.message, /localhost:11434/);
  assert.match(error.message, /Is the local model server running/);
});

test("an aborted request calls neither onDone nor onError", async () => {
  const controller = new AbortController();
  controller.abort();
  await streamChat({
    messages: [], settings: SETTINGS, signal: controller.signal,
    fetchFn: async () => { const err = new Error("aborted"); err.name = "AbortError"; throw err; },
    onDone: () => assert.fail("onDone must not fire"),
    onError: () => assert.fail("onError must not fire"),
  });
});
