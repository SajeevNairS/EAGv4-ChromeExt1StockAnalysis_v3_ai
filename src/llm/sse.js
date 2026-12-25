// src/llm/sse.js — incremental Server-Sent Events parser. Network
// chunks split at arbitrary byte offsets, so lines are buffered until
// a newline arrives; a partial line is never returned early.
export function createSSEParser() {
  let buffer = "";

  function handleLine(line) {
    if (line === "" || line.startsWith(":")) return null; // blank line or comment
    if (!line.startsWith("data:")) return null; // junk line: ignore, never throw
    let payload = line.slice("data:".length);
    if (payload.startsWith(" ")) payload = payload.slice(1);
    return payload;
  }

  function push(chunk) {
    if (typeof chunk !== "string" || chunk === "") return [];
    buffer += chunk;
    const payloads = [];
    let index;
    while ((index = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, index).replace(/\r$/, "");
      buffer = buffer.slice(index + 1);
      const payload = handleLine(line);
      if (payload !== null) payloads.push(payload);
    }
    return payloads;
  }

  function flush() {
    if (buffer === "") return [];
    const line = buffer.replace(/\r$/, "");
    buffer = "";
    const payload = handleLine(line);
    return payload === null ? [] : [payload];
  }

  return { push, flush };
}
