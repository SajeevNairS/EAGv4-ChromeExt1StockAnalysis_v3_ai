// src/sources/watchlist-store.js — watchlist tickers live only in
// chrome.storage.local, alongside the portfolio. Never sent anywhere.
import { normalizeWatchlist } from "../lib/watchlist.js";

export const WATCHLIST_KEY = "el:watchlist";

function storageFor(deps) {
  if (deps?.storage) return deps.storage;
  if (typeof chrome !== "undefined" && chrome?.storage?.local) return chrome.storage.local;
  return null;
}

export async function loadWatchlist(deps = {}) {
  const storage = storageFor(deps);
  if (!storage) return [];
  try {
    const result = await storage.get(WATCHLIST_KEY);
    return normalizeWatchlist(result?.[WATCHLIST_KEY]);
  } catch { return []; }
}

export async function saveWatchlist(tickers, deps = {}) {
  const storage = storageFor(deps);
  if (!storage) return false;
  try {
    await storage.set({ [WATCHLIST_KEY]: normalizeWatchlist(tickers) });
    return true;
  } catch { return false; }
}
