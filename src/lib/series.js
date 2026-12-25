// src/lib/series.js — annual XBRL series extraction. Pure; never throws.

function daysBetween(start, end) {
  if (!start || !end) return null;
  const s = Date.parse(start);
  const e = Date.parse(end);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return null;
  return Math.round((e - s) / 86_400_000);
}

function isAnnual(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (entry.fp === "FY") return true;
  const days = daysBetween(entry.start, entry.end);
  // Roughly a year: 300-400 days covers 52/53-week fiscal years.
  return days !== null && days >= 300 && days <= 400;
}

function filedCompare(a, b) {
  const fa = typeof a.filed === "string" ? a.filed : "";
  const fb = typeof b.filed === "string" ? b.filed : "";
  return fa < fb ? -1 : fa > fb ? 1 : 0;
}

/** Filter to annual periods, dedupe by fy preferring later `filed`, sort by fy. */
export function annualEntries(entries) {
  if (!Array.isArray(entries)) return [];
  const byFy = new Map();
  for (const entry of entries) {
    if (!isAnnual(entry) || !Number.isFinite(entry.val)) continue;
    const fy = Number.isFinite(entry.fy) ? entry.fy : null;
    const key = fy === null ? `end:${entry.end ?? ""}` : `fy:${fy}`;
    const existing = byFy.get(key);
    if (!existing || filedCompare(entry, existing) > 0) byFy.set(key, entry);
  }
  return [...byFy.values()].sort((a, b) => {
    const fa = Number.isFinite(a.fy) ? a.fy : 0;
    const fb = Number.isFinite(b.fy) ? b.fy : 0;
    if (fa !== fb) return fa - fb;
    return String(a.end ?? "").localeCompare(String(b.end ?? ""));
  });
}

/** Extract annual entries from a full SEC company-concept JSON response. */
export function buildAnnualSeries(conceptJson, tag) {
  if (!conceptJson || typeof conceptJson !== "object") return [];
  let raw = [];
  if (Array.isArray(conceptJson)) {
    raw = conceptJson;
  } else if (conceptJson.units && typeof conceptJson.units === "object") {
    const units = conceptJson.units;
    raw =
      units.USD ?? units["USD/shares"] ?? units.shares ??
      Object.values(units).find((v) => Array.isArray(v)) ?? [];
  }
  const resolvedTag = tag ?? conceptJson.tag ?? null;
  return annualEntries(raw).map((entry) => ({
    fy: entry.fy ?? null,
    end: entry.end ?? null,
    val: entry.val,
    form: entry.form ?? null,
    tag: resolvedTag,
    filed: entry.filed ?? null,
    start: entry.start ?? null,
    accn: entry.accn ?? null,
  }));
}

export function latestFor(entries, fy) {
  if (!Array.isArray(entries) || !Number.isFinite(fy)) return null;
  return entries.find((e) => e.fy === fy) ?? null;
}

export function rangeFor(entries, fromFy, toFy) {
  if (!Array.isArray(entries)) return [];
  return entries.filter(
    (e) => Number.isFinite(e.fy) && e.fy >= fromFy && e.fy <= toFy,
  );
}

export function latestEntry(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  return [...entries].sort((a, b) => (Number(a.fy ?? 0) - Number(b.fy ?? 0)))[entries.length - 1] ?? null;
}
