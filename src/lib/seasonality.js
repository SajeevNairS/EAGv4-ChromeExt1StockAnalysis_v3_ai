// src/lib/seasonality.js — seasonality from price data only.
// This is price seasonality, not business-cycle detection.
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function monthName(month) {
  return MONTH_NAMES[month - 1] ?? `Month ${month}`;
}

export function monthAverages(matrix) {
  if (!matrix || typeof matrix !== "object" || !matrix.cells) return [];
  const byMonth = new Map();
  for (const [key, pct] of Object.entries(matrix.cells)) {
    if (pct === null || !Number.isFinite(pct)) continue; // null cells excluded
    const month = Number(key.split("-")[1]);
    if (!Number.isFinite(month) || month < 1 || month > 12) continue;
    const group = byMonth.get(month) ?? [];
    group.push(pct);
    byMonth.set(month, group);
  }
  return [...byMonth.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([month, values]) => ({
      month,
      meanPct: values.reduce((sum, v) => sum + v, 0) / values.length,
      years: values.length,
      best: Math.max(...values),
      worst: Math.min(...values),
    }));
}

export function quarterAverages(returns) {
  if (!Array.isArray(returns) || returns.length === 0) return [];
  const byQuarter = new Map();
  for (const entry of returns) {
    if (!entry || typeof entry.date !== "string" || !Number.isFinite(entry.pct)) continue;
    const month = Number(entry.date.slice(5, 7));
    if (!Number.isFinite(month) || month < 1 || month > 12) continue;
    const quarter = Math.floor((month - 1) / 3) + 1;
    const group = byQuarter.get(quarter) ?? [];
    group.push(entry.pct);
    byQuarter.set(quarter, group);
  }
  return [...byQuarter.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([quarter, values]) => ({
      quarter,
      meanPct: values.reduce((sum, v) => sum + v, 0) / values.length,
      observations: values.length,
    }));
}

export function quarterlyRanking(returns) {
  return quarterAverages(returns)
    .sort((a, b) => b.meanPct - a.meanPct)
    .map((row, index) => ({ ...row, rank: index + 1 }));
}

export function seasonalityNote(averages) {
  if (!Array.isArray(averages) || averages.length === 0) {
    return "Not enough history to describe seasonality: no monthly data is available yet.";
  }
  const maxYears = Math.max(...averages.map((a) => a.years ?? 0));
  if (maxYears < 3) {
    return `Not enough history to describe seasonality: only ${maxYears} year${maxYears === 1 ? "" : "s"} of monthly data contributes, so no pattern is claimed.`;
  }
  const sorted = [...averages].sort((a, b) => b.meanPct - a.meanPct);
  const strongest = sorted[0];
  const weakest = sorted[sorted.length - 1];
  return `${monthName(strongest.month)} is the strongest month on average (${strongest.meanPct.toFixed(1)}% over ${strongest.years} years) and ${monthName(weakest.month)} is the weakest (${weakest.meanPct.toFixed(1)}% over ${weakest.years} years). This describes price seasonality only, not business cycles.`;
}
