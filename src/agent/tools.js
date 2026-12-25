// src/agent/tools.js — the five read-only tools the agent may call.
//
// The model chooses tools and narrates; every number comes from a tier-one
// calculator here. Tools never fetch the network themselves: data sources are
// injected as `deps` (bound by src/agent/run-live.js, faked in tests), and
// all arithmetic is delegated to src/lib (computeMetrics, healthScore,
// yearlyReturns, topMoves, runDCF, comparePeers). Pure apart from the
// injected deps — no chrome, window, fetch or document.
//
// Every tool returns { ok: true, result } or { ok: false, error } and never
// throws. Percent values are rounded to one decimal; unavailable values are
// null, never zero.
import { computeMetrics, healthScore } from "../lib/metrics.js";
import { yearlyReturns, topMoves, dailyReturns } from "../lib/returns.js";
import { runDCF, scenarioInputs, marginOfSafety } from "../lib/dcf.js";
import { comparePeers, relativePosition } from "../lib/peers.js";

export const TERMINAL_GROWTH = 0.03;
export const PRICE_WINDOW_DEFAULT_DAYS = 365;
export const PRICE_WINDOW_MIN_DAYS = 30;
export const PRICE_WINDOW_MAX_DAYS = 1825;

// Computed-metric keys that are percentages (rounded to one decimal).
const PERCENT_KEYS = new Set([
  "revenue_growth_yoy", "revenue_cagr_3y", "net_margin", "operating_margin",
  "operating_margin_change_pp", "net_margin_change_pp", "eps_growth_yoy",
  "eps_cagr_3y", "fcf_margin",
]);

const ok = (result) => ({ ok: true, result });
const fail = (error) => ({ ok: false, error });
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const round1 = (value) => (Number.isFinite(value) ? Math.round(value * 10) / 10 : null);
const normTicker = (value) => (typeof value === "string" ? value.trim().toUpperCase() : "");
function padCik(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits ? digits.padStart(10, "0") : "";
}
// Unwrap a tier-one { ok, <field> } result, or pass a plain value through.
function unwrap(res, field) {
  if (res && typeof res === "object" && "ok" in res) {
    if (!res.ok) return { ok: false };
    return { ok: true, value: field in res ? res[field] : res };
  }
  return { ok: true, value: res };
}

// ---------- resolve_ticker ----------

async function resolveTicker(args, deps) {
  const ticker = normTicker(args?.ticker);
  if (!ticker) return fail('A ticker symbol is required: pass a string such as "AAPL".');
  if (typeof deps?.fetchTickerMap !== "function") return fail("No ticker map source is configured.");
  let raw;
  try {
    raw = await deps.fetchTickerMap();
  } catch (err) {
    return fail(`Could not load the SEC company list: ${err?.message ?? String(err)}`);
  }
  if (raw?.ok === false) return fail("Could not load the SEC company list. The data source may be unavailable; try again shortly.");
  const map = raw?.map ?? raw;
  const entry = isObject(map)
    ? map[ticker] ?? Object.entries(map).find(([key]) => String(key).toUpperCase() === ticker)?.[1]
    : null;
  if (!entry) return fail(`No company named '${ticker}' was found in the SEC company list. Check the ticker and try again.`);
  const cik = padCik(entry.cik ?? entry.CIK);
  let sic = null;
  let industry = null;
  if (cik && typeof deps?.fetchSubmissions === "function") {
    try {
      const unwrapped = unwrap(await deps.fetchSubmissions(cik), "data");
      if (unwrapped.ok) {
        sic = unwrapped.value?.sic ?? null;
        industry = unwrapped.value?.sicDescription ?? null;
      }
    } catch { /* SIC/industry are extras; a failure here is not fatal */ }
  }
  return ok({ cik, name: entry.name ?? entry.title ?? null, sic, industry });
}

// ---------- get_fundamentals ----------

async function getFundamentals(args, deps) {
  const cik = padCik(args?.cik);
  if (!cik) return fail("A CIK is required: pass the 10-digit CIK returned by resolve_ticker.");
  if (typeof deps?.assembleFundamentals !== "function") return fail("No fundamentals source is configured.");
  let assembled;
  try {
    assembled = await deps.assembleFundamentals(cik);
  } catch (err) {
    return fail(`Could not load SEC fundamentals for CIK ${cik}: ${err?.message ?? String(err)}`);
  }
  if (!assembled?.ok || !isObject(assembled.metrics)) {
    return fail(`No SEC fundamentals were returned for CIK ${cik}. The company may not file with the SEC, or the data source may be unavailable.`);
  }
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
  if (Object.keys(metrics).length === 0) {
    return fail(`No usable fundamentals were returned for CIK ${cik}: every computed metric was unavailable.`);
  }
  const health = healthScore(computed);
  return ok({
    latestFy: computed.latestFy ?? assembled.latestFy ?? null,
    metrics,
    missing,
    metricCount: Object.keys(metrics).length,
    missingCount: missing.length,
    health: { score: health.score, total: health.total, label: health.label, criteria: health.criteria },
  });
}

