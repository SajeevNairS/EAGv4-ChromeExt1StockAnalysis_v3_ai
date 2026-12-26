// src/sources/settings.js — user settings in chrome.storage.sync.
// Tier-one settings (benchmark, demo mode) and local-model settings live
// together under one key so the options page saves through one helper.
// Pure logic is kept here; the only chrome.* access is the default storage.
export const SETTINGS_KEY = "el:settings";

// Default token budget sent as `max_tokens` on every chat request. 32K
// leaves room for the full fact sheet / agent trace without the server's
// (often much smaller) default cutting the reply short. Lower it in
// Settings if the local server's context window is smaller than this.
export const DEFAULT_MAX_TOKENS = 32768;

export const DEFAULT_SETTINGS = {
  benchmark: "SPY",
  demoMode: false,
  baseUrl: "http://localhost:11434/v1/chat/completions",
  model: "",
  temperature: 0,
  maxTokens: DEFAULT_MAX_TOKENS,
};

function storageFor(deps) {
  if (deps?.storage) return deps.storage;
  if (typeof chrome !== "undefined" && chrome?.storage?.sync) return chrome.storage.sync;
  return null;
}

// Merge stored values over the defaults. Only the known keys are kept, so
// a stale key never leaks into getModelConfig().
export function mergeSettings(stored) {
  const merged = { ...DEFAULT_SETTINGS };
  if (stored && typeof stored === "object") {
    if (typeof stored.benchmark === "string" && stored.benchmark.trim()) {
      merged.benchmark = stored.benchmark.trim().toUpperCase();
    }
    if (typeof stored.demoMode === "boolean") merged.demoMode = stored.demoMode;
    if (typeof stored.baseUrl === "string" && stored.baseUrl.trim()) {
      merged.baseUrl = stored.baseUrl.trim();
    }
    if (typeof stored.model === "string") merged.model = stored.model.trim();
    if (Number.isFinite(stored.temperature)) merged.temperature = stored.temperature;
    if (Number.isFinite(stored.maxTokens) && stored.maxTokens > 0) merged.maxTokens = Math.floor(stored.maxTokens);
  }
  return merged;
}

export async function getSettings(deps = {}) {
  const storage = storageFor(deps);
  if (!storage) return { ...DEFAULT_SETTINGS };
  try {
    const result = await storage.get(SETTINGS_KEY);
    return mergeSettings(result?.[SETTINGS_KEY]);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(partial, deps = {}) {
  const storage = storageFor(deps);
  if (!storage || !partial || typeof partial !== "object") return false;
  try {
    // Merge over the current settings so saving one field never clobbers
    // another (e.g. saving the model must not reset the benchmark).
    const current = await getSettings(deps);
    const next = mergeSettings({ ...current, ...partial });
    await storage.set({ [SETTINGS_KEY]: next });
    return true;
  } catch {
    return false;
  }
}

export async function getModelConfig(deps = {}) {
  const settings = await getSettings(deps);
  return { baseUrl: settings.baseUrl, model: settings.model, temperature: settings.temperature, maxTokens: settings.maxTokens };
}

// True only when a model name has been entered. No network call: a model
// name being present does not prove the server is reachable.
export async function isModelConfigured(deps = {}) {
  const settings = await getSettings(deps);
  return typeof settings.model === "string" && settings.model.trim().length > 0;
}
