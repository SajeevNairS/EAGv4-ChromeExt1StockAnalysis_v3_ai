import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchPrices, stooqSymbol } from "../src/sources/price-source.js";

function fakeStorage() {
  const map = new Map();
  return {
    map,
    async get(keys) {
      if (Array.isArray(keys)) return Object.fromEntries(keys.filter((k) => map.has(k)).map((k) => [k, map.get(k)]));
      if (keys === null || keys === undefined) return Object.fromEntries(map);
      return map.has(keys) ? { [keys]: map.get(keys) } : {};
    },
    async set(obj) { for (const [k, v] of Object.entries(obj)) map.set(k, v); },
    async remove(keys) { for (const k of Array.isArray(keys) ? keys : [keys]) map.delete(k); },
    async clear() { map.clear(); },
  };
}

const textResponse = (text, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => text });
const jsonResponse = (json, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => json, text: async () => JSON.stringify(json) });
const CSV = "Date,Open,High,Low,Close,Volume\n2024-01-02,100,101,99,100.5,1000\n2024-01-03,100.5,102,100,101.5,1200\n";
const YAHOO_CHART = {
  chart: {
    result: [{
      meta: { exchangeTimezoneName: "America/New_York", symbol: "NVDA" },
      timestamp: [1704186600, 1704273000],
      indicators: { quote: [{ open: [100, 101], high: [102, 103], low: [99, 100], close: [100.5, 101.5], volume: [1000, 1200] }] },
    }],
    error: null,
  },
};
// Routes by host so a Stooq failure can be paired with a Yahoo result.
const routeFetch = (handlers) => async (url, init = {}) => {
  if (url.includes("stooq.com")) return handlers.stooq(url, init);
  if (url.includes("query2.finance.yahoo.com")) return handlers.query2?.(url, init) ?? handlers.yahoo(url, init);
  if (url.includes("query1.finance.yahoo.com")) return handlers.query1?.(url, init) ?? handlers.yahoo(url, init);
  throw new Error(`unexpected URL ${url}`);
};
// Difficulty 1 so the real WebCrypto solve in the test finishes instantly.
const CHALLENGE_HTML = `<script>(async()=>{const c="testtoken123",d=1,t="0".repeat(d);const r=await fetch("/__verify",{method:"POST",body:"c="+encodeURIComponent(c)+"&n=0"})})();</script>`;
const noSleep = () => Promise.resolve();

test("stooqSymbol appends .us and lowercases", () => {
  assert.equal(stooqSymbol("NVDA"), "nvda.us");
  assert.equal(stooqSymbol("brk.b"), "brk.b");
  assert.equal(stooqSymbol(""), "");
});

test("direct CSV returns candles and caches them", async () => {
  let calls = 0;
  const fetchFn = async () => { calls += 1; return textResponse(CSV); };
  const storage = fakeStorage();
  const first = await fetchPrices("NVDA", { fetchFn, storage, sleep: noSleep });
  assert.equal(first.ok, true);
  assert.equal(first.candles.length, 2);
  assert.equal(first.candles[1].close, 101.5);
  const second = await fetchPrices("NVDA", { fetchFn, storage, sleep: noSleep });
  assert.equal(second.from_cache, true);
  assert.equal(calls, 1);
});

test("HTTP 403 is stooq_blocked, not retried on Stooq, then Yahoo fallback runs and also fails", async () => {
  let calls = 0;
  const fetchFn = async (url) => {
    calls += 1;
    return url.includes("stooq.com") ? textResponse("Access denied", 403) : textResponse("Forbidden", 403);
  };
  const r = await fetchPrices("NVDA", { fetchFn, storage: fakeStorage(), sleep: noSleep });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "stooq_blocked");
  assert.match(r.detail, /403/);
  assert.match(r.detail, /Yahoo fallback: http_error/);
  assert.equal(calls, 2); // one Stooq attempt + one Yahoo host (403 is not host-retried)
});

test("HTTP 500 retries once and can recover", async () => {
  let calls = 0;
  const fetchFn = async () => { calls += 1; return calls === 1 ? textResponse("boom", 500) : textResponse(CSV); };
  const r = await fetchPrices("NVDA", { fetchFn, storage: fakeStorage(), sleep: noSleep });
  assert.equal(r.ok, true);
  assert.equal(calls, 2);
});

