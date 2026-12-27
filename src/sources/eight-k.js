// src/sources/eight-k.js — recent 8-K item headlines for one company,
// from official SEC submissions (the same cached fetchSubmissions the
// filing alerts use). Dependency-injectable for tests.
import { fetchSubmissions, fetchTickerMap, padCik } from "./sec-source.js";
import { extractEightKEvents } from "../lib/eight-k.js";

// Resolve the ticker to a CIK and return its recent 8-Ks with item
// headlines. A price-only symbol (no SEC CIK, e.g. an ETF) is a normal
// state, not a source failure: it reports ok with no events and
// priceOnly: true. Never throws.
export async function fetchEightKEvents(ticker, deps = {}) {
  const symbol = String(ticker ?? "").trim().toUpperCase();
  if (!symbol) return { ok: false, reason: "invalid_ticker", ticker: symbol, events: [] };
  const fetchMap = deps.fetchTickerMap ?? fetchTickerMap;
  const fetchSubs = deps.fetchSubmissions ?? fetchSubmissions;
  let mapRes;
  try {
    mapRes = await fetchMap(deps.storage ? { storage: deps.storage } : {});
  } catch (err) {
    return { ok: false, reason: "ticker_map_failed", detail: err?.message ?? String(err), ticker: symbol, events: [] };
  }
  if (!mapRes?.ok || !mapRes.map || typeof mapRes.map !== "object") {
    return { ok: false, reason: mapRes?.reason ?? "ticker_map_failed", ticker: symbol, events: [] };
  }
  const entry = mapRes.map[symbol] ?? Object.entries(mapRes.map).find(([key]) => String(key).toUpperCase() === symbol)?.[1];
  const cik = entry ? padCik(entry.cik ?? entry.CIK) : "";
  if (!cik) {
    return { ok: true, ticker: symbol, name: entry?.name ?? entry?.title ?? symbol, cik: null, priceOnly: true, events: [] };
  }
  let subRes;
  try {
    subRes = await fetchSubs(cik, deps.storage ? { storage: deps.storage } : {});
  } catch (err) {
    return { ok: false, reason: "submissions_failed", detail: err?.message ?? String(err), ticker: symbol, events: [] };
  }
  if (!subRes?.ok || !Array.isArray(subRes.data?.filings)) {
    return { ok: false, reason: subRes?.reason ?? "submissions_failed", ticker: symbol, events: [] };
  }
  const events = extractEightKEvents(subRes.data.filings, { now: deps.now ?? Date.now(), windowDays: deps.windowDays, limit: deps.limit, cik });
  return { ok: true, ticker: symbol, name: subRes.data.name ?? entry?.name ?? entry?.title ?? symbol, cik, priceOnly: false, events };
}
