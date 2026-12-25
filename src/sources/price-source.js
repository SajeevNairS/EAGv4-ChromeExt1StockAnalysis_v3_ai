// src/sources/price-source.js — daily prices. Only network caller for prices.
// Stooq is primary; the public Yahoo Finance chart API (the JS equivalent of
// yfinance's history, no login/cookies needed) is the fallback when Stooq
// fails, e.g. its HTTP 403 bot block. Yahoo's logged-in portfolio and news
// are deliberately NOT fetched — they require a Yahoo session and scraping
// them would need the user's cookies/credentials.
import { parseStooqCsv } from "../lib/csv.js";
import { parseYahooChart } from "../lib/yahoo-chart.js";
import { getCached, setCached, CACHE_TTL } from "./cache.js";
import { parseChallenge, solveChallenge, verifyWithStooq } from "./stooq-verify.js";

export function stooqSymbol(symbol) {
  const raw = String(symbol ?? "").trim();
  if (!raw) return "";
  return raw.includes(".") ? raw.toLowerCase() : `${raw.toLowerCase()}.us`;
}

const csvUrl = (symbol) => `https://stooq.com/q/d/l/?s=${encodeURIComponent(stooqSymbol(symbol))}&i=d`;
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// One CSV request, with one retry for transient failures (network errors,
// 429, 5xx). A 403 is never retried blindly — but the caller still inspects
// its body first: Stooq sometimes serves the proof-of-work challenge with a
// 403 status, and that challenge is solvable (see fetchPrices).
async function fetchCsvWithRetry(url, doFetch, sleep) {
  let lastResponse = null;
  let lastError = null;
  for (let attemptIndex = 0; attemptIndex < 2; attemptIndex += 1) {
    try {
      const response = await doFetch(url, { headers: { Accept: "text/csv" }, credentials: "include" });
      lastResponse = { status: response?.status ?? 0, ok: Boolean(response?.ok), text: await response.text() };
      if (lastResponse.ok || lastResponse.status === 403 || (lastResponse.status < 500 && lastResponse.status !== 429)) {
        return lastResponse;
      }
    } catch (err) {
      lastError = err;
    }
    if (attemptIndex === 0) await sleep(1000);
  }
  if (!lastResponse) throw lastError ?? new Error("fetch failed");
  return lastResponse;
}

async function storeIfOk(candles, cacheKey, useCache, cacheDeps, source) {
  if (useCache) await setCached(cacheKey, candles, CACHE_TTL.prices, cacheDeps).catch(() => {});
  return { ok: true, candles, from_cache: false, source };
}

// --- Yahoo Finance fallback (public chart API; no login, no cookies) ---
const YAHOO_HOSTS = ["query2.finance.yahoo.com", "query1.finance.yahoo.com"];
const yahooUrl = (host, symbol) => `https://${host}/v8/finance/chart/${encodeURIComponent(String(symbol ?? "").trim().toUpperCase())}?range=10y&interval=1d`;

async function readYahooJson(response) {
  if (typeof response?.json === "function") return response.json();
  return JSON.parse(await response.text());
}

async function fetchYahooPrices(symbol, doFetch) {
  let lastFailure = { ok: false, reason: "yahoo_unavailable", detail: "Yahoo Finance did not return price data." };
  for (const host of YAHOO_HOSTS) {
    let response;
    try {
      response = await doFetch(yahooUrl(host, symbol), { headers: { Accept: "application/json" }, credentials: "omit" });
    } catch (err) {
      lastFailure = { ok: false, reason: "network_error", detail: err?.message ?? String(err) };
      continue; // try the other Yahoo host
    }
    if (!response?.ok) {
      lastFailure = {
        ok: false,
        reason: response?.status === 404 ? "yahoo_no_data" : "http_error",
        detail: `Yahoo Finance HTTP ${response?.status ?? "unknown"}`,
      };
      if (response?.status === 429 || response?.status >= 500) continue; // rate-limited/down: try the other host
      return lastFailure;
    }
    let json;
    try { json = await readYahooJson(response); } catch {
      return { ok: false, reason: "invalid_json", detail: "Yahoo Finance returned a non-JSON response." };
    }
    const parsed = parseYahooChart(json);
    if (!parsed.ok) return { ok: false, reason: parsed.reason, detail: parsed.detail ?? "" };
    return { ok: true, candles: parsed.candles, from_cache: false, source: "yahoo" };
  }
  return lastFailure;
}

