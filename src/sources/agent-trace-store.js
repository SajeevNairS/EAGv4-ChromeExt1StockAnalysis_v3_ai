// src/sources/agent-trace-store.js — completed agent runs retained in
// chrome.storage.local so the Agent tab can show what happened and why,
// days later. Mirrors report-cache.js / cache.js: storage is injectable
// ({ get, set, remove }) so Node tests can use an in-memory fake; in the
// extension it defaults to chrome.storage.local, and outside the
// extension to an in-memory map. Storage failures never throw — a trace
// is a convenience, not the answer itself.
export const AGENT_TRACE_KEY = "el:agent-traces";
export const AGENT_TRACE_MAX = 20;
export const AGENT_TRACE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const memory = new Map();
const memoryStorage = {
  async get(key) {
    return key === null || key === undefined ? Object.fromEntries(memory) : memory.has(key) ? { [key]: memory.get(key) } : {};
  },
  async set(obj) { for (const [k, v] of Object.entries(obj)) memory.set(k, v); },
  async remove(keys) { for (const k of Array.isArray(keys) ? keys : [keys]) memory.delete(k); },
};

function storageFor(deps) {
  if (deps?.storage) return deps.storage;
  if (typeof chrome !== "undefined" && chrome?.storage?.local) return chrome.storage.local;
  return memoryStorage;
}

function isValidEntry(entry) {
  return entry && typeof entry === "object"
    && typeof entry.id === "string" && entry.id !== ""
    && typeof entry.question === "string" && entry.question.trim() !== ""
    && Number.isFinite(entry.createdAt)
    && Array.isArray(entry.steps);
}

async function readAll(deps) {
  try {
    const result = await storageFor(deps).get(AGENT_TRACE_KEY);
    const list = result?.[AGENT_TRACE_KEY];
    return Array.isArray(list) ? list.filter(isValidEntry) : [];
  } catch { return []; }
}

function prune(list, now = Date.now()) {
  return list
    .filter((entry) => now - entry.createdAt <= AGENT_TRACE_TTL_MS)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, AGENT_TRACE_MAX);
}

// Save one completed run. Returns true when stored, false when rejected
// (no question / no steps) or storage failed.
export async function saveAgentTrace(entry, deps = {}) {
  if (!entry || typeof entry.question !== "string" || entry.question.trim() === "") return false;
  if (!Array.isArray(entry.steps) || entry.steps.length === 0) return false;
  const stored = {
    id: typeof entry.id === "string" && entry.id ? entry.id : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    question: entry.question.trim(),
    ticker: typeof entry.ticker === "string" && entry.ticker ? entry.ticker.toUpperCase() : null,
    createdAt: Number.isFinite(entry.createdAt) ? entry.createdAt : Date.now(),
    stopped: typeof entry.stopped === "string" ? entry.stopped : null,
    final: typeof entry.final === "string" ? entry.final : null,
    steps: entry.steps,
    usage: entry.usage ?? null,
    markdown: typeof entry.markdown === "string" ? entry.markdown : "",
  };
  try {
    const next = prune([stored, ...(await readAll(deps))]);
    await storageFor(deps).set({ [AGENT_TRACE_KEY]: next });
    return true;
  } catch { return false; }
}

// Newest first, expired and over-cap entries pruned on read.
export async function loadAgentTraces(deps = {}) {
  return prune(await readAll(deps));
}

export async function deleteAgentTrace(id, deps = {}) {
  if (typeof id !== "string" || !id) return false;
  try {
    const remaining = (await readAll(deps)).filter((entry) => entry.id !== id);
    await storageFor(deps).set({ [AGENT_TRACE_KEY]: remaining });
    return true;
  } catch { return false; }
}

export async function clearAgentTraces(deps = {}) {
  try {
    await storageFor(deps).remove(AGENT_TRACE_KEY);
    return true;
  } catch { return false; }
}
