// src/sources/alerts.js — portfolio filing alerts from official SEC
// submissions (no news feed). Dependency-injectable for tests.
import { fetchSubmissions, fetchTickerMap, lookupTicker, padCik } from "./sec-source.js";

export const ALERT_FORMS = Object.freeze(["8-K", "10-Q", "10-K"]);
export const ALERT_WINDOW_DAYS = 90;
export const ALERT_CAP = 20;

export function filingUrl(cik, accession, primaryDocument) {
  const digits = String(cik ?? "").replace(/\D/g, "").replace(/^0+/, "") || "0";
  const accessionPath = String(accession ?? "").replace(/-/g, "");
  const base = `https://www.sec.gov/Archives/edgar/data/${digits}/${accessionPath}/`;
  return primaryDocument ? `${base}${primaryDocument}` : base;
}

function cutoffDate(now, windowDays) {
  const date = new Date(now - windowDays * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

export function extractAlerts(filings, ticker, cik, { now = Date.now(), windowDays = ALERT_WINDOW_DAYS } = {}) {
  const cutoff = cutoffDate(now, windowDays);
  const today = new Date(now).toISOString().slice(0, 10);
  return (Array.isArray(filings) ? filings : [])
    .filter((f) => f && ALERT_FORMS.includes(f.form) && typeof f.filingDate === "string" && f.filingDate >= cutoff && f.filingDate <= today && f.accessionNumber)
    .map((f) => ({
      ticker: String(ticker).toUpperCase(),
      form: f.form,
      filingDate: f.filingDate,
      accessionNumber: f.accessionNumber,
      url: filingUrl(cik, f.accessionNumber, f.primaryDocument),
    }))
    .sort((a, b) => (a.filingDate === b.filingDate ? String(b.accessionNumber).localeCompare(String(a.accessionNumber)) : b.filingDate < a.filingDate ? -1 : 1));
}

export async function fetchAlerts(holdings, deps = {}) {
  const fetchMap = deps.fetchTickerMap ?? fetchTickerMap;
  const fetchSubs = deps.fetchSubmissions ?? fetchSubmissions;
  const now = deps.now ?? Date.now();
  const mapRes = await fetchMap(deps.storage ? { storage: deps.storage } : {});
  if (!mapRes?.ok) return { ok: false, reason: mapRes?.reason ?? "ticker_map_failed", alerts: [], skipped: [] };
  const alerts = [];
  const skipped = [];
  for (const holding of Array.isArray(holdings) ? holdings : []) {
    const ticker = String(holding?.ticker ?? "").trim().toUpperCase();
    if (!ticker) continue;
    const company = lookupTicker(mapRes.map, ticker);
    if (!company?.cik) { skipped.push(ticker); continue; }
    const subRes = await fetchSubs(company.cik, deps.storage ? { storage: deps.storage } : {});
    if (!subRes?.ok || !Array.isArray(subRes.data?.filings)) { skipped.push(ticker); continue; }
    alerts.push(...extractAlerts(subRes.data.filings, ticker, company.cik, { now }));
  }
  alerts.sort((a, b) => (a.filingDate === b.filingDate ? String(b.accessionNumber).localeCompare(String(a.accessionNumber)) : b.filingDate < a.filingDate ? -1 : 1));
  return { ok: true, alerts: alerts.slice(0, ALERT_CAP), skipped };
}

function storageFor(deps) {
  return deps?.storage ?? (typeof chrome !== "undefined" ? chrome.storage?.local : undefined);
}

function isNewer(candidate, stored) {
  if (!stored || typeof stored !== "object" || typeof stored.filingDate !== "string" || !stored.accessionNumber) return true;
  if (candidate.filingDate !== stored.filingDate) return candidate.filingDate > stored.filingDate;
  return candidate.accessionNumber !== stored.accessionNumber;
}

// Returns only the alerts not seen on a previous check, then records the
// newest accession per ticker under "el:alerts:<ticker>". Alerts are
// expected newest-first (fetchAlerts guarantees it).
export async function newSinceLastCheck(alerts, deps = {}) {
  const storage = storageFor(deps);
  const list = Array.isArray(alerts) ? alerts : [];
  if (!storage) return list; // no store: cannot know what was seen; show all
  const byTicker = new Map();
  for (const alert of list) {
    if (!byTicker.has(alert.ticker)) byTicker.set(alert.ticker, []);
    byTicker.get(alert.ticker).push(alert);
  }
  const fresh = [];
  const updates = {};
  for (const [ticker, tickerAlerts] of byTicker) {
    let stored = null;
    try {
      const value = await storage.get("el:alerts:" + ticker);
      stored = value?.["el:alerts:" + ticker] ?? value ?? null;
    } catch { stored = null; }
    for (const alert of tickerAlerts) {
      if (isNewer(alert, stored)) fresh.push(alert);
    }
    const newest = [...tickerAlerts].sort((a, b) => (a.filingDate < b.filingDate ? 1 : a.filingDate > b.filingDate ? -1 : 0))[0];
    if (newest) updates["el:alerts:" + ticker] = { accessionNumber: newest.accessionNumber, filingDate: newest.filingDate };
  }
  if (Object.keys(updates).length) {
    try { await storage.set(updates); } catch { /* seen-state is best-effort */ }
  }
  return fresh;
}
