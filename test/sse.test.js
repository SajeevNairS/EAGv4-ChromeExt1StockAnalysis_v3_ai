import { test } from "node:test";
import assert from "node:assert/strict";
import { createSSEParser } from "../src/llm/sse.js";

test("a frame split across three chunks is returned once, whole", () => {
  const parser = createSSEParser();
  assert.deepEqual(parser.push('data: {"choices":'), []);
  assert.deepEqual(parser.push(' [{"delta": {"content": "Hel'), []);
  assert.deepEqual(parser.push('lo"}}]}\n\n'), ['{"choices": [{"delta": {"content": "Hello"}}]}']);
});

test("junk lines and comments are ignored without throwing", () => {
  const parser = createSSEParser();
  assert.deepEqual(parser.push(": keep-alive\njunk line\ndata: ok\n"), ["ok"]);
});

test("[DONE] is returned as a payload", () => {
  const parser = createSSEParser();
  assert.deepEqual(parser.push("data: [DONE]\n"), ["[DONE]"]);
});

test("CRLF line endings are handled", () => {
  const parser = createSSEParser();
  assert.deepEqual(parser.push("data: one\r\ndata: two\r\n"), ["one", "two"]);
});

test("flush returns a final unterminated line and clears the buffer", () => {
  const parser = createSSEParser();
  assert.deepEqual(parser.push("data: partial"), []);
  assert.deepEqual(parser.flush(), ["partial"]);
  assert.deepEqual(parser.flush(), []);
});

test("empty chunks return nothing", () => {
  const parser = createSSEParser();
  assert.deepEqual(parser.push(""), []);
});