test("persistent HTTP 500 is http_error (Yahoo fallback tried on both hosts)", async () => {
  let calls = 0;
  const r = await fetchPrices("NVDA", { fetchFn: async () => { calls += 1; return textResponse("boom", 500); }, storage: fakeStorage(), sleep: noSleep });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "http_error");
  assert.match(r.detail, /HTTP 500/);
  assert.match(r.detail, /Yahoo fallback: http_error/);
  assert.equal(calls, 4); // 2 Stooq retries + query2 + query1
});

test("network failures retry then report network_error (Yahoo hosts tried too)", async () => {
  let calls = 0;
  const fetchFn = async () => { calls += 1; throw new Error("socket gone"); };
  const r = await fetchPrices("NVDA", { fetchFn, storage: fakeStorage(), sleep: noSleep });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "network_error");
  assert.match(r.detail, /socket gone/);
  assert.equal(calls, 4); // 2 Stooq retries + query2 + query1
});

test("challenge flow: solve, verify, refetch returns candles", async () => {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push([url, init.method ?? "GET"]);
    if (url.endsWith("/__verify")) return textResponse("ok");
    const csvCalls = calls.filter(([u]) => u.includes("/q/d/l/")).length;
    return textResponse(csvCalls === 1 ? CHALLENGE_HTML : CSV);
  };
  const r = await fetchPrices("NVDA", { fetchFn, storage: fakeStorage(), sleep: noSleep });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.candles.length, 2);
  assert.deepEqual(calls.map(([, m]) => m), ["GET", "POST", "GET"]);
});

test("failed verification reports challenge_failed", async () => {
  const fetchFn = async (url) => (url.endsWith("/__verify") ? textResponse("no", 403) : textResponse(CHALLENGE_HTML));
  const r = await fetchPrices("NVDA", { fetchFn, storage: fakeStorage(), sleep: noSleep });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "challenge_failed");
});

test("HTTP 403 carrying a challenge is solved, not reported as stooq_blocked", async () => {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push([url, init.method ?? "GET"]);
    if (url.endsWith("/__verify")) return textResponse("ok");
    const csvCalls = calls.filter(([u]) => u.includes("/q/d/l/")).length;
    return textResponse(csvCalls === 1 ? CHALLENGE_HTML : CSV, csvCalls === 1 ? 403 : 200);
  };
  const r = await fetchPrices("NVDA", { fetchFn, storage: fakeStorage(), sleep: noSleep });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.candles.length, 2);
  assert.deepEqual(calls.map(([, m]) => m), ["GET", "POST", "GET"]);
});

test("HTTP 403 challenge with failed verification reports challenge_failed", async () => {
  const fetchFn = async (url) => (url.endsWith("/__verify") ? textResponse("no", 403) : textResponse(CHALLENGE_HTML, 403));
  const r = await fetchPrices("NVDA", { fetchFn, storage: fakeStorage(), sleep: noSleep });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "challenge_failed");
});

test("refetch still 403 (no challenge) after verification reports stooq_blocked", async () => {
  let csvCalls = 0;
  const fetchFn = async (url) => {
    if (url.endsWith("/__verify")) return textResponse("ok");
    csvCalls += 1;
    return textResponse(csvCalls === 1 ? CHALLENGE_HTML : "Access denied", csvCalls === 1 ? 403 : 403);
  };
  const r = await fetchPrices("NVDA", { fetchFn, storage: fakeStorage(), sleep: noSleep });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "stooq_blocked");
});

test("non-CSV, non-challenge body keeps the parser reason", async () => {
  const r = await fetchPrices("NVDA", { fetchFn: async () => textResponse("<html>oops</html>"), storage: fakeStorage(), sleep: noSleep });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "bad_header");
});

test("empty symbol is invalid without fetching", async () => {
  let calls = 0;
  const r = await fetchPrices("  ", { fetchFn: async () => { calls += 1; return textResponse(CSV); }, storage: fakeStorage(), sleep: noSleep });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "invalid_symbol");
  assert.equal(calls, 0);
});

test("Stooq 403 falls back to Yahoo chart and returns candles with source yahoo", async () => {
  let calls = 0;
  const fetchFn = routeFetch({
    stooq: async () => { calls += 1; return textResponse("Access denied", 403); },
    yahoo: async () => { calls += 1; return jsonResponse(YAHOO_CHART); },
  });
  const r = await fetchPrices("NVDA", { fetchFn, storage: fakeStorage(), sleep: noSleep });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.source, "yahoo");
  assert.equal(r.from_cache, false);
  assert.deepEqual(r.candles.map((c) => c.date), ["2024-01-02", "2024-01-03"]);
  assert.equal(calls, 2);
});

