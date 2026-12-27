import { test } from "node:test";
import assert from "node:assert/strict";
import { NEWS_FEEDS, IR_FEEDS, buildMatchers, fetchNews, fetchMarketNews } from "../src/sources/news.js";

function fakeStorage() {
  const map = new Map();
  return {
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

// routes: [urlSubstring, xmlString | { status } | "throw"] — first match wins.
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    for (const [match, body] of routes) {
      if (url.includes(match)) {
        if (body === "throw") throw new Error("network down");
        if (typeof body === "object") return { ok: false, status: body.status ?? 500, text: async () => "" };
        return { ok: true, status: 200, text: async () => body };
      }
    }
    return { ok: false, status: 404, text: async () => "" };
  };
  fn.calls = calls;
  return fn;
}

function rss(items) {
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${items.map((i) => `<item><title>${i.title}</title><link>${i.link}</link>${i.pubDate ? `<pubDate>${i.pubDate}</pubDate>` : ""}${i.description ? `<description>${i.description}</description>` : ""}</item>`).join("")}</channel></rss>`;
}

test("registry: every feed is https; per-ticker URLs carry the symbol", () => {
  assert.ok(NEWS_FEEDS.length >= 7);
  for (const feed of NEWS_FEEDS) {
    const url = typeof feed.url === "function" ? feed.url("NVDA") : feed.url;
    assert.match(url, /^https:\/\//);
  }
  assert.match(NEWS_FEEDS.find((f) => f.id === "yahoo").url("NVDA"), /s=NVDA/);
  assert.match(NEWS_FEEDS.find((f) => f.id === "google-news").url("NVDA"), /q=NVDA%20stock/);
  assert.deepEqual(Object.keys(IR_FEEDS).sort(), ["AMZN", "GOOG", "GOOGL", "META", "NVDA"]);
});

test("buildMatchers: ticker is a whole-word matcher, name tokens are capped", () => {
  const patterns = buildMatchers("NVDA", "NVIDIA CORPORATION");
  assert.equal(patterns.length, 2); // NVDA + NVIDIA (CORPORATION is a stopword)
  assert.ok(patterns.some((p) => p.test("NVDA beats estimates")));
  assert.ok(!patterns.some((p) => p.test("NVDAX ticker")));
  assert.equal(buildMatchers("AAPL", "Apple Inc.").length, 2);
});

test("fetchNews: per-ticker feeds pass through, general feeds are keyword-filtered, macro is separate", async () => {
  const fetchFn = fakeFetch([
    ["feeds.finance.yahoo.com", rss([{ title: "Yahoo NVDA story", link: "https://example.com/y1", pubDate: "Sun, 27 Dec 2026 02:00:00 +0000" }])],
    ["news.google.com", rss([{ title: "Google NVDA story", link: "https://example.com/g1", pubDate: "Sun, 27 Dec 2026 01:00:00 +0000" }])],
    ["www.cnbc.com", rss([
      { title: "NVIDIA expands factories", link: "https://example.com/c1", pubDate: "Sat, 26 Dec 2026 10:00:00 +0000" },
      { title: "Unrelated market story", link: "https://example.com/c2", pubDate: "Sat, 26 Dec 2026 09:00:00 +0000" },
    ])],
    ["www.investing.com", rss([])],
    ["www.benzinga.com", rss([])],
    ["www.federalreserve.gov", rss([{ title: "Fed release", link: "https://example.com/fed", pubDate: "Sat, 26 Dec 2026 08:00:00 +0000" }])],
    ["www.ecb.europa.eu", rss([])],
    ["nvidianews.nvidia.com", rss([])],
  ]);
  const res = await fetchNews("NVDA", { companyName: "NVIDIA Corporation", fetchFn, storage: fakeStorage() });
  assert.equal(res.ok, true);
  assert.deepEqual(res.company.map((i) => i.link).sort(), ["https://example.com/c1", "https://example.com/g1", "https://example.com/y1"]);
  assert.equal(res.macro.length, 1);
  assert.equal(res.macro[0].source, "Federal Reserve");
  assert.deepEqual(res.unavailable, []);
});

test("fetchNews: a failing feed degrades to unavailable; all failing is not ok", async () => {
  const oneFails = fakeFetch([
    ["feeds.finance.yahoo.com", { status: 500 }],
    ["news.google.com", rss([{ title: "still here", link: "https://example.com/g1" }])],
    ["www.cnbc.com", rss([])],
    ["www.investing.com", rss([])],
    ["www.benzinga.com", rss([])],
    ["www.federalreserve.gov", rss([])],
    ["www.ecb.europa.eu", rss([])],
    ["nvidianews.nvidia.com", rss([])],
  ]);
  const res = await fetchNews("NVDA", { fetchFn: oneFails, storage: fakeStorage() });
  assert.equal(res.ok, true);
  assert.equal(res.company.length, 1);
  assert.deepEqual(res.unavailable.map((u) => u.feed), ["yahoo"]);
  assert.match(res.unavailable[0].reason, /HTTP 500/);

  // AAPL has no IR feed, so exactly the seven registry feeds are tried.
  const allFail = fakeFetch([]);
  const none = await fetchNews("AAPL", { fetchFn: allFail, storage: fakeStorage() });
  assert.equal(none.ok, false);
  assert.equal(none.reason, "all_feeds_failed");
  assert.equal(none.unavailable.length, 7);
});

test("fetchNews: IR feeds only for mapped tickers, deduped by link, cached", async () => {
  const fetchFn = fakeFetch([
    ["feeds.finance.yahoo.com", rss([{ title: "same story", link: "https://example.com/dup", pubDate: "Sun, 27 Dec 2026 02:00:00 +0000" }])],
    ["news.google.com", rss([{ title: "same story", link: "https://example.com/dup", pubDate: "Sun, 27 Dec 2026 02:00:00 +0000" }])],
    ["nvidianews.nvidia.com", rss([{ title: "NVIDIA newsroom post", link: "https://example.com/ir", pubDate: "Sun, 27 Dec 2026 03:00:00 +0000" }])],
    ["www.cnbc.com", rss([])],
    ["www.investing.com", rss([])],
    ["www.benzinga.com", rss([])],
    ["www.federalreserve.gov", rss([])],
    ["www.ecb.europa.eu", rss([])],
  ]);
  const storage = fakeStorage();
  const res = await fetchNews("NVDA", { fetchFn, storage });
  assert.equal(res.ok, true);
  assert.equal(res.company.length, 2); // duplicate link collapsed, IR post kept
  assert.ok(fetchFn.calls.some((url) => url.includes("nvidianews.nvidia.com")));

  const callsAfterFirst = fetchFn.calls.length;
  const cached = await fetchNews("NVDA", { fetchFn, storage });
  assert.equal(cached.cached, true);
  assert.equal(fetchFn.calls.length, callsAfterFirst, "second call is served from cache");

  const aaplFetch = fakeFetch([
    ["feeds.finance.yahoo.com", rss([])],
    ["news.google.com", rss([])],
    ["www.cnbc.com", rss([])],
    ["www.investing.com", rss([])],
    ["www.benzinga.com", rss([])],
    ["www.federalreserve.gov", rss([])],
    ["www.ecb.europa.eu", rss([])],
  ]);
  const aapl = await fetchNews("AAPL", { fetchFn: aaplFetch, storage: fakeStorage() });
  assert.equal(aapl.ok, true);
  assert.equal(aaplFetch.calls.some((url) => url.includes("nvidianews")), false);
});

test("fetchMarketNews: general feeds unfiltered, macro separate, per-ticker feeds not fetched", async () => {
  const fetchFn = fakeFetch([
    ["www.cnbc.com", rss([
      { title: "NVIDIA expands factories", link: "https://example.com/c1", pubDate: "Sun, 27 Dec 2026 02:00:00 +0000" },
      { title: "Unrelated market story", link: "https://example.com/c2", pubDate: "Sun, 27 Dec 2026 01:00:00 +0000" },
    ])],
    ["www.investing.com", rss([])],
    ["www.benzinga.com", rss([])],
    ["www.federalreserve.gov", rss([{ title: "Fed release", link: "https://example.com/fed", pubDate: "Sat, 26 Dec 2026 08:00:00 +0000" }])],
    ["www.ecb.europa.eu", rss([])],
  ]);
  const res = await fetchMarketNews({ fetchFn, storage: fakeStorage() });
  assert.equal(res.ok, true);
  assert.deepEqual(res.items.map((i) => i.link), ["https://example.com/c1", "https://example.com/c2"], "no keyword filter: both CNBC stories kept, newest first");
  assert.equal(res.macro.length, 1);
  assert.equal(res.macro[0].source, "Federal Reserve");
  assert.equal(fetchFn.calls.length, 5, "only the 3 general + 2 macro feeds are fetched");
  assert.equal(fetchFn.calls.some((url) => url.includes("feeds.finance.yahoo.com") || url.includes("news.google.com")), false);
  assert.deepEqual(res.unavailable, []);
});

test("fetchMarketNews: failing feeds degrade; all failing is not ok; refresh bypasses cache", async () => {
  const oneFails = fakeFetch([
    ["www.cnbc.com", { status: 500 }],
    ["www.investing.com", rss([{ title: "still here", link: "https://example.com/i1" }])],
    ["www.benzinga.com", rss([])],
    ["www.federalreserve.gov", rss([])],
    ["www.ecb.europa.eu", rss([])],
  ]);
  const storage = fakeStorage();
  const res = await fetchMarketNews({ fetchFn: oneFails, storage });
  assert.equal(res.ok, true);
  assert.equal(res.items.length, 1);
  assert.deepEqual(res.unavailable.map((u) => u.feed), ["cnbc"]);

  const cached = await fetchMarketNews({ fetchFn: oneFails, storage });
  assert.equal(cached.cached, true);

  const callsBefore = oneFails.calls.length;
  const refreshed = await fetchMarketNews({ fetchFn: oneFails, storage, refresh: true });
  assert.equal(refreshed.cached, undefined);
  assert.ok(oneFails.calls.length > callsBefore, "refresh refetches instead of serving the cache");

  const none = await fetchMarketNews({ fetchFn: fakeFetch([]), storage: fakeStorage() });
  assert.equal(none.ok, false);
  assert.equal(none.reason, "all_feeds_failed");
  assert.equal(none.unavailable.length, 5);
});
