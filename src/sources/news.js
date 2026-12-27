// src/sources/news.js — trusted-news discovery from a fixed RSS allowlist.
// No user-supplied URLs, no scraping, no other hosts: the registry below is
// the whole trust list, every feed URL was verified live before being added,
// and per-item source attribution is always carried through. Dependency-
// injectable (fetchFn, storage) for tests. A feed that fails degrades to an
// `unavailable` entry; headlines are never invented.
import { parseRss } from "../lib/rss.js";
import { getCached, setCached, CACHE_TTL } from "./cache.js";

export const NEWS_LIMIT = 15;
export const NEWS_MACRO_LIMIT = 5;

// Per-ticker feeds are already scoped to the symbol; general feeds are
// keyword-filtered for the company; macro feeds are market/policy context
// (Federal Reserve, ECB) shown separately, never as company news.
export const NEWS_FEEDS = Object.freeze([
  {
    id: "yahoo",
    name: "Yahoo Finance",
    kind: "per-ticker",
    url: (ticker) => `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(ticker)}&region=US&lang=en-US`,
  },
  {
    id: "google-news",
    name: "Google News",
    kind: "per-ticker",
    aggregate: true,
    url: (ticker) => `https://news.google.com/rss/search?q=${encodeURIComponent(`${ticker} stock`)}&hl=en-US&gl=US&ceid=US:en`,
  },
  { id: "cnbc", name: "CNBC", kind: "general", url: "https://www.cnbc.com/id/10001147/device/rss/rss.html" },
  { id: "investing", name: "Investing.com", kind: "general", url: "https://www.investing.com/rss/news_25.rss" },
  { id: "benzinga", name: "Benzinga", kind: "general", url: "https://www.benzinga.com/feed/" },
  { id: "federal-reserve", name: "Federal Reserve", kind: "macro", url: "https://www.federalreserve.gov/feeds/press_all.xml" },
  { id: "ecb", name: "ECB", kind: "macro", url: "https://www.ecb.europa.eu/rss/press.html" },
]);

// Company newsrooms with a verified live RSS feed, keyed by ticker. Only
// companies whose feed was checked are listed; everything else simply gets
// no IR section. Deliberately absent (verified dead/stale/unreachable):
// Microsoft news (stale since May 2025), Apple (404), Tesla (403).
export const IR_FEEDS = Object.freeze({
  NVDA: { id: "nvidia-ir", name: "NVIDIA Newsroom", url: "https://nvidianews.nvidia.com/rss.xml" },
  META: { id: "meta-ir", name: "Meta Newsroom", url: "https://about.fb.com/news/feed/" },
  GOOG: { id: "google-ir", name: "Google Blog", url: "https://blog.google/rss/" },
  GOOGL: { id: "google-ir", name: "Google Blog", url: "https://blog.google/rss/" },
  AMZN: { id: "amazon-ir", name: "Amazon News", url: "https://www.aboutamazon.com/news/feed/" },
});

// Words that appear in almost every company name and would match too much.
const NAME_STOPWORDS = new Set(["INC", "CORP", "CORPORATION", "COMPANY", "CO", "THE", "HOLDINGS", "GROUP", "HOLDING", "LTD", "PLC", "LLC", "AND", "OF"]);

