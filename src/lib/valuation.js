// src/lib/valuation.js — growth-vs-valuation classifier + healthScore re-export.
// CAGRs are PERCENT numbers (24.1 means 24.1%). A label without its rule is
// an assertion, not an analysis: every result carries the rule string.
export { healthScore } from "./metrics.js";

export const GROWTH_VALUATION_THRESHOLD_PP = 10;

export function growthVsValuation({ priceCagr, epsCagr, revenueCagr } = {}) {
  if (!Number.isFinite(priceCagr) || !Number.isFinite(epsCagr)) {
    return {
      available: false,
      label: "unavailable",
      rule: "",
      reason: "price_cagr_or_eps_cagr_unavailable",
    };
  }
  const diff = priceCagr - epsCagr;
  const fmt = (v) => `${v.toFixed(1)}%`;
  let label;
  let rule;
  if (priceCagr < 0 && epsCagr > 0) {
    label = "undervalued";
    rule = `price CAGR ${fmt(priceCagr)} is negative while EPS CAGR ${fmt(epsCagr)} is positive — earnings are growing into a falling price`;
  } else if (diff > GROWTH_VALUATION_THRESHOLD_PP) {
    label = "overvalued";
    rule = `price CAGR ${fmt(priceCagr)} exceeds EPS CAGR ${fmt(epsCagr)} by ${diff.toFixed(1)} points, above the ${GROWTH_VALUATION_THRESHOLD_PP} point threshold`;
  } else if (diff < -GROWTH_VALUATION_THRESHOLD_PP) {
    label = "catching_up";
    rule = `EPS CAGR ${fmt(epsCagr)} exceeds price CAGR ${fmt(priceCagr)} by ${Math.abs(diff).toFixed(1)} points, above the ${GROWTH_VALUATION_THRESHOLD_PP} point threshold — earnings are outgrowing the price`;
  } else {
    label = "fairly_valued";
    rule = `price CAGR ${fmt(priceCagr)} and EPS CAGR ${fmt(epsCagr)} differ by ${Math.abs(diff).toFixed(1)} points, within the ${GROWTH_VALUATION_THRESHOLD_PP} point threshold`;
  }
  return { available: true, label, rule, priceCagr, epsCagr, revenueCagr: Number.isFinite(revenueCagr) ? revenueCagr : null };
}
