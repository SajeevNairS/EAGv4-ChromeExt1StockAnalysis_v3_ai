// src/sources/report-cache.js — generated reports are retained for 14
// days, keyed by ticker + fact-sheet fingerprint, as the latest
// historical analysis for that fact sheet. The Report tab shows the
// retained copy; pressing Generate always re-asks the local model and
// only falls back to this copy when the model is unreachable or returns
// no valid report. A changed input produces a different fingerprint and
// a miss; an entry older than 14 days expires and is no longer shown.
import { getCachedEntry, setCached } from "./cache.js";

export const REPORT_TTL_MS = 14 * 24 * 60 * 60 * 1000;

function reportKey(ticker, fingerprint) {
  return `el:rep:${String(ticker ?? "").toUpperCase()}:${fingerprint}`;
}

// { report, storedAt, expiresAt } or null. Lets the UI show how old a
// retained analysis is and when it leaves the 14-day history.
export async function getReportEntry(ticker, fingerprint, deps = {}) {
  if (!ticker || !fingerprint) return null;
  const entry = await getCachedEntry(reportKey(ticker, fingerprint), deps);
  if (!entry) return null;
  return { report: entry.value, storedAt: entry.storedAt, expiresAt: entry.expiresAt };
}

export async function getReport(ticker, fingerprint, deps = {}) {
  const found = await getReportEntry(ticker, fingerprint, deps);
  return found ? found.report : null;
}

export async function setReport(ticker, fingerprint, report, deps = {}) {
  if (!ticker || !fingerprint || !report) return false;
  return setCached(reportKey(ticker, fingerprint), report, REPORT_TTL_MS, deps);
}
