// src/agent/analysis-snapshot.js — the loaded analysis as one tool result.
//
// The dashboard renders Fundamentals, Returns, Valuation, Peers and Report
// from its own state (SEC bundle, candles, the Valuation tab's current DCF
// inputs, the computed peer table, the retained report). The other agent
// tools re-fetch from sources, so they can never see the Valuation tab's
// edited inputs or the generated report. This module closes that gap: the
// dashboard hands over the state it already computed and this builder turns
// it into the same shapes the tools return — every number still comes from
// a tier-one calculator (computeMetrics, healthScore, momentumSummary,
// priceReturn, yearlyReturns, runDCF), never from the model. Pure: no
// chrome, window, fetch or document; inputs are plain values.
import { computeMetrics, healthScore } from "../lib/metrics.js";
import { yearlyReturns, topMoves, dailyReturns, priceReturn, sortCandles } from "../lib/returns.js";
import { runDCF, scenarioInputs, marginOfSafety, sensitivityMatrix } from "../lib/dcf.js";
import { momentumSummary } from "../lib/technicals.js";

// Computed-metric keys that are percentages (rounded to one decimal).
const PERCENT_KEYS = new Set([
  "revenue_growth_yoy", "revenue_cagr_3y", "net_margin", "operating_margin",
  "operating_margin_change_pp", "net_margin_change_pp", "eps_growth_yoy",
  "eps_cagr_3y", "fcf_margin",
]);

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const round1 = (value) => (Number.isFinite(value) ? Math.round(value * 10) / 10 : null);
const finiteOrNull = (value) => (Number.isFinite(value) ? value : null);

// ---------- Fundamentals (shared with get_fundamentals) ----------

// Build the fundamentals summary from an assembled SEC bundle: computed
// metrics (percents rounded to one decimal), the unavailable metric names,
// and the health score. { ok: false, reason } distinguishes "no bundle at
// all" from "bundle present, but every metric unavailable".
export function fundamentalsSummary(assembled) {
  if (!assembled?.ok || !isObject(assembled.metrics)) return { ok: false, reason: "no_source" };
  const computed = computeMetrics(assembled);
  const metrics = {};
  const missing = [];
  for (const [key, entry] of Object.entries(computed.metrics ?? {})) {
    if (entry?.available && Number.isFinite(entry.value)) {
      metrics[key] = PERCENT_KEYS.has(key) ? round1(entry.value) : entry.value;
    } else {
      missing.push(key);
    }
  }
  if (Object.keys(metrics).length === 0) return { ok: false, reason: "no_usable" };
  const health = healthScore(computed);
  return {
    ok: true,
    latestFy: computed.latestFy ?? assembled.latestFy ?? null,
    metrics,
    missing,
    metricCount: Object.keys(metrics).length,
    missingCount: missing.length,
    health: { score: health.score, total: health.total, label: health.label, criteria: health.criteria },
  };
}

// ---------- Technicals (shared with get_technicals) ----------

// Shape a momentumSummary() result for the agent: the same fields
// get_technicals returns, minus ticker/days/count bookkeeping.
export function technicalSummary(candles) {
  const summary = momentumSummary(candles);
  const latest = candles[candles.length - 1];
  const movingAverage = (m) => ({
    available: m.available,
    value: Number.isFinite(m.value) ? m.value : null,
    above: m.available ? m.above : null,
    window: m.window,
  });
  return {
    latestDate: latest?.date ?? null,
    latestClose: Number.isFinite(latest?.close) ? latest.close : null,
    count: candles.length,
    rsi: { available: summary.rsi.available, value: round1(summary.rsi.value), period: summary.rsi.period },
    ma50: movingAverage(summary.ma50),
    ma200: movingAverage(summary.ma200),
    range52w: {
      available: summary.range.available,
      high: Number.isFinite(summary.range.high) ? summary.range.high : null,
      low: Number.isFinite(summary.range.low) ? summary.range.low : null,
      positionPct: round1(summary.range.positionPct),
      weeks: summary.range.weeks,
    },
    label: summary.label,
    score: summary.score,
    reasons: summary.reasons,
  };
}


// ---------- Sections ----------

function priceSection(candles) {
  const sorted = sortCandles(candles);
  if (sorted.length === 0) return null;
  const latest = sorted[sorted.length - 1];
  const prev = sorted.length > 1 ? sorted[sorted.length - 2] : null;
  const change = prev ? latest.close - prev.close : null;
  return {
    date: latest.date,
    close: latest.close,
    change: change === null ? null : Math.round(change * 10000) / 10000,
    changePct: prev ? round1(((latest.close - prev.close) / prev.close) * 100) : null,
    bars: sorted.length,
    firstDate: sorted[0].date,
  };
}

function returnsSection(candles) {
  const sorted = sortCandles(candles);
  if (sorted.length < 2) return null;
  const yearly = yearlyReturns(sorted).map((y) => ({ year: y.year, pct: round1(y.pct) }));
  const moves = topMoves(dailyReturns(sorted), 5).map((m) => ({ date: m.date, pct: round1(m.pct) }));
  return {
    oneYearPct: round1(priceReturn(sorted, 252)),
    threeYearPct: round1(priceReturn(sorted, 756)),
    fiveYearPct: round1(priceReturn(sorted, 1260)),
    sinceFirstPct: round1(priceReturn(sorted, Math.max(1, sorted.length - 1))),
    yearlyReturns: yearly,
    topMoves: moves,
  };
}

// Inputs in the agent's units: money absolute, rates in percent.
function valuationInputs(inputs) {
  return {
    fcfBase: inputs.fcfBase,
    shares: inputs.shares,
    netDebt: inputs.netDebt,
    growthYears1to5Pct: round1(inputs.growthYears1to5 * 100),
    growthYears6to10Pct: round1(inputs.growthYears6to10 * 100),
    terminalGrowthPct: round1(inputs.terminalGrowth * 100),
    discountRatePct: round1(inputs.discountRate * 100),
  };
}

