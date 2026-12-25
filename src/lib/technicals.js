// src/lib/technicals.js — RSI (Wilder), moving averages, 52-week range. Pure.
import { sortCandles } from "./returns.js";

export function rsi(candles, period = 14) {
  const sorted = sortCandles(candles);
  if (!Number.isFinite(period) || period < 1) {
    return { available: false, value: null, series: [], reason: "invalid_period" };
  }
  if (sorted.length < period + 1) {
    return { available: false, value: null, series: [], reason: "insufficient_history" };
  }
  const changes = [];
  for (let i = 1; i < sorted.length; i += 1) changes.push(sorted[i].close - sorted[i - 1].close);
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 0; i < period; i += 1) {
    avgGain += Math.max(changes[i], 0);
    avgLoss += Math.max(-changes[i], 0);
  }
  avgGain /= period;
  avgLoss /= period;
  const series = [];
  const push = (index) => {
    let value;
    if (avgLoss === 0 && avgGain === 0) value = 50;
    else if (avgLoss === 0) value = 100;
    else {
      const rs = avgGain / avgLoss;
      value = 100 - 100 / (1 + rs);
    }
    series.push({ date: sorted[index].date, value: Number.isFinite(value) ? value : null });
  };
  push(period);
  for (let i = period; i < changes.length; i += 1) {
    avgGain = (avgGain * (period - 1) + Math.max(changes[i], 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-changes[i], 0)) / period;
    push(i + 1);
  }
  const last = series[series.length - 1]?.value ?? null;
  return { available: Number.isFinite(last), value: last, series, period };
}

export function movingAverage(candles, window) {
  const sorted = sortCandles(candles);
  if (!Number.isFinite(window) || window < 1) {
    return { available: false, value: null, above: null, window, reason: "invalid_window" };
  }
  if (sorted.length < window) {
    return { available: false, value: null, above: null, window, reason: "insufficient_history" };
  }
  const slice = sorted.slice(-window);
  const value = slice.reduce((sum, c) => sum + c.close, 0) / window;
  if (!Number.isFinite(value)) return { available: false, value: null, above: null, window, reason: "invalid_data" };
  const lastClose = sorted[sorted.length - 1].close;
  return { available: true, value, above: lastClose > value, window, lastClose };
}

export function movingAverages(candles) {
  return { ma50: movingAverage(candles, 50), ma200: movingAverage(candles, 200) };
}

export function rangePosition(candles, tradingDays = 252) {
  const sorted = sortCandles(candles);
  if (sorted.length === 0) return { available: false, high: null, low: null, positionPct: null, weeks: 0, reason: "no_data" };
  const slice = sorted.slice(-Math.max(1, tradingDays));
  const high = Math.max(...slice.map((c) => c.high ?? c.close));
  const low = Math.min(...slice.map((c) => c.low ?? c.close));
  const lastClose = sorted[sorted.length - 1].close;
  if (!Number.isFinite(high) || !Number.isFinite(low) || high === low) {
    return { available: false, high, low, positionPct: null, weeks: slice.length, reason: "flat_range" };
  }
  const positionPct = ((lastClose - low) / (high - low)) * 100;
  return { available: true, high, low, positionPct, weeks: slice.length, lastClose };
}

export function momentumSummary(candles) {
  const rsiResult = rsi(candles, 14);
  const { ma50, ma200 } = movingAverages(candles);
  const range = rangePosition(candles);
  const reasons = [];
  let score = 0;

  if (rsiResult.available && rsiResult.value < 30) reasons.push(`RSI ${rsiResult.value.toFixed(1)} is below 30 (oversold)`);
  if (rsiResult.available && rsiResult.value >= 55 && rsiResult.value <= 70) { score += 1; reasons.push(`RSI ${rsiResult.value.toFixed(1)} is between 55 and 70`); }
  if (rsiResult.available && rsiResult.value > 70) reasons.push(`RSI ${rsiResult.value.toFixed(1)} is above 70 (overbought)`);
  if (rsiResult.available && rsiResult.value >= 45 && rsiResult.value < 55) reasons.push(`RSI ${rsiResult.value.toFixed(1)} is neutral (45 to 55)`);
  if (rsiResult.available && rsiResult.value < 45 && rsiResult.value >= 30) { score -= 1; reasons.push(`RSI ${rsiResult.value.toFixed(1)} is below 45`); }
  if (ma50.available) {
    if (ma50.above) { score += 1; reasons.push(`Price is above the 50-day average (${ma50.value.toFixed(2)})`); }
    else { score -= 1; reasons.push(`Price is below the 50-day average (${ma50.value.toFixed(2)})`); }
  } else reasons.push("50-day average unavailable (insufficient history)");
  if (ma200.available) {
    if (ma200.above) { score += 1; reasons.push(`Price is above the 200-day average (${ma200.value.toFixed(2)})`); }
    else { score -= 1; reasons.push(`Price is below the 200-day average (${ma200.value.toFixed(2)})`); }
  } else reasons.push("200-day average unavailable (insufficient history)");
  if (range.available) {
    if (range.positionPct >= 70) { score += 1; reasons.push(`Price is in the top 30% of its 52-week range (${range.positionPct.toFixed(0)}%)`); }
    else if (range.positionPct <= 30) { score -= 1; reasons.push(`Price is in the bottom 30% of its 52-week range (${range.positionPct.toFixed(0)}%)`); }
    else reasons.push(`Price sits mid-range at ${range.positionPct.toFixed(0)}% of its 52-week range`);
  } else reasons.push("52-week range unavailable");

  let label = "neutral";
  if (rsiResult.available && rsiResult.value < 30) label = "oversold";
  else if (score >= 3) label = "strong";
  else if (score === 2) label = "constructive";
  else if (score <= -2) label = "weak";
  else if (score === -1) label = "weak";
  return { rsi: rsiResult, ma50, ma200, range, label, reasons, score };
}
