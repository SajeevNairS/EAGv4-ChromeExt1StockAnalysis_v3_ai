// src/sources/fundamentals.js — the XBRL tag fallback chain (the hard risk).
// First tag with ANNUAL data for the target period wins; a missing metric is
// { available: false, tried: [...] } — never zero, never silently blank.
import { annualEntries } from "../lib/series.js";
import { fetchConcept as defaultFetchConcept } from "./sec-source.js";

export const METRIC_TAGS = Object.freeze({
  revenue: Object.freeze(["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet"]),
  net_income: Object.freeze(["NetIncomeLoss"]),
  operating_income: Object.freeze(["OperatingIncomeLoss"]),
  eps_diluted: Object.freeze(["EarningsPerShareDiluted", "EarningsPerShareBasicAndDiluted"]),
  operating_cash_flow: Object.freeze(["NetCashProvidedByUsedInOperatingActivities"]),
  capex: Object.freeze(["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"]),
  cash: Object.freeze(["CashAndCashEquivalentsAtCarryingValue"]),
  debt: Object.freeze(["LongTermDebtNoncurrent", "LongTermDebt"]),
  equity: Object.freeze(["StockholdersEquity"]),
  shares: Object.freeze(["WeightedAverageNumberOfDilutedSharesOutstanding", "CommonStockSharesOutstanding"]),
});

export async function fetchMetric(cik, metricKey, deps = {}) {
  const chain = METRIC_TAGS[metricKey] ?? [];
  const fetchConcept = deps?.fetchConcept ?? defaultFetchConcept;
  const tried = [];
  if (chain.length === 0) return { metric: metricKey, available: false, tag: null, series: [], tried };
  for (const tag of chain) {
    tried.push(tag);
    try {
      const result = await fetchConcept(cik, tag, deps);
      if (result?.ok && Array.isArray(result.entries)) {
        const series = annualEntries(result.entries);
        if (series.length > 0) return { metric: metricKey, available: true, tag, series, tried };
      }
    } catch { /* a failed tag is a miss — try the next one */ }
  }
  return { metric: metricKey, available: false, tag: null, series: [], tried };
}

export async function assembleFundamentals(cik, deps = {}) {
  if (!String(cik ?? "").replace(/\D/g, "")) return { ok: false, reason: "invalid_cik" };
  const metrics = {};
  await Promise.all(Object.keys(METRIC_TAGS).map(async (key) => {
    metrics[key] = await fetchMetric(cik, key, deps);
  }));
  const fys = Object.values(metrics).flatMap((m) => (m.available ? m.series.map((e) => e.fy).filter(Number.isFinite) : []));
  return { ok: true, metrics, latestFy: fys.length ? Math.max(...fys) : null };
}
