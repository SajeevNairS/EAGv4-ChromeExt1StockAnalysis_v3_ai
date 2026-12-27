// src/sources/sec-source.js — SEC ticker map, submissions, XBRL concepts.
// Only network caller for SEC data. Fetch + storage are injectable for tests.
import { getCached, setCached, CACHE_TTL } from "./cache.js";
import { parseItemCodes } from "../lib/eight-k.js";

// Resolve a user-entered symbol against a ticker map (fetchTickerMap's `map`).
// company_tickers.json only lists SEC registrants (ticker -> CIK). Most ETFs
// (SPYM, QQQ, VOO, VTI, ...) are series of a trust with no per-ticker CIK and
// no 10-K/XBRL, so they are absent by design — not because the symbol is bad.
// Return a price-only company (cik: null) for those instead of throwing, so
// the caller can still load prices (Stooq/Yahoo) and the price-based tabs.
// A genuinely invalid symbol is only rejected later, when both price sources
// come back empty. Returns null only for an empty/blank symbol.
export function lookupTicker(map, ticker) {
  const key = String(ticker ?? "").trim().toUpperCase();
  if (!key) return null;
  const found = map?.[key];
  if (found) return { ticker: key, ...found, priceOnly: false };
  return { ticker: key, cik: null, name: key, priceOnly: true };
}

export const SEC_USER_AGENT = "EquityLens/0.1 (educational project)";
export function padCik(cik) {
  return String(cik ?? "").replace(/\D/g, "").padStart(10, "0");
}
function doFetchFor(deps) {
  return deps?.fetchFn ?? globalThis.fetch;
}
async function request(deps, url) {
  const doFetch = doFetchFor(deps);
  if (typeof doFetch !== "function") return { ok: false, reason: "network_error", detail: "fetch is unavailable" };
  try {
    return { ok: true, response: await doFetch(url, { headers: { "User-Agent": SEC_USER_AGENT, Accept: "application/json" } }) };
  } catch (err) {
    return { ok: false, reason: "network_error", detail: err?.message ?? String(err) };
  }
}

export async function fetchTickerMap(deps = {}) {
  const cacheDeps = deps.storage ? { storage: deps.storage } : {};
  const cached = await getCached("el:tickmap", cacheDeps);
  if (cached && typeof cached === "object") return { ok: true, map: cached };
  const { ok, response, reason, detail } = await request(deps, "https://www.sec.gov/files/company_tickers.json");
  if (!ok) return { ok: false, reason, detail };
  if (!response?.ok) return { ok: false, reason: "http_error", detail: `HTTP ${response.status}` };
  try {
    const json = await response.json();
    const map = {};
    for (const entry of Object.values(json ?? {})) {
      if (entry?.ticker && entry?.cik_str !== undefined) {
        map[String(entry.ticker).toUpperCase()] = { cik: padCik(entry.cik_str), name: entry.title ?? null };
      }
    }
    await setCached("el:tickmap", map, CACHE_TTL.tickerMap, cacheDeps).catch(() => {});
    return { ok: true, map };
  } catch (err) {
    return { ok: false, reason: "parse_error", detail: err?.message ?? String(err) };
  }
}

export async function fetchSubmissions(cik, deps = {}) {
  const normalized = padCik(cik);
  if (!normalized || /^0+$/.test(normalized)) return { ok: false, reason: "invalid_cik" };
  const cacheDeps = deps.storage ? { storage: deps.storage } : {};
  const cached = await getCached(`el:sub:${normalized}`, cacheDeps);
  if (cached && typeof cached === "object") return { ok: true, data: cached };
  const { ok, response, reason, detail } = await request(deps, `https://data.sec.gov/submissions/CIK${normalized}.json`);
  if (!ok) return { ok: false, reason, detail };
  if (!response?.ok) return { ok: false, reason: "http_error", detail: `HTTP ${response.status}` };
  try {
    const json = await response.json();
    const recent = json?.filings?.recent ?? {};
    // EDGAR's recent arrays use singular keys (accessionNumber, filingDate,
    // primaryDocument) and `items` is a comma-joined string such as
    // "8.01,9.01" (empty for non-8-K filings). Reading the plural forms
    // silently produced zero filings, so normalize to the shape callers use:
    // one object per filing, items as an array of item-code strings.
    const count = Array.isArray(recent.accessionNumber) ? recent.accessionNumber.length : 0;
    const filings = Array.from({ length: count }, (_, i) => ({
      accessionNumber: recent.accessionNumber?.[i] ?? null,
      filingDate: recent.filingDate?.[i] ?? null,
      form: recent.form?.[i] ?? null,
      primaryDocument: recent.primaryDocument?.[i] ?? null,
      items: parseItemCodes(recent.items?.[i]),
    }));
    const data = {
      name: json.name ?? json.entityName ?? null,
      sic: json.sic ?? null,
      sicDescription: json.sicDescription ?? null,
      fiscalYearEnd: json.fiscalYearEnd ?? null,
      filings,
    };
    await setCached(`el:sub:${normalized}`, data, CACHE_TTL.submissions, cacheDeps).catch(() => {});
    return { ok: true, data };
  } catch (err) {
    return { ok: false, reason: "parse_error", detail: err?.message ?? String(err) };
  }
}

const CONCEPT_UNITS = ["USD", "USD/shares", "shares"];

export async function fetchConcept(cik, tag, deps = {}) {
  const normalized = padCik(cik);
  const cacheDeps = deps.storage ? { storage: deps.storage } : {};
  const cacheKey = `el:con:${normalized}:${tag}`;
  const cached = await getCached(cacheKey, cacheDeps);
  if (Array.isArray(cached)) return { ok: true, entries: cached };
  const { ok, response, reason, detail } = await request(deps, `https://data.sec.gov/api/xbrl/companyconcept/CIK${normalized}/us-gaap/${encodeURIComponent(tag)}.json`);
  if (!ok) return { ok: false, reason, detail };
  if (response?.status === 404) {
    await setCached(cacheKey, [], CACHE_TTL.concept, cacheDeps).catch(() => {});
    return { ok: true, entries: [] }; // a missing tag is normal, not an error
  }
  if (!response?.ok) return { ok: false, reason: "http_error", detail: `HTTP ${response.status}` };
  try {
    const json = await response.json();
    const units = json?.units ?? {};
    // USD first; EPS uses USD/shares and share counts use "shares" in real filings.
    const raw = CONCEPT_UNITS.map((u) => units[u]).find((v) => Array.isArray(v))
      ?? Object.values(units).find((v) => Array.isArray(v)) ?? [];
    const entries = raw
      .filter((e) => e && Number.isFinite(e.val))
      .map((e) => ({ start: e.start ?? null, end: e.end ?? null, val: e.val, fy: e.fy ?? null, fp: e.fp ?? null, form: e.form ?? null, filed: e.filed ?? null, accn: e.accn ?? null }));
    await setCached(cacheKey, entries, CACHE_TTL.concept, cacheDeps).catch(() => {});
    return { ok: true, entries };
  } catch (err) {
    return { ok: false, reason: "parse_error", detail: err?.message ?? String(err) };
  }
}