// ---------- get_price_history ----------

async function getPriceHistory(args, deps) {
  const ticker = normTicker(args?.ticker);
  if (!ticker) return fail('A ticker symbol is required: pass a string such as "AAPL".');
  const days = Number.isFinite(args?.days)
    ? Math.min(PRICE_WINDOW_MAX_DAYS, Math.max(PRICE_WINDOW_MIN_DAYS, Math.trunc(args.days)))
    : PRICE_WINDOW_DEFAULT_DAYS;
  if (typeof deps?.fetchPrices !== "function") return fail("No price source is configured.");
  let res;
  try {
    res = await deps.fetchPrices(ticker);
  } catch (err) {
    return fail(`Could not load price history for ${ticker}: ${err?.message ?? String(err)}`);
  }
  if (!res?.ok || !Array.isArray(res.candles) || res.candles.length === 0) {
    return fail(`No price history was returned for ${ticker}. The price source may be unavailable, or the symbol may not trade.`);
  }
  const sorted = [...res.candles].sort((a, b) => String(a.date ?? "").localeCompare(String(b.date ?? "")));
  const latest = sorted[sorted.length - 1];
  const latestMs = Date.parse(latest?.date);
  let window;
  if (Number.isFinite(latestMs)) {
    const cutoff = latestMs - days * 24 * 60 * 60 * 1000;
    window = sorted.filter((c) => Number.isFinite(Date.parse(c.date)) && Date.parse(c.date) >= cutoff);
    if (window.length === 0) window = [latest];
  } else {
    window = sorted.slice(-days);
  }
  return ok({
    ticker,
    days,
    latestDate: latest?.date ?? null,
    latestClose: Number.isFinite(latest?.close) ? latest.close : null,
    count: window.length,
    yearlyReturns: yearlyReturns(window),
    topMoves: topMoves(dailyReturns(window), 5),
  });
}

// ---------- run_dcf ----------

function translateDcfRefusal(reason) {
  const detail =
    reason === "discount_rate_must_exceed_terminal_growth"
      ? "the discount rate does not exceed the terminal growth rate (3%)"
      : reason === "shares_must_be_positive"
        ? "shares must be positive"
        : "one or more inputs is not a finite number";
  return `Cannot run a valuation with these inputs: ${detail}. A discount rate must exceed the terminal growth rate, and shares must be positive.`;
}

async function runDcf(args, deps) {
  void deps;
  const fields = ["fcfBase", "shares", "netDebt", "growth", "discountRate"];
  const bad = fields.filter((field) => !Number.isFinite(args?.[field]));
  if (!args || typeof args !== "object" || bad.length > 0) {
    return fail(`Cannot run a valuation with these inputs: ${bad.join(", ")} must be finite numbers.`);
  }
  const ticker = typeof args.ticker === "string" && args.ticker.trim() !== "" ? args.ticker.trim().toUpperCase() : null;
  // The tool speaks percents (growth: 8 means 8%); runDCF takes decimals.
  const baseInput = {
    fcfBase: args.fcfBase,
    shares: args.shares,
    netDebt: args.netDebt,
    growthYears1to5: args.growth / 100,
    growthYears6to10: args.growth / 100,
    terminalGrowth: TERMINAL_GROWTH,
    discountRate: args.discountRate / 100,
  };
  const price = Number.isFinite(args.price) && args.price > 0 ? args.price : null;
  const runOne = (input) => {
    const res = runDCF(input);
    if (!res.ok) return null;
    return {
      fairValue: res.fairValue,
      enterpriseValue: res.enterpriseValue,
      marginOfSafetyPct: price === null ? null : round1(marginOfSafety(res.fairValue, price)),
    };
  };
  const base = runOne(baseInput);
  if (!base) return fail(translateDcfRefusal(runDCF(baseInput).reason));
  const scenarios = {};
  for (const kind of ["bear", "base", "bull"]) {
    const res = runOne(scenarioInputs(baseInput, kind));
    if (!res) return fail(translateDcfRefusal(runDCF(scenarioInputs(baseInput, kind)).reason));
    scenarios[kind] = res;
  }
  return ok({
    ticker,
    fairValue: base.fairValue,
    enterpriseValue: base.enterpriseValue,
    marginOfSafetyPct: base.marginOfSafetyPct,
    scenarios,
    inputsUsed: {
      ticker,
      fcfBase: args.fcfBase,
      shares: args.shares,
      netDebt: args.netDebt,
      growth: args.growth,
      discountRate: args.discountRate,
      terminalGrowth: TERMINAL_GROWTH,
      price,
    },
  });
}


