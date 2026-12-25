// src/sources/portfolio-store.js — holdings live only in chrome.storage.local.
// They are never sent anywhere in this tier.
export const PORTFOLIO_KEY = "el:portfolio";

function storageFor(deps) {
  if (deps?.storage) return deps.storage;
  if (typeof chrome !== "undefined" && chrome?.storage?.local) return chrome.storage.local;
  return null;
}

export async function loadPortfolio(deps = {}) {
  const storage = storageFor(deps);
  if (!storage) return [];
  try {
    const result = await storage.get(PORTFOLIO_KEY);
    return Array.isArray(result?.[PORTFOLIO_KEY]) ? result[PORTFOLIO_KEY] : [];
  } catch { return []; }
}

export async function savePortfolio(holdings, deps = {}) {
  const storage = storageFor(deps);
  if (!storage) return false;
  try {
    await storage.set({ [PORTFOLIO_KEY]: Array.isArray(holdings) ? holdings : [] });
    return true;
  } catch { return false; }
}