test("Yahoo 429 on query2 falls through to query1", async () => {
  const fetchFn = routeFetch({
    stooq: async () => textResponse("Access denied", 403),
    query2: async () => jsonResponse({}, 429),
    query1: async () => jsonResponse(YAHOO_CHART),
  });
  const r = await fetchPrices("NVDA", { fetchFn, storage: fakeStorage(), sleep: noSleep });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.source, "yahoo");
  assert.equal(r.candles.length, 2);
});

test("Yahoo fallback success is cached under its own key and reused", async () => {
  let yahooCalls = 0;
  const fetchFn = routeFetch({
    stooq: async () => textResponse("Access denied", 403),
    yahoo: async () => { yahooCalls += 1; return jsonResponse(YAHOO_CHART); },
  });
  const storage = fakeStorage();
  const first = await fetchPrices("NVDA", { fetchFn, storage, sleep: noSleep });
  assert.equal(first.source, "yahoo");
  const second = await fetchPrices("NVDA", { fetchFn, storage, sleep: noSleep });
  assert.equal(second.ok, true);
  assert.equal(second.from_cache, true);
  assert.equal(second.source, "yahoo");
  assert.equal(yahooCalls, 1); // second load: Stooq 403 again, Yahoo cache hit, no Yahoo request
});

test("Yahoo chart_error keeps the Stooq reason but names the fallback failure", async () => {
  const fetchFn = routeFetch({
    stooq: async () => textResponse("Access denied", 403),
    yahoo: async () => jsonResponse({ chart: { result: null, error: { code: "Not Found", description: "No data found" } } }),
  });
  const r = await fetchPrices("NVDA", { fetchFn, storage: fakeStorage(), sleep: noSleep });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "stooq_blocked");
  assert.match(r.detail, /Yahoo fallback: chart_error/);
});

test("concurrent loads of the same symbol share one network fetch", async () => {
  let calls = 0;
  const fetchFn = async () => { calls += 1; return textResponse(CSV); };
  const storage = fakeStorage();
  const results = await Promise.all([
    fetchPrices("NVDA", { fetchFn, storage, sleep: noSleep }),
    fetchPrices("NVDA", { fetchFn, storage, sleep: noSleep }),
  ]);
  assert.ok(results.every((r) => r.ok && r.candles.length === 2));
  assert.equal(calls, 1, "the second caller joins the in-flight load instead of downloading 10y again");
});

test("network loads are throttled by the shared price gate", async () => {
  let active = 0;
  let maxActive = 0;
  const fetchFn = async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 30));
    active -= 1;
    return textResponse(CSV);
  };
  const storage = fakeStorage();
  const symbols = ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF", "GGG", "HHH"];
  const results = await Promise.all(symbols.map((s) => fetchPrices(s, { fetchFn, storage, sleep: noSleep })));
  assert.ok(results.every((r) => r.ok), "all loads still succeed under the gate");
  assert.ok(maxActive <= 3, `expected at most 3 concurrent network loads, saw ${maxActive}`);
});

test("concurrent challenge responses share one verification", async () => {
  let verifyCalls = 0;
  let verified = false;
  const fetchFn = async (url) => {
    if (url.endsWith("/__verify")) {
      verifyCalls += 1;
      // Slow the verification so all three paced (200ms apart) first requests
      // land while it is still in flight — they must join the same promise.
      await new Promise((resolve) => setTimeout(resolve, 700));
      verified = true;
      return textResponse("ok");
    }
    // Model the real cookie: challenged until verified, CSV afterwards.
    return verified ? textResponse(CSV) : textResponse(CHALLENGE_HTML, 403);
  };
  const storage = fakeStorage();
  const results = await Promise.all([
    fetchPrices("NVDA", { fetchFn, storage, sleep: noSleep }),
    fetchPrices("AAPL", { fetchFn, storage, sleep: noSleep }),
    fetchPrices("MSFT", { fetchFn, storage, sleep: noSleep }),
  ]);
  assert.ok(results.every((r) => r.ok && r.candles.length === 2));
  assert.equal(verifyCalls, 1, "the 7-day cookie is earned once, not per ticker");
});

