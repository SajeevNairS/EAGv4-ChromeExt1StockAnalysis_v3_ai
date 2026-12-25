// src/lib/fact-sheet.js — the fact sheet: one plain JSON object holding
// every number the report model is allowed to use. Tier-one code computes
// the inputs; this module only rounds, shapes and fingerprints them.
// It never recomputes a metric and never touches chrome/fetch/window.
function isFiniteNumber(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function roundTo(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

// Percent and ratio values keep one decimal, whole-dollar values are
// rounded to whole dollars, and per-share dollar values (EPS) keep two
// decimals so 6.75 is not destroyed by whole-dollar rounding.
function metricDecimals(key, unit, entry) {
  if (Number.isInteger(entry?.precision)) return entry.precision;
  if (unit === "usd" && /eps/i.test(String(key))) return 2;
  if (unit === "usd") return 0;
  return 1;
}

function pickMetric(key, entry) {
  if (!entry || typeof entry !== "object") return null;
  if (entry.available === false) return null;
  if (!isFiniteNumber(entry.value)) return null;
  const unit = entry.unit ?? "ratio";
  return { value: roundTo(entry.value, metricDecimals(key, unit, entry)), unit };
}

function pickNumber(value, decimals) {
  return isFiniteNumber(value) ? roundTo(value, decimals) : null;
}

function pickHealth(health) {
  if (!health || typeof health !== "object" || !isFiniteNumber(health.score) || !isFiniteNumber(health.total)) return null;
  const criteria = Array.isArray(health.criteria)
    ? health.criteria
        .filter((c) => c && typeof c.name === "string")
        .map((c) => ({
          name: c.name,
          threshold: typeof c.threshold === "string" ? c.threshold : "",
          actual: isFiniteNumber(c.actual) ? roundTo(c.actual, 1) : null,
          passed: Boolean(c.passed),
        }))
    : [];
  return { score: health.score, total: health.total, label: typeof health.label === "string" ? health.label : "", criteria };
}

function pickScenario(scenario) {
  if (!scenario || typeof scenario !== "object") return null;
  const picked = {};
  const fairValue = pickNumber(scenario.fairValue, 1);
  const margin = pickNumber(scenario.marginOfSafetyPct, 1);
  if (fairValue !== null) picked.fairValue = fairValue;
  if (margin !== null) picked.marginOfSafetyPct = margin;
  return Object.keys(picked).length ? picked : null;
}

function pickDcf(dcf) {
  if (!dcf || typeof dcf !== "object") return null;
  const picked = {};
  const fairValue = pickNumber(dcf.fairValue, 1);
  const price = pickNumber(dcf.price, 1);
  const margin = pickNumber(dcf.marginOfSafetyPct, 1);
  if (fairValue !== null) picked.fairValue = fairValue;
  if (price !== null) picked.price = price;
  if (margin !== null) picked.marginOfSafetyPct = margin;
  if (dcf.scenarios && typeof dcf.scenarios === "object") {
    const scenarios = {};
    for (const key of ["bear", "base", "bull"]) {
      const scenario = pickScenario(dcf.scenarios[key]);
      if (scenario) scenarios[key] = scenario;
    }
    if (Object.keys(scenarios).length) picked.scenarios = scenarios;
  }
  return Object.keys(picked).length ? picked : null;
}

function pickTechnicals(technicals) {
  if (!technicals || typeof technicals !== "object") return null;
  const picked = {};
  const rsi = pickNumber(technicals.rsi, 1);
  if (rsi !== null) picked.rsi = rsi;
  if (typeof technicals.aboveMa50 === "boolean") picked.aboveMa50 = technicals.aboveMa50;
  if (typeof technicals.aboveMa200 === "boolean") picked.aboveMa200 = technicals.aboveMa200;
  const range = pickNumber(technicals.rangePositionPct, 1);
  if (range !== null) picked.rangePositionPct = range;
  return Object.keys(picked).length ? picked : null;
}

function pickMonth(month) {
  if (!month) return null;
  if (typeof month === "string") return { month };
  if (typeof month !== "object") return null;
  const picked = {};
  if (typeof month.month === "string") picked.month = month.month;
  const meanPct = pickNumber(month.meanPct, 1);
  if (meanPct !== null) picked.meanPct = meanPct;
  return Object.keys(picked).length ? picked : null;
}

function pickReturns(returns) {
  if (!returns || typeof returns !== "object") return null;
  const picked = {};
  const oneYear = pickNumber(returns.oneYearPct, 1);
  if (oneYear !== null) picked.oneYearPct = oneYear;
  const threeYear = pickNumber(returns.threeYearCagrPct, 1);
  if (threeYear !== null) picked.threeYearCagrPct = threeYear;
  const best = pickMonth(returns.bestMonth);
  if (best) picked.bestMonth = best;
  const worst = pickMonth(returns.worstMonth);
  if (worst) picked.worstMonth = worst;
  return Object.keys(picked).length ? picked : null;
}

// Deterministic serialisation: keys sorted recursively, so the same
// fact sheet always produces the same fingerprint regardless of the
// order the caller built the object in.
export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function fingerprintFor(sheet) {
  let hash = 0x811c9dc5;
  const text = stableStringify(sheet);
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function buildFactSheet(input) {
  if (!input || typeof input.ticker !== "string" || !input.ticker.trim()) return null;
  const sheet = { ticker: input.ticker.trim().toUpperCase() };
  if (typeof input.name === "string" && input.name.trim()) sheet.name = input.name.trim();
  if (Number.isInteger(input.fiscalYear)) sheet.fiscalYear = input.fiscalYear;
  if (input.metrics && typeof input.metrics === "object") {
    const metrics = {};
    for (const [key, entry] of Object.entries(input.metrics)) {
      const picked = pickMetric(key, entry);
      if (picked) metrics[key] = picked;
    }
    if (Object.keys(metrics).length) sheet.metrics = metrics;
  }
  const health = pickHealth(input.health);
  if (health) sheet.health = health;
  const dcf = pickDcf(input.dcf);
  if (dcf) sheet.dcf = dcf;
  const technicals = pickTechnicals(input.technicals);
  if (technicals) sheet.technicals = technicals;
  const returns = pickReturns(input.returns);
  if (returns) sheet.returns = returns;
  sheet.fingerprint = fingerprintFor(sheet);
  return sheet;
}

// Every finite number in the fact sheet, in traversal order. These are
// the only numbers prose may use (see number-trace.js).
export function factSheetNumbers(sheet) {
  const numbers = [];
  const walk = (value) => {
    if (isFiniteNumber(value)) numbers.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  if (sheet && typeof sheet === "object") {
    for (const [key, value] of Object.entries(sheet)) {
      if (key === "fingerprint") continue; // a hash, not a usable figure
      walk(value);
    }
  }
  return numbers;
}

// Map of dotted path -> numeric value, for citation checking. Paths are
// exactly the shapes validateReport accepts, e.g. "metrics.revenue_growth_yoy",
// "health.score", "dcf.scenarios.bear.fairValue", "returns.bestMonth.meanPct".
export function factSheetPaths(sheet) {
  const paths = new Map();
  const walk = (value, path) => {
    if (isFiniteNumber(value)) paths.set(path, value);
    else if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${path}.${index}`));
    } else if (value && typeof value === "object") {
      // Metric entries are { value, unit }: cite the metric itself
      // ("metrics.revenue_growth_yoy"), not the nested .value field.
      if (path === "metrics") {
        for (const [key, entry] of Object.entries(value)) {
          if (entry && typeof entry === "object" && isFiniteNumber(entry.value)) {
            paths.set(`metrics.${key}`, entry.value);
          }
        }
        return;
      }
      for (const [key, child] of Object.entries(value)) {
        walk(child, path ? `${path}.${key}` : key);
      }
    }
  };
  if (sheet && typeof sheet === "object") {
    for (const [key, value] of Object.entries(sheet)) {
      if (key === "fingerprint") continue;
      walk(value, key);
    }
  }
  return paths;
}