// Stooq's verification sets a 7-day cookie, so it only needs to be earned
// ONCE — yet a watchlist/portfolio load fires several fetchPrices calls at
// once, each seeing a challenge. Mining the proof-of-work five times over
// (each mining loop competes for the main thread) is what made the sidebar
// crawl. Share one in-flight verification per fetch function: concurrent
// callers await the same promise, and a successful one is cached for the
// rest of the page's life. Failures are cleared so a later call can retry.
const verificationByFetch = new WeakMap();
async function verifyStooqOnce(challenge, doFetch) {
  let pending = verificationByFetch.get(doFetch);
  if (!pending) {
    pending = (async () => {
      const nonce = await solveChallenge(challenge);
      return nonce !== null && (await verifyWithStooq(challenge, nonce, doFetch));
    })();
    verificationByFetch.set(doFetch, pending);
  }
  const verified = await pending;
  if (!verified) verificationByFetch.delete(doFetch);
  return verified;
}

async function fetchStooqPrices(symbol, { doFetch, sleep, cacheKey, useCache, cacheDeps }) {
    const url = csvUrl(symbol);
    let response = await fetchCsvWithRetry(url, doFetch, sleep);
    // Up to two challenge rounds: the first response may be a challenge
    // (HTTP 200 or 403), and a verified refetch may return a fresh one.
    // A 403 is only reported as stooq_blocked once its body has been checked
    // for a solvable challenge — otherwise a 403-challenge would be
    // misreported as a permanent block.
    for (let challengeRound = 0; challengeRound < 2; challengeRound += 1) {
      let challenge = null;
      if (response.ok) {
        const parsed = parseStooqCsv(response.text);
        if (parsed.ok) return storeIfOk(parsed.candles, cacheKey, useCache, cacheDeps, "stooq");
        // Not CSV — Stooq may have served its proof-of-work challenge page.
        challenge = parseChallenge(response.text);
        if (!challenge) return { ok: false, reason: parsed.reason, detail: parsed.detail ?? "" };
      } else {
        challenge = parseChallenge(response.text);
        if (!challenge) {
          if (response.status === 403) {
            return { ok: false, reason: "stooq_blocked", detail: "HTTP 403 — Stooq is blocking automated requests from this browser and served no solvable browser-verification challenge (not a rate limit; retrying will not help). Demo mode needs no network." };
          }
          return { ok: false, reason: "http_error", detail: `HTTP ${response.status}` };
        }
      }
      if (!(await verifyStooqOnce(challenge, doFetch))) {
        return { ok: false, reason: "challenge_failed", detail: "Stooq's browser-verification challenge could not be completed." };
      }
      // The 7-day auth cookie is now set (credentials: "include"); refetch.
      response = await fetchCsvWithRetry(url, doFetch, sleep);
    }
    return { ok: false, reason: "challenge_failed", detail: "Stooq's browser-verification challenge could not be completed." };
}

// --- Shared price-request gate ---------------------------------------------
// On startup the watchlist, portfolio and movers each used to fire their own
// batch of fetches at once — up to 15 concurrent price loads. Stooq answers
// bursts with its proof-of-work challenge and Yahoo with 429s, so one slow
// load turned into retries (and a full 10y download) per ticker. One gate
// for every fetchPrices network load caps concurrency at 3 and paces starts
// at least 200ms apart, so all panels share a single budget instead of
// racing each other. Cache hits never touch the gate.
export const PRICE_FETCH_CONCURRENCY = 3;
export const PRICE_FETCH_MIN_INTERVAL_MS = 200;

const priceGate = { active: 0, lastStart: 0, waiters: [] };

function acquirePriceSlot() {
  return new Promise((resolve) => {
    const tryAcquire = () => {
      if (priceGate.active >= PRICE_FETCH_CONCURRENCY) {
        priceGate.waiters.push(tryAcquire);
        return;
      }
      const waitMs = PRICE_FETCH_MIN_INTERVAL_MS - (Date.now() - priceGate.lastStart);
      if (waitMs > 0) {
        setTimeout(tryAcquire, waitMs);
        return;
      }
      priceGate.active += 1;
      priceGate.lastStart = Date.now();
      resolve();
    };
    tryAcquire();
  });
}