// The Valuation tab's DCF, recomputed from the inputs the tab currently
// shows (edited by the user, or seeded defaults when the tab was never
// rendered). Same scenario offsets and sensitivity window as runValuation.
function valuationSection(inputs, source, price) {
  if (!isObject(inputs) || !["fcfBase", "shares", "netDebt", "growthYears1to5", "growthYears6to10", "terminalGrowth", "discountRate"].every((k) => Number.isFinite(inputs[k]))) {
    return null;
  }
  const shape = (result) => {
    if (!result?.ok) return null;
    const mos = marginOfSafety(result.fairValue, price);
    return {
      fairValue: result.fairValue,
      enterpriseValue: result.enterpriseValue,
      pvExplicit: result.pvExplicit,
      pvTerminal: result.pvTerminal,
      terminalValue: result.terminalValue,
      marginOfSafetyPct: mos.available ? round1(mos.pct) : null,
      signal: mos.available ? mos.label : null,
    };
  };
  const base = runDCF(inputs);
  if (!base.ok) return { available: false, reason: base.reason, source, inputs: valuationInputs(inputs) };
  const scenarios = {};
  for (const kind of ["bear", "base", "bull"]) {
    scenarios[kind] = shape(runDCF(scenarioInputs(inputs, kind)));
  }
  const offsets = [-0.04, -0.02, 0, 0.02, 0.04];
  const discountRates = offsets.map((d) => inputs.discountRate + d);
  const growthRates = offsets.map((g) => inputs.growthYears1to5 + g);
  const grid = sensitivityMatrix(inputs, discountRates, growthRates);
  return {
    available: true,
    source,
    inputs: valuationInputs(inputs),
    base: scenarios.base,
    scenarios,
    schedule: base.schedule.map((y) => ({
      year: y.year,
      growthPct: round1(y.growth * 100),
      fcf: y.fcf,
      pv: y.pv,
    })),
    sensitivity: {
      discountRates: discountRates.map((v) => round1(v * 100)),
      growthRates: growthRates.map((v) => round1(v * 100)),
      rows: grid.map((row) => row.map((cell) => (cell ? { fairValue: cell.fairValue } : null))),
    },
  };
}

function peersSection(peers) {
  if (!isObject(peers) || !Array.isArray(peers.rows) || peers.rows.length === 0) return null;
  const clean = (row) => ({
    ticker: row.ticker,
    name: row.name ?? null,
    revenueGrowth: round1(row.revenueGrowth),
    netMargin: round1(row.netMargin),
    operatingMargin: round1(row.operatingMargin),
    pe: round1(row.pe),
    isTarget: Boolean(row.isTarget),
  });
  const medians = isObject(peers.medians)
    ? {
        revenueGrowth: round1(peers.medians.revenueGrowth),
        netMargin: round1(peers.medians.netMargin),
        operatingMargin: round1(peers.medians.operatingMargin),
        pe: round1(peers.medians.pe),
      }
    : null;
  return { rows: peers.rows.map(clean), medians };
}

function reportSection(report) {
  if (!isObject(report) || (!report.verdict && !isObject(report.sections))) return null;
  const sections = {};
  for (const [key, value] of Object.entries(report.sections ?? {})) {
    if (typeof value === "string" && value.trim() !== "") sections[key] = value;
  }
  return {
    verdict: typeof report.verdict === "string" ? report.verdict : null,
    confidence: finiteOrNull(report.confidence),
    sections,
    citationCount: Array.isArray(report.citations) ? report.citations.length : null,
    storedAt: Number.isFinite(report.storedAt) ? report.storedAt : null,
    source: typeof report.source === "string" ? report.source : null,
  };
}

// ---------- Builder ----------

// Assemble the loaded analysis from dashboard state. `input` is the plain
// object the dashboard builds (see dashboard.js buildCurrentAnalysisInput):
// { ticker, name, priceOnly, priceSource, candles, fundamentals, dcfInputs,
//   dcfSource, peers, report }. Sections that have no data yet are null —
// the agent must say so rather than re-fetching what the tab already
// rendered (or inventing what it never rendered).
export function buildCurrentAnalysis(input) {
  if (!isObject(input)) return { ok: false, error: "No loaded analysis was supplied." };
  const ticker = typeof input.ticker === "string" ? input.ticker.trim().toUpperCase() : "";
  if (!ticker) return { ok: false, error: "No company is loaded in the dashboard yet. Load a ticker first." };
  const candles = Array.isArray(input.candles) ? input.candles : [];
  const summary = fundamentalsSummary(input.fundamentals);
  const price = priceSection(candles);
  return {
    ok: true,
    result: {
      company: {
        ticker,
        name: typeof input.name === "string" && input.name.trim() !== "" ? input.name : ticker,
        priceOnly: Boolean(input.priceOnly),
        priceSource: typeof input.priceSource === "string" ? input.priceSource : null,
      },
      price,
      fundamentals: summary.ok ? {
        latestFy: summary.latestFy,
        metrics: summary.metrics,
        missing: summary.missing,
        metricCount: summary.metricCount,
        missingCount: summary.missingCount,
        health: summary.health,
      } : null,
      returns: returnsSection(candles),
      technicals: candles.length ? technicalSummary(sortCandles(candles)) : null,
      valuation: valuationSection(input.dcfInputs, input.dcfSource === "seeded" ? "seeded" : "tab", price?.close ?? null),
      peers: peersSection(input.peers),
      report: reportSection(input.report),
    },
  };
}
