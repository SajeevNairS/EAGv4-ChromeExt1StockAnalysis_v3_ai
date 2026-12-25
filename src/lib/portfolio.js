// src/lib/portfolio.js — pure holdings & P&L. Always returns NEW arrays.
const DUPLICATE_ERROR = "That ticker is already in your portfolio. Edit the existing holding instead.";

function validHoldingInput({ ticker, shares, costBasis } = {}) {
  if (typeof ticker !== "string" || ticker.trim() === "") return "Ticker is required.";
  if (!Number.isFinite(shares) || shares <= 0) return "Shares must be a positive number.";
  if (!Number.isFinite(costBasis) || costBasis <= 0) return "Cost basis must be a positive number.";
  return null;
}

export function addHolding(holdings, input) {
  const base = Array.isArray(holdings) ? holdings : [];
  const error = validHoldingInput(input);
  if (error) return { ok: false, holdings: base, error };
  const ticker = input.ticker.trim().toUpperCase();
  if (base.some((h) => h.ticker.toUpperCase() === ticker)) {
    return { ok: false, holdings: base, error: DUPLICATE_ERROR };
  }
  return { ok: true, holdings: [...base, { ticker, shares: input.shares, costBasis: input.costBasis }], error: null };
}

export function updateHolding(holdings, ticker, patch) {
  const base = Array.isArray(holdings) ? holdings : [];
  const key = typeof ticker === "string" ? ticker.trim().toUpperCase() : "";
  const index = base.findIndex((h) => h.ticker.toUpperCase() === key);
  if (index === -1) return { ok: false, holdings: base, error: "Holding not found." };
  const next = { ...base[index] };
  if (patch?.shares !== undefined) {
    if (!Number.isFinite(patch.shares) || patch.shares <= 0) return { ok: false, holdings: base, error: "Shares must be a positive number." };
    next.shares = patch.shares;
  }
  if (patch?.costBasis !== undefined) {
    if (!Number.isFinite(patch.costBasis) || patch.costBasis <= 0) return { ok: false, holdings: base, error: "Cost basis must be a positive number." };
    next.costBasis = patch.costBasis;
  }
  if (typeof patch?.ticker === "string" && patch.ticker.trim() !== "") {
    const newTicker = patch.ticker.trim().toUpperCase();
    if (base.some((h, i) => i !== index && h.ticker.toUpperCase() === newTicker)) {
      return { ok: false, holdings: base, error: DUPLICATE_ERROR };
    }
    next.ticker = newTicker;
  }
  const updated = [...base];
  updated[index] = next;
  return { ok: true, holdings: updated, error: null };
}

export function removeHolding(holdings, ticker) {
  const base = Array.isArray(holdings) ? holdings : [];
  const key = typeof ticker === "string" ? ticker.trim().toUpperCase() : "";
  if (!base.some((h) => h.ticker.toUpperCase() === key)) {
    return { ok: false, holdings: base, error: "Holding not found." };
  }
  return { ok: true, holdings: base.filter((h) => h.ticker.toUpperCase() !== key), error: null };
}

export function holdingValue(holding, latestPrice) {
  const costValue = Number.isFinite(holding?.shares) && Number.isFinite(holding?.costBasis) ? holding.shares * holding.costBasis : null;
  if (!Number.isFinite(latestPrice) || latestPrice <= 0) {
    return { marketValue: null, costValue, gain: null, gainPct: null, available: false, reason: "no_price" };
  }
  const marketValue = holding.shares * latestPrice;
  const gain = marketValue - costValue;
  const gainPct = costValue && costValue !== 0 ? (gain / costValue) * 100 : null;
  return { marketValue, costValue, gain, gainPct: Number.isFinite(gainPct) ? gainPct : null, available: true, reason: null };
}

export function portfolioTotals(holdings, priceMap) {
  const base = Array.isArray(holdings) ? holdings : [];
  const prices = priceMap && typeof priceMap === "object" ? priceMap : {};
  const rows = [];
  const missing = [];
  let marketValue = 0;
  let costValue = 0;
  let pricedCount = 0;
  for (const holding of base) {
    const price = prices[holding.ticker.toUpperCase()] ?? prices[holding.ticker];
    const value = holdingValue(holding, price);
    rows.push({ ...holding, price: Number.isFinite(price) ? price : null, ...value });
    if (value.available) {
      marketValue += value.marketValue;
      costValue += value.costValue;
      pricedCount += 1;
    } else {
      missing.push(holding.ticker);
    }
  }
  const gain = marketValue - costValue;
  return {
    marketValue: pricedCount ? marketValue : 0,
    costValue: pricedCount ? costValue : 0,
    gain: pricedCount ? gain : 0,
    gainPct: pricedCount && costValue !== 0 ? (gain / costValue) * 100 : null,
    missing,
    rows,
    pricedCount,
    available: pricedCount > 0,
  };
}