// Whole-word matchers for the ticker and the distinctive company-name
// tokens (e.g. "NVIDIA" from "NVIDIA CORPORATION"). The ticker itself is
// always a matcher; name tokens are capped at three so a long name never
// turns the general-feed filter into a general-news dump.
export function buildMatchers(ticker, companyName) {
  const symbol = String(ticker ?? "").trim().toUpperCase();
  const patterns = [];
  if (symbol) patterns.push(new RegExp(`\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"));
  const tokens = String(companyName ?? "").toUpperCase().split(/[^A-Z0-9]+/).filter((t) => t.length >= 3 && !NAME_STOPWORDS.has(t)).slice(0, 3);
  for (const token of tokens) patterns.push(new RegExp(`\\b${token}\\b`, "i"));
  return patterns;
}

function matchesCompany(item, matchers) {
  if (!matchers.length) return false;
  const haystack = `${item.title ?? ""} ${item.description ?? ""}`;
  return matchers.some((pattern) => pattern.test(haystack));
}

function newestFirst(items) {
  return [...items].sort((a, b) => {
    const aMs = a.publishedAt ? Date.parse(a.publishedAt) : -Infinity;
    const bMs = b.publishedAt ? Date.parse(b.publishedAt) : -Infinity;
    return bMs - aMs;
  });
}

async function fetchFeedText(feed, ticker, doFetch) {
  const url = typeof feed.url === "function" ? feed.url(ticker) : feed.url;
  const response = await doFetch(url);
  if (!response?.ok) throw new Error(`HTTP ${response?.status ?? "unknown"}`);
  return await response.text();
}

// Fetch the allowlist for one ticker. Returns { ok, ticker, company,
// macro, sources, unavailable }: company items come from per-ticker and
// keyword-filtered general feeds, macro items from policy feeds. ok is
// false only when every feed failed.
export async function fetchNews(ticker, deps = {}) {
  const symbol = String(ticker ?? "").trim().toUpperCase();
  if (!symbol) return { ok: false, reason: "invalid_ticker", ticker: symbol, company: [], macro: [], sources: [], unavailable: [] };
  const limit = Number.isFinite(deps.limit) && deps.limit > 0 ? Math.min(30, Math.trunc(deps.limit)) : NEWS_LIMIT;
  const doFetch = deps.fetchFn ?? globalThis.fetch;
  if (typeof doFetch !== "function") return { ok: false, reason: "network_error", ticker: symbol, company: [], macro: [], sources: [], unavailable: [] };
  const cacheDeps = deps.storage ? { storage: deps.storage } : {};
  const cacheKey = `el:news:${symbol}`;
  const cached = await getCached(cacheKey, cacheDeps);
  if (cached && typeof cached === "object" && Array.isArray(cached.company)) {
    return { ...cached, cached: true };
  }
  const irFeed = IR_FEEDS[symbol] ?? null;
  const feeds = [...NEWS_FEEDS, ...(irFeed ? [irFeed] : [])];
  const matchers = buildMatchers(symbol, deps.companyName);
  const companyItems = [];
  const macroItems = [];
  const sources = [];
  const unavailable = [];
  const results = await Promise.allSettled(feeds.map(async (feed) => {
    const text = await fetchFeedText(feed, symbol, doFetch);
    const parsed = parseRss(text);
    if (!parsed.ok) throw new Error(parsed.reason ?? "parse_error");
    return { feed, items: parsed.items };
  }));
  for (let index = 0; index < results.length; index += 1) {
    const settled = results[index];
    const feed = feeds[index];
    if (settled.status !== "fulfilled") {
      unavailable.push({ feed: feed.id, name: feed.name, reason: settled.reason?.message ?? String(settled.reason ?? "fetch_failed") });
      continue;
    }
    const { items } = settled.value;
    const kept = feed.kind === "general" ? items.filter((item) => matchesCompany(item, matchers)) : items;
    for (const item of kept) {
      const shaped = {
        title: item.title,
        link: item.link,
        publishedAt: item.publishedAt,
        source: item.source ?? feed.name,
        feed: feed.id,
        description: item.description ?? null,
      };
      if (feed.kind === "macro") macroItems.push(shaped);
      else companyItems.push(shaped);
    }
    sources.push(feed.name);
  }
  // Dedupe by link (a story syndicated into two feeds appears once).
  const dedupe = (list) => {
    const seen = new Set();
    return list.filter((item) => (seen.has(item.link) ? false : (seen.add(item.link), true)));
  };
  const company = newestFirst(dedupe(companyItems)).slice(0, limit);
  const macro = newestFirst(dedupe(macroItems)).slice(0, NEWS_MACRO_LIMIT);
  if (sources.length === 0) {
    return { ok: false, reason: "all_feeds_failed", ticker: symbol, company: [], macro: [], sources: [], unavailable };
  }
  const result = { ok: true, ticker: symbol, company, macro, sources, unavailable };
  await setCached(cacheKey, result, CACHE_TTL.news, cacheDeps).catch(() => {});
  return result;
}

// Generic market news for the always-visible left pane: general feeds
// (CNBC, Investing.com, Benzinga) unfiltered — top stories about stocks
// and markets — plus macro feeds (Federal Reserve, ECB) kept separate.
// No ticker is involved, so nothing is keyword-filtered. Returns
// { ok, reason?, items, macro, sources, unavailable, cached? }, newest
// first; ok is false only when every feed failed. Cached under its own
// key for CACHE_TTL.news; deps.refresh bypasses the cache read.
export async function fetchMarketNews(deps = {}) {
  const limit = Number.isFinite(deps.limit) && deps.limit > 0 ? Math.min(30, Math.trunc(deps.limit)) : 20;
  const doFetch = deps.fetchFn ?? globalThis.fetch;
  if (typeof doFetch !== "function") return { ok: false, reason: "network_error", items: [], macro: [], sources: [], unavailable: [] };
  const cacheDeps = deps.storage ? { storage: deps.storage } : {};
  const cacheKey = "el:news:market";
  if (!deps.refresh) {
    const cached = await getCached(cacheKey, cacheDeps);
    if (cached && typeof cached === "object" && Array.isArray(cached.items)) {
      return { ...cached, cached: true };
    }
  }
  const feeds = NEWS_FEEDS.filter((feed) => feed.kind === "general" || feed.kind === "macro");
  const marketItems = [];
  const macroItems = [];
  const sources = [];
  const unavailable = [];
  const results = await Promise.allSettled(feeds.map(async (feed) => {
    const text = await fetchFeedText(feed, null, doFetch);
    const parsed = parseRss(text);
    if (!parsed.ok) throw new Error(parsed.reason ?? "parse_error");
    return { feed, items: parsed.items };
  }));
  for (let index = 0; index < results.length; index += 1) {
    const settled = results[index];
    const feed = feeds[index];
    if (settled.status !== "fulfilled") {
      unavailable.push({ feed: feed.id, name: feed.name, reason: settled.reason?.message ?? String(settled.reason ?? "fetch_failed") });
      continue;
    }
    for (const item of settled.value.items) {
      const shaped = {
        title: item.title,
        link: item.link,
        publishedAt: item.publishedAt,
        source: item.source ?? feed.name,
        feed: feed.id,
        description: item.description ?? null,
      };
      if (feed.kind === "macro") macroItems.push(shaped);
      else marketItems.push(shaped);
    }
    sources.push(feed.name);
  }
  // Dedupe by link (a story syndicated into two feeds appears once).
  const dedupe = (list) => {
    const seen = new Set();
    return list.filter((item) => (seen.has(item.link) ? false : (seen.add(item.link), true)));
  };
  const items = newestFirst(dedupe(marketItems)).slice(0, limit);
  const macro = newestFirst(dedupe(macroItems)).slice(0, NEWS_MACRO_LIMIT);
  if (sources.length === 0) {
    return { ok: false, reason: "all_feeds_failed", items: [], macro: [], sources: [], unavailable };
  }
  const result = { ok: true, items, macro, sources, unavailable };
  await setCached(cacheKey, result, CACHE_TTL.news, cacheDeps).catch(() => {});
  return result;
}
