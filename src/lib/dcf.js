// src/lib/dcf.js — two-stage DCF with linear fade and Gordon terminal value.
// All growth / discount inputs are DECIMALS (0.08 = 8%). Pure; never throws.
export const SCENARIO_ADJUSTMENTS = Object.freeze({
  bear: Object.freeze({ growthDelta: -0.03, discountDelta: 0.02 }),
  base: Object.freeze({ growthDelta: 0, discountDelta: 0 }),
  bull: Object.freeze({ growthDelta: 0.03, discountDelta: -0.02 }),
});

const NUMERIC_FIELDS = ["fcfBase", "shares", "netDebt", "growthYears1to5", "growthYears6to10", "terminalGrowth", "discountRate"];

export function runDCF(input) {
  if (!input || typeof input !== "object") return { ok: false, reason: "invalid_input" };
  for (const field of NUMERIC_FIELDS) {
    if (!Number.isFinite(input[field])) return { ok: false, reason: "invalid_input", detail: field };
  }
  const { fcfBase, shares, netDebt, growthYears1to5, growthYears6to10, terminalGrowth, discountRate } = input;
  if (shares <= 0) return { ok: false, reason: "shares_must_be_positive" };
  if (discountRate <= terminalGrowth) {
    return { ok: false, reason: "discount_rate_must_exceed_terminal_growth" };
  }
  const warnings = [];
  if (fcfBase < 0) warnings.push("negative_base_fcf: DCF on negative free cash flow is close to meaningless");
  if (fcfBase === 0) warnings.push("zero_base_fcf");

  const discount = (amount, year) => amount / (1 + discountRate) ** year;
  let fcf = fcfBase;
  let pvExplicit = 0;
  const schedule = [];
  for (let year = 1; year <= 5; year += 1) {
    fcf = year === 1 ? fcfBase * (1 + growthYears1to5) : fcf * (1 + growthYears1to5);
    const pv = discount(fcf, year);
    pvExplicit += pv;
    schedule.push({ year, growth: growthYears1to5, fcf, pv });
  }
  for (let step = 1; step <= 5; step += 1) {
    const year = 5 + step;
    const growth = growthYears1to5 + (growthYears6to10 - growthYears1to5) * (step / 5);
    fcf *= 1 + growth;
    const pv = discount(fcf, year);
    pvExplicit += pv;
    schedule.push({ year, growth, fcf, pv });
  }
  const fcf11 = fcf * (1 + terminalGrowth);
  const terminalValue = fcf11 / (discountRate - terminalGrowth);
  const pvTerminal = discount(terminalValue, 10);
  const enterpriseValue = pvExplicit + pvTerminal;
  const equityValue = enterpriseValue - netDebt;
  const fairValue = equityValue / shares;
  if (![fairValue, enterpriseValue, equityValue, terminalValue, pvExplicit, pvTerminal].every(Number.isFinite)) {
    return { ok: false, reason: "invalid_input" };
  }
  return { ok: true, fairValue, enterpriseValue, equityValue, terminalValue, pvExplicit, pvTerminal, warnings, schedule };
}

export function scenarioInputs(base, scenario) {
  const adjustment = SCENARIO_ADJUSTMENTS[scenario] ?? SCENARIO_ADJUSTMENTS.base;
  if (!base || typeof base !== "object") return { ok: false, reason: "invalid_input" };
  return {
    ...base,
    scenario,
    growthYears1to5: Number.isFinite(base.growthYears1to5) ? base.growthYears1to5 + adjustment.growthDelta : base.growthYears1to5,
    growthYears6to10: Number.isFinite(base.growthYears6to10) ? base.growthYears6to10 + adjustment.growthDelta : base.growthYears6to10,
    terminalGrowth: Number.isFinite(base.terminalGrowth) ? base.terminalGrowth + adjustment.growthDelta : base.terminalGrowth,
    discountRate: Number.isFinite(base.discountRate) ? base.discountRate + adjustment.discountDelta : base.discountRate,
  };
}

export function marginOfSafety(fairValue, price) {
  if (!Number.isFinite(fairValue) || !Number.isFinite(price) || fairValue <= 0 || price <= 0) {
    return { pct: null, available: false, label: "unavailable", reason: "missing_fair_value_or_price" };
  }
  const pct = ((fairValue - price) / fairValue) * 100;
  const label = pct > 20 ? "undervalued" : pct < -10 ? "overvalued" : "fair";
  return { pct, available: true, label };
}

/** 2D array: rows = discountRates, columns = growthRates. Invalid cells are null. */
export function sensitivityMatrix(base, discountRates, growthRates) {
  const matrix = [];
  if (!base || !Array.isArray(discountRates) || !Array.isArray(growthRates)) return matrix;
  for (const discountRate of discountRates) {
    const row = [];
    for (const growthRate of growthRates) {
      const result = runDCF({ ...base, growthYears1to5: growthRate, growthYears6to10: growthRate, discountRate });
      row.push(result.ok ? { discountRate, growthRate, fairValue: result.fairValue } : null);
    }
    matrix.push(row);
  }
  matrix.discountRates = discountRates;
  matrix.growthRates = growthRates;
  return matrix;
}
