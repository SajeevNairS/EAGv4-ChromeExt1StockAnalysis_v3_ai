// src/lib/returns.js — daily / yearly / monthly returns. Pure; never NaN.
export function sortCandles(candles) {
  if (!Array.isArray(candles)) return [];
  return [...candles]
    .filter((c) => c && typeof c.date === "string" && Number.isFinite(c.close))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

function pctChange(from, to) {
  if (!Number.isFinite(from) || !Number.isFinite(to) || from === 0) return null;
  const value = ((to - from) / from) * 100;
  return Number.isFinite(value) ? value : null;
}

export function dailyReturns(candles) {
  const sorted = sortCandles(candles);
  const out = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const pct = pctChange(sorted[i - 1].close, sorted[i].close);
    if (pct === null) continue; // zero previous close: skip, never Infinity
    out.push({ date: sorted[i].date, pct });
  }
  return out;
}

export function yearlyReturns(candles) {
  const sorted = sortCandles(candles);
  const byYear = new Map();
  for (const candle of sorted) {
    const year = Number(candle.date.slice(0, 4));
    if (!Number.isFinite(year)) continue;
    const group = byYear.get(year) ?? [];
    group.push(candle);
    byYear.set(year, group);
  }
  const out = [];
  for (const [year, group] of [...byYear.entries()].sort((a, b) => a[0] - b[0])) {
    const first = group[0];
    const last = group[group.length - 1];
    const pct = pctChange(first.close, last.close);
    if (pct === null) continue;
    out.push({ year, pct, firstDate: first.date, lastDate: last.date, firstClose: first.close, lastClose: last.close });
  }
  return out;
}

/** Year x month grid. Single-candle months are null: first == last would fake 0%. */
export function monthlyMatrix(candles) {
  const sorted = sortCandles(candles);
  const byMonth = new Map();
  for (const candle of sorted) {
    const year = candle.date.slice(0, 4);
    const month = Number(candle.date.slice(5, 7));
    if (!Number.isFinite(month) || month < 1 || month > 12) continue;
    const key = `${year}-${month}`;
    const group = byMonth.get(key) ?? [];
    group.push(candle);
    byMonth.set(key, group);
  }
  const cells = {};
  const yearsSet = new Set();
  for (const [key, group] of byMonth) {
    const [yearStr, monthStr] = key.split("-");
    yearsSet.add(Number(yearStr));
    if (group.length < 2) {
      cells[key] = null;
      continue;
    }
    cells[key] = pctChange(group[0].close, group[group.length - 1].close);
  }
  return {
    years: [...yearsSet].sort((a, b) => a - b),
    months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    cells,
  };
}

export function topMoves(returns, n = 10) {
  if (!Array.isArray(returns) || !Number.isFinite(n) || n <= 0) return [];
  return [...returns]
    .filter((r) => r && Number.isFinite(r.pct))
    .sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct))
    .slice(0, n);
}

/** Percent change over the last `tradingDays` candles (null when not enough). */
export function priceReturn(candles, tradingDays) {
  const sorted = sortCandles(candles);
  if (!Number.isFinite(tradingDays) || tradingDays < 1 || sorted.length <= tradingDays) return null;
  return pctChange(sorted[sorted.length - 1 - tradingDays].close, sorted[sorted.length - 1].close);
}
