// src/sources/cache.js — chrome.storage.local cache with TTL and a 500 cap.
// Storage is injectable ({ get, set, remove, clear }) so Node tests can use
// an in-memory fake; in the extension it defaults to chrome.storage.local.
export const CACHE_TTL = Object.freeze({
  prices: 6 * 60 * 60 * 1000,
  tickerMap: 24 * 60 * 60 * 1000,
  submissions: 12 * 60 * 60 * 1000,
  concept: 24 * 60 * 60 * 1000,
  news: 15 * 60 * 1000,
});
export const CACHE_CAP = 500;

const memory = new Map();
const memoryStorage = {
  async get(keys) {
    if (Array.isArray(keys)) return Object.fromEntries(keys.filter((k) => memory.has(k)).map((k) => [k, memory.get(k)]));
    if (keys === null || keys === undefined) return Object.fromEntries(memory);
    return memory.has(keys) ? { [keys]: memory.get(keys) } : {};
  },
  async set(obj) { for (const [k, v] of Object.entries(obj)) memory.set(k, v); },
  async remove(keys) { for (const k of Array.isArray(keys) ? keys : [keys]) memory.delete(k); },
  async clear() { memory.clear(); },
};

function storageFor(deps) {
  if (deps?.storage) return deps.storage;
  if (typeof chrome !== "undefined" && chrome?.storage?.local) return chrome.storage.local;
  return memoryStorage;
}

// The raw entry ({ value, expiresAt, storedAt }) or null when absent or
// expired. Callers that need the age/expiry of a cached value use this;
// getCached() is the value-only convenience wrapper.
export async function getCachedEntry(key, deps = {}) {
  try {
    const storage = storageFor(deps);
    const result = await storage.get(key);
    const entry = result?.[key];
    if (!entry || typeof entry !== "object" || !("value" in entry)) return null;
    if (Number.isFinite(entry.expiresAt) && Date.now() > entry.expiresAt) {
      await storage.remove(key).catch(() => {});
      return null;
    }
    return entry;
  } catch { return null; }
}

export async function getCached(key, deps = {}) {
  const entry = await getCachedEntry(key, deps);
  return entry ? entry.value : null;
}

async function elKeys(storage) {
  try {
    const all = await storage.get(null);
    return Object.keys(all ?? {}).filter((k) => k.startsWith("el:"));
  } catch { return []; }
}

// enforceCap does a full storage scan — every el: entry, including 10y
// candle arrays — so running it on every quote write turned a cold
// watchlist/portfolio load into dozens of full scans. The cap is a safety
// valve, not a correctness rule: check at most every 25 writes.
let writesSinceCapCheck = 0;

export async function setCached(key, value, ttlMs, deps = {}) {
  const storage = storageFor(deps);
  const entry = { value, expiresAt: Date.now() + (Number.isFinite(ttlMs) ? ttlMs : CACHE_TTL.prices), storedAt: Date.now() };
  try {
    await storage.set({ [key]: entry });
    writesSinceCapCheck += 1;
    if (writesSinceCapCheck >= 25) {
      writesSinceCapCheck = 0;
      await enforceCap(storage);
    }
  } catch (err) {
    const message = String(err?.message ?? err ?? "");
    if (/quota/i.test(message)) {
      // Cheapest to refetch: drop price entries first, then retry once.
      const keys = (await elKeys(storage)).filter((k) => k.startsWith("el:px:"));
      if (keys.length) await storage.remove(keys).catch(() => {});
      await storage.set({ [key]: entry });
    } else throw err;
  }
}

async function enforceCap(storage) {
  const keys = await elKeys(storage);
  if (keys.length <= CACHE_CAP) return;
  const all = await storage.get(keys);
  const sorted = keys
    .map((k) => ({ key: k, storedAt: Number.isFinite(all?.[k]?.storedAt) ? all[k].storedAt : 0 }))
    .sort((a, b) => a.storedAt - b.storedAt);
  await storage.remove(sorted.slice(0, keys.length - CACHE_CAP).map((x) => x.key));
}

export async function clearCache(deps = {}) {
  const storage = storageFor(deps);
  const keys = await elKeys(storage);
  if (keys.length) await storage.remove(keys);
  return keys.length;
}

export async function cacheStats(deps = {}) {
  const storage = storageFor(deps);
  const keys = await elKeys(storage);
  return { count: keys.length, keys };
}
