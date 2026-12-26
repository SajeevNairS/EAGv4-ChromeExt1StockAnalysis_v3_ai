import { test } from "node:test";
import assert from "node:assert/strict";
import { getSettings, saveSettings, getModelConfig, isModelConfigured, DEFAULT_SETTINGS } from "../src/sources/settings.js";

function fakeStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    map,
    async get(key) {
      if (typeof key === "string") return map.has(key) ? { [key]: map.get(key) } : {};
      return Object.fromEntries(map);
    },
    async set(obj) { for (const [k, v] of Object.entries(obj)) map.set(k, v); },
  };
}

test("defaults when storage is empty", async () => {
  const s = await getSettings({ storage: fakeStorage() });
  assert.deepEqual(s, DEFAULT_SETTINGS);
});

test("default endpoint is this project's vLLM server", () => {
  assert.equal(DEFAULT_SETTINGS.baseUrl, "http://localhost:8000/v1/chat/completions");
});

test("stored values merge over defaults and unknown keys are dropped", async () => {
  const storage = fakeStorage({ "el:settings": { model: "llama3.1:8b", temperature: 0.2, junk: 1 } });
  const s = await getSettings({ storage });
  assert.equal(s.model, "llama3.1:8b");
  assert.equal(s.temperature, 0.2);
  assert.equal(s.benchmark, "SPY");
  assert.equal(s.baseUrl, DEFAULT_SETTINGS.baseUrl);
  assert.equal("junk" in s, false);
});

test("saveSettings merges without clobbering existing fields", async () => {
  const storage = fakeStorage();
  await saveSettings({ model: "llama3.1:8b", baseUrl: "http://localhost:11434/v1/chat/completions" }, { storage });
  await saveSettings({ benchmark: "QQQ" }, { storage });
  const s = await getSettings({ storage });
  assert.equal(s.benchmark, "QQQ");
  assert.equal(s.model, "llama3.1:8b", "saving the benchmark must not reset the model");
  assert.equal(s.temperature, 0);
});

test("getModelConfig returns only the model fields", async () => {
  const storage = fakeStorage({ "el:settings": { model: "m", temperature: 0.5, baseUrl: "http://127.0.0.1:1234/v1/chat/completions", maxTokens: 16384 } });
  assert.deepEqual(await getModelConfig({ storage }), {
    baseUrl: "http://127.0.0.1:1234/v1/chat/completions",
    model: "m",
    temperature: 0.5,
    maxTokens: 16384,
  });
});

test("maxTokens defaults to 32768 (32K) and stored values merge over it", async () => {
  assert.equal(DEFAULT_SETTINGS.maxTokens, 32768);
  assert.equal((await getSettings({ storage: fakeStorage() })).maxTokens, 32768);
  const stored = await getSettings({ storage: fakeStorage({ "el:settings": { maxTokens: 8192.9 } }) });
  assert.equal(stored.maxTokens, 8192, "fractional stored values are floored");
});

test("invalid maxTokens values fall back to the 32K default", async () => {
  for (const bad of [0, -1, NaN, "32768", null]) {
    const s = await getSettings({ storage: fakeStorage({ "el:settings": { maxTokens: bad } }) });
    assert.equal(s.maxTokens, 32768, `expected default for ${String(bad)}`);
  }
});

test("isModelConfigured is false by default and for whitespace-only models", async () => {
  assert.equal(await isModelConfigured({ storage: fakeStorage() }), false);
  assert.equal(await isModelConfigured({ storage: fakeStorage({ "el:settings": { model: "   " } }) }), false);
  assert.equal(await isModelConfigured({ storage: fakeStorage({ "el:settings": { model: "llama3.1:8b" } }) }), true);
});

test("no storage available returns defaults instead of throwing", async () => {
  assert.deepEqual(await getSettings({}), DEFAULT_SETTINGS);
  assert.equal(await saveSettings({ model: "x" }, {}), false);
});
