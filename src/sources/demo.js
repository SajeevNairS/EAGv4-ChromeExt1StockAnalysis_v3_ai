// src/sources/demo.js — fixture mode. Demo mode makes NO network calls;
// everything comes from data/fixtures/*.json and the UI shows a Demo badge.
import { buildAnnualSeries, annualEntries } from "../lib/series.js";
import { METRIC_TAGS } from "./fundamentals.js";

// Settings live in src/sources/settings.js (benchmark, demo mode, and
// the local-model fields). Re-exported here so existing imports keep
// working; new code should import from settings.js directly.
export {
  SETTINGS_KEY,
  DEFAULT_SETTINGS,
  getSettings,
  saveSettings,
  getModelConfig,
  isModelConfigured,
} from "./settings.js";

export async function isDemoMode(deps = {}) {
  return (await getSettings(deps)).demoMode;
}

export function fixtureUrl(path, deps) {
  if (deps?.fixtureUrl) return deps.fixtureUrl(path);
  if (typeof chrome !== "undefined" && chrome?.runtime?.getURL) return chrome.runtime.getURL(path);
  return path;
}

async function fetchFixtureJson(path, deps = {}) {
  const doFetch = deps?.fetchFn ?? globalThis.fetch;
  if (typeof doFetch !== "function") return { ok: false, reason: "fetch_unavailable" };
  try {
    const response = await doFetch(fixtureUrl(path, deps));
    if (!response?.ok) return { ok: false, reason: "fixture_not_found", detail: `HTTP ${response?.status ?? "unknown"}` };
    return { ok: true, json: await response.json() };
  } catch (err) {
    return { ok: false, reason: "fixture_error", detail: err?.message ?? String(err) };
  }
}

export async function loadDemoPrices(symbol, deps = {}) {
  const ticker = String(symbol ?? "").toUpperCase();
  const result = await fetchFixtureJson(`data/fixtures/prices-${ticker}.json`, deps);
  if (!result.ok) return { ok: false, reason: result.reason, detail: result.detail ?? `No demo fixture for ${ticker} (demo ships AAPL and SPY).` };
  const candles = result.json?.candles ?? result.json;
  if (!Array.isArray(candles) || candles.length === 0) return { ok: false, reason: "no_demo_data" };
  return { ok: true, candles, from_cache: false, demo: true };
}

export async function loadDemoTickerMap(deps = {}) {
  const result = await fetchFixtureJson("data/fixtures/tickers.json", deps);
  if (!result.ok) return { ok: false, reason: result.reason };
  return { ok: true, map: result.json?.map ?? result.json };
}

export async function loadDemoFacts(ticker, deps = {}) {
  const result = await fetchFixtureJson(`data/fixtures/facts-${String(ticker ?? "").toUpperCase()}.json`, deps);
  if (!result.ok) return { ok: false, reason: result.reason, detail: `No demo fundamentals for ${ticker} (demo ships AAPL).` };
  return result;
}

export async function loadDemoSubmissions(ticker, deps = {}) {
  if (String(ticker ?? "").toUpperCase() !== "AAPL") return { ok: false, reason: "no_demo_data" };
  return {
    ok: true,
    data: {
      name: "Apple Inc.", sic: "3571", sicDescription: "Computer and Office Equipment",
      fiscalYearEnd: "0930", filings: [
        { accessionNumber: "0000320193-24-000110", filingDate: "2024-11-01", form: "8-K", primaryDocument: "aapl-20241101.htm", items: ["2.02", "9.01"] },
        { accessionNumber: "0000320193-24-000098", filingDate: "2024-11-01", form: "10-K", primaryDocument: "aapl-20240928.htm", items: [] },
      ],
    },
  };
}

/** Assemble demo fundamentals in the exact shape assembleFundamentals returns. */
export async function assembleDemoFundamentals(ticker, deps = {}) {
  const loaded = await loadDemoFacts(ticker, deps);
  if (!loaded.ok) return { ok: false, reason: loaded.reason, detail: loaded.detail };
  const concepts = loaded.json?.concepts ?? loaded.json;
  const metrics = {};
  for (const [key, chain] of Object.entries(METRIC_TAGS)) {
    let found = null;
    const tried = [];
    for (const tag of chain) {
      tried.push(tag);
      const concept = concepts[tag];
      if (concept) {
        const series = buildAnnualSeries(concept, tag);
        if (series.length > 0) { found = { metric: key, available: true, tag, series, tried }; break; }
      }
    }
    if (!found) metrics[key] = { metric: key, available: false, tag: null, series: [], tried };
    else metrics[key] = found;
  }
  const fys = Object.values(metrics).flatMap((m) => (m.available ? m.series.map((e) => e.fy).filter(Number.isFinite) : []));
  return { ok: true, metrics, latestFy: fys.length ? Math.max(...fys) : null, demo: true };
}

export { annualEntries };