// ---------- compare_peers ----------

async function loadPeerSets(deps) {
  if (typeof deps?.fetchPeerSets === "function") {
    const unwrapped = unwrap(await deps.fetchPeerSets(), "sets");
    if (!unwrapped.ok) return { ok: false, error: "Could not load the peer sets. The data source may be unavailable; try again shortly." };
    return { ok: true, sets: isObject(unwrapped.value) ? unwrapped.value : {} };
  }
  if (isObject(deps?.peerSets)) return { ok: true, sets: deps.peerSets };
  return { ok: false, error: "No peer sets are configured." };
}

// One comparison row from the injected data deps. Any failed fetch degrades
// to nulls for that part instead of throwing, so one bad peer never hides
// the rest of the comparison.
async function fetchCompanyRow(deps, ticker, tickerMap) {
  const row = { ticker, name: null, revenueGrowth: null, netMargin: null, operatingMargin: null, pe: null };
  const entry = tickerMap?.[ticker];
  if (entry) row.name = entry.name ?? entry.title ?? null;
  const cik = entry ? padCik(entry.cik ?? entry.CIK) : "";
  let eps = null;
  if (cik && typeof deps?.assembleFundamentals === "function") {
    try {
      const assembled = await deps.assembleFundamentals(cik);
      if (assembled?.ok && isObject(assembled.metrics)) {
        const m = computeMetrics(assembled).metrics;
        const val = (key) => (m[key]?.available && Number.isFinite(m[key].value) ? m[key].value : null);
        row.revenueGrowth = round1(val("revenue_growth_yoy"));
        row.netMargin = round1(val("net_margin"));
        row.operatingMargin = round1(val("operating_margin"));
        eps = val("eps_diluted");
      }
    } catch { /* row keeps nulls */ }
  }
  if (typeof deps?.fetchPrices === "function") {
    try {
      const res = await deps.fetchPrices(ticker);
      const candles = Array.isArray(res?.candles) ? res.candles : [];
      const latest = candles[candles.length - 1];
      if (Number.isFinite(latest?.close) && Number.isFinite(eps) && eps !== 0) {
        row.pe = round1(latest.close / eps);
      }
    } catch { /* pe stays null */ }
  }
  return row;
}

async function comparePeersTool(args, deps) {
  const ticker = normTicker(args?.ticker);
  if (!ticker) return fail('A ticker symbol is required: pass a string such as "AAPL".');
  let loaded;
  try {
    loaded = await loadPeerSets(deps);
  } catch (err) {
    return fail(`Could not load the peer sets: ${err?.message ?? String(err)}`);
  }
  if (!loaded.ok) return fail(loaded.error);
  const sets = loaded.sets;
  if (!Array.isArray(sets[ticker])) {
    return fail(`No peer set is configured for '${ticker}'. Available peer sets are: ${Object.keys(sets).sort().join(", ")}.`);
  }
  const peers = [...new Set(sets[ticker].filter((p) => typeof p === "string" && p.trim() !== ""))]
    .map((p) => p.trim().toUpperCase())
    .filter((p) => p !== ticker);
  if (peers.length === 0) return fail(`The peer set for '${ticker}' is empty; there is nothing to compare.`);
  let tickerMap = null;
  if (typeof deps?.fetchTickerMap === "function") {
    try {
      const raw = await deps.fetchTickerMap();
      if (raw?.ok === false) tickerMap = null;
      else tickerMap = isObject(raw?.map ?? raw) ? raw.map ?? raw : null;
    } catch { tickerMap = null; }
  }
  const targetRow = await fetchCompanyRow(deps, ticker, tickerMap);
  const peerRows = [];
  for (const peer of peers) peerRows.push(await fetchCompanyRow(deps, peer, tickerMap));
  const comparison = comparePeers(targetRow, peerRows);
  const targetPosition = {
    revenueGrowth: relativePosition(comparison.rows, comparison.rows, "revenueGrowth"),
    netMargin: relativePosition(comparison.rows, comparison.rows, "netMargin"),
    operatingMargin: relativePosition(comparison.rows, comparison.rows, "operatingMargin"),
    pe: relativePosition(comparison.rows, comparison.rows, "pe"),
  };
  return ok({ ticker, count: comparison.rows.length, rows: comparison.rows, targetPosition });
}