function releasePriceSlot() {
  priceGate.active = Math.max(0, priceGate.active - 1);
  priceGate.waiters.shift()?.();
}

async function withPriceSlot(fn) {
  await acquirePriceSlot();
  try {
    return await fn();
  } finally {
    releasePriceSlot();
  }
}

// The uncached network chain: Stooq (with challenge handling), then the
// Yahoo fallback. Always called through withPriceSlot.
async function fetchUncachedPrices(symbol, { doFetch, sleep, cacheKey, yahooCacheKey, useCache, cacheDeps }) {
  let stooqResult;
  try {
    stooqResult = await fetchStooqPrices(symbol, { doFetch, sleep, cacheKey, useCache, cacheDeps });
  } catch (err) {
    stooqResult = { ok: false, reason: "network_error", detail: err?.message ?? String(err) };
  }
  if (stooqResult.ok) return stooqResult;

  // Stooq failed (403 block, failed challenge, outage) — try Yahoo's public
  // chart API before giving up. Yahoo successes are cached separately so a
  // Yahoo fetch never masquerades as a Stooq entry.
  if (useCache) {
    const yahooCached = await getCached(yahooCacheKey, cacheDeps);
    if (Array.isArray(yahooCached) && yahooCached.length > 0) return { ok: true, candles: yahooCached, from_cache: true, source: "yahoo" };
  }
  let yahooResult;
  try { yahooResult = await fetchYahooPrices(symbol, doFetch); } catch (err) {
    yahooResult = { ok: false, reason: "network_error", detail: err?.message ?? String(err) };
  }
  if (yahooResult.ok) {
    if (useCache) await setCached(yahooCacheKey, yahooResult.candles, CACHE_TTL.prices, cacheDeps).catch(() => {});
    return yahooResult;
  }
  const detail = [stooqResult.detail, `Yahoo fallback: ${yahooResult.reason}${yahooResult.detail ? ` (${yahooResult.detail})` : ""}`]
    .filter(Boolean).join(" ") || `Prices unavailable from Stooq (${stooqResult.reason}) and Yahoo Finance (${yahooResult.reason}).`;
  return { ok: false, reason: stooqResult.reason, detail };
}

// In-flight loads keyed by symbol + cache mode, so a ticker requested by
// two panels at once (e.g. a holding that is also in the movers universe)
// downloads its 10y history once. Only identical fetch/storage callers
// share; sequential calls re-check the cache as before.
const inFlightPriceLoads = new Map();

export async function fetchPrices(symbol, options = {}) {
  const { useCache = true, fetchFn, storage, sleep = defaultSleep } = options;
  const cacheKey = `el:px:${String(symbol ?? "").toUpperCase()}`;
  const yahooCacheKey = `el:yx:${String(symbol ?? "").toUpperCase()}`;
  if (!String(symbol ?? "").trim()) return { ok: false, reason: "invalid_symbol" };
  const cacheDeps = storage ? { storage } : {};
  if (useCache) {
    const cached = await getCached(cacheKey, cacheDeps);
    // Legacy entries were written by the Stooq-only version of this module.
    if (Array.isArray(cached) && cached.length > 0) return { ok: true, candles: cached, from_cache: true, source: "stooq" };
  }
  const doFetch = fetchFn ?? globalThis.fetch;
  if (typeof doFetch !== "function") return { ok: false, reason: "network_error", detail: "fetch is unavailable" };

  const key = `${String(symbol).trim().toUpperCase()}|${useCache ? "cached" : "fresh"}`;
  const existing = inFlightPriceLoads.get(key);
  if (existing && existing.doFetch === doFetch && existing.storage === storage) return existing.promise;
  const promise = withPriceSlot(() => fetchUncachedPrices(symbol, { doFetch, sleep, cacheKey, yahooCacheKey, useCache, cacheDeps }));
  const entry = { doFetch, storage, promise };
  inFlightPriceLoads.set(key, entry);
  const forget = () => { if (inFlightPriceLoads.get(key) === entry) inFlightPriceLoads.delete(key); };
  promise.then(forget, forget);
  return promise;
}