// ---------- Registry ----------

export const TOOLS = [
  {
    name: "resolve_ticker",
    description: "Resolve a ticker symbol to its 10-digit SEC CIK, company name and SIC industry. Call this before get_fundamentals.",
    parameters: [{ name: "ticker", type: "string", required: true, description: "Ticker symbol, e.g. AAPL" }],
    required: ["ticker"],
    readOnly: true,
    returns: "{ cik, name, sic, industry }",
    run: resolveTicker,
  },
  {
    name: "get_fundamentals",
    description: "Computed SEC fundamentals for a CIK: latest fiscal year, available metrics (percentages rounded to one decimal), unavailable metric names, and the health score.",
    parameters: [{ name: "cik", type: "string", required: true, description: "10-digit CIK from resolve_ticker" }],
    required: ["cik"],
    readOnly: true,
    returns: "{ latestFy, metrics, missing, metricCount, missingCount, health }",
    run: getFundamentals,
  },
  {
    name: "get_price_history",
    description: "Daily price history for a ticker over a window of days: latest close/date, yearly returns and the five largest daily moves.",
    parameters: [
      { name: "ticker", type: "string", required: true, description: "Ticker symbol, e.g. AAPL" },
      { name: "days", type: "integer", required: false, description: "Window in days, 30-1825 (default 365)" },
    ],
    required: ["ticker"],
    readOnly: true,
    returns: "{ ticker, days, latestDate, latestClose, count, yearlyReturns, topMoves }",
    run: getPriceHistory,
  },
  {
    name: "run_dcf",
    description: "Two-stage DCF valuation from supplied inputs, with bear/base/bull scenarios. Terminal growth is fixed at 3%; the discount rate must exceed it.",
    parameters: [
      { name: "ticker", type: "string", required: true, description: "Ticker symbol, e.g. AAPL" },
      { name: "fcfBase", type: "number", required: true, description: "Base-year free cash flow" },
      { name: "shares", type: "number", required: true, description: "Shares outstanding" },
      { name: "netDebt", type: "number", required: true, description: "Net debt (debt minus cash)" },
      { name: "growth", type: "number", required: true, description: "Annual growth rate (percent) applied in both growth stages" },
      { name: "discountRate", type: "number", required: true, description: "Discount rate (percent), must exceed 3%" },
      { name: "price", type: "number", required: false, description: "Current price, if known, to compute margin of safety" },
    ],
    required: ["ticker", "fcfBase", "shares", "netDebt", "growth", "discountRate"],
    readOnly: true,
    returns: "{ ticker, fairValue, enterpriseValue, marginOfSafetyPct, scenarios, inputsUsed }",
    run: runDcf,
  },
  {
    name: "compare_peers",
    description: "Compare a ticker with its curated peer set on revenue growth, margins and P/E, using tier-one fundamentals and prices.",
    parameters: [{ name: "ticker", type: "string", required: true, description: "Ticker symbol, e.g. AAPL" }],
    required: ["ticker"],
    readOnly: true,
    returns: "{ ticker, count, rows, targetPosition }",
    run: comparePeersTool,
  },
];

export function toolByName(name) {
  return TOOLS.find((tool) => tool.name === name) ?? null;
}

export async function runTool(name, args, deps = {}) {
  const tool = toolByName(name);
  if (!tool) return fail(`Unknown tool '${name}'. Available tools: ${TOOLS.map((t) => t.name).join(", ")}.`);
  try {
    const result = await tool.run(args ?? {}, deps ?? {});
    if (result && typeof result === "object" && "ok" in result) return result;
    return ok(result);
  } catch (err) {
    return fail(err?.message ?? String(err));
  }
}

export function toolListForPrompt() {
  return TOOLS.map((tool) => {
    const signature = tool.parameters.map((p) => `${p.name}: ${p.type}${p.required ? "" : "?"}`).join(", ");
    return `- ${tool.name}(${signature}) — ${tool.description}\n  Returns: ${tool.returns}`;
  }).join("\n");
}

export function assertReadOnly() {
  return TOOLS.length > 0 && TOOLS.every((tool) => tool.readOnly === true);
}

