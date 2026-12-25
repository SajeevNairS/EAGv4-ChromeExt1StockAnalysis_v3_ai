// src/lib/metrics.js — derived fundamentals. Pure; every output is
// { value, available, reason } so missing inputs propagate, never NaN.
const unavail = (reason) => ({ value: null, available: false, reason });
const avail = (value) => (Number.isFinite(value) ? { value, available: true, reason: null } : unavail("non_finite_result"));
const at = (series, fy) => (Array.isArray(series) && Number.isFinite(fy) ? series.find((e) => e.fy === fy && Number.isFinite(e.val)) ?? null : null);
const pctChange = (from, to) => (Number.isFinite(from) && Number.isFinite(to) && from !== 0 ? ((to - from) / from) * 100 : null);
const cagr = (latest, earlier, years) => (Number.isFinite(latest) && Number.isFinite(earlier) && latest > 0 && earlier > 0 && years > 0 ? (Math.pow(latest / earlier, 1 / years) - 1) * 100 : null);
function getSeries(fundamentals, key) {
  if (!fundamentals || typeof fundamentals !== "object") return [];
  const fromMetrics = fundamentals.metrics?.[key]?.series;
  if (Array.isArray(fromMetrics)) return fromMetrics;
  if (Array.isArray(fundamentals[key])) return fundamentals[key];
  if (Array.isArray(fundamentals.metrics?.[key])) return fundamentals.metrics[key];
  return [];
}
export function computeMetrics(fundamentals) {
  const s = {
    revenue: getSeries(fundamentals, "revenue"), net_income: getSeries(fundamentals, "net_income"),
    operating_income: getSeries(fundamentals, "operating_income"), eps_diluted: getSeries(fundamentals, "eps_diluted"),
    operating_cash_flow: getSeries(fundamentals, "operating_cash_flow"), capex: getSeries(fundamentals, "capex"),
    cash: getSeries(fundamentals, "cash"), debt: getSeries(fundamentals, "debt"),
    equity: getSeries(fundamentals, "equity"), shares: getSeries(fundamentals, "shares"),
  };
  const latestFy = Number.isFinite(fundamentals?.latestFy)
    ? fundamentals.latestFy
    : Math.max(0, ...Object.values(s).flatMap((a) => a.map((e) => e.fy).filter(Number.isFinite))) || null;
  const rev = at(s.revenue, latestFy), prevRev = at(s.revenue, latestFy - 1);
  const threeRev = at(s.revenue, latestFy - 3) ?? (s.revenue.length >= 4 ? [...s.revenue].sort((a, b) => a.fy - b.fy)[s.revenue.length - 4] : null);
  const ni = at(s.net_income, latestFy), prevNi = at(s.net_income, latestFy - 1);
  const oi = at(s.operating_income, latestFy), prevOi = at(s.operating_income, latestFy - 1);
  const eps = at(s.eps_diluted, latestFy), prevEps = at(s.eps_diluted, latestFy - 1), threeEps = at(s.eps_diluted, latestFy - 3);
  const ocf = at(s.operating_cash_flow, latestFy), capex = at(s.capex, latestFy);
  const cash = at(s.cash, latestFy), debt = at(s.debt, latestFy), equity = at(s.equity, latestFy), shares = at(s.shares, latestFy);
  const revGrowth = pctChange(prevRev?.val, rev?.val);
  const netMargin = rev?.val && ni ? (ni.val / rev.val) * 100 : null;
  const opMargin = rev?.val && oi ? (oi.val / rev.val) * 100 : null;
  const prevOpMargin = prevRev?.val && prevOi ? (prevOi.val / prevRev.val) * 100 : null;
  const prevNetMargin = prevRev?.val && prevNi ? (prevNi.val / prevRev.val) * 100 : null;
  const fcf = ocf && capex ? ocf.val - capex.val : null;
  const netDebt = debt && cash ? debt.val - cash.val : null;
  const metrics = {
    revenue_growth_yoy: revGrowth === null ? unavail("missing_or_zero_prior_revenue") : avail(revGrowth),
    revenue_cagr_3y: (() => { const v = cagr(rev?.val, threeRev?.val, 3); return v === null ? unavail("missing_or_non_positive_revenue_3y_ago") : avail(v); })(),
    net_margin: netMargin === null ? unavail("missing_revenue_or_net_income") : avail(netMargin),
    operating_margin: opMargin === null ? unavail("missing_revenue_or_operating_income") : avail(opMargin),
    operating_margin_change_pp: opMargin === null || prevOpMargin === null ? unavail("missing_operating_margin_history") : avail(opMargin - prevOpMargin),
    net_margin_change_pp: netMargin === null || prevNetMargin === null ? unavail("missing_net_margin_history") : avail(netMargin - prevNetMargin),
    eps_diluted: eps ? avail(eps.val) : unavail("missing_eps"),
    eps_growth_yoy: (() => { const v = pctChange(prevEps?.val, eps?.val); return v === null ? unavail("missing_eps_history") : avail(v); })(),
    eps_cagr_3y: (() => { const v = cagr(eps?.val, threeEps?.val, 3); return v === null ? unavail("missing_or_non_positive_eps_3y_ago") : avail(v); })(),
    free_cash_flow: fcf === null ? unavail("missing_operating_cash_flow_or_capex") : avail(fcf),
    fcf_margin: fcf === null || !rev?.val ? unavail("missing_free_cash_flow_or_revenue") : avail((fcf / rev.val) * 100),
    net_debt: netDebt === null ? unavail("missing_debt_or_cash") : avail(netDebt),
    debt_to_equity: debt && equity && equity.val !== 0 ? avail(debt.val / equity.val) : unavail("missing_debt_or_equity"),
    revenue_latest: rev ? avail(rev.val) : unavail("missing_revenue"),
    net_income_latest: ni ? avail(ni.val) : unavail("missing_net_income"),
    shares_latest: shares ? avail(shares.val) : unavail("missing_shares"),
    latest_fy: latestFy ? avail(latestFy) : unavail("no_fiscal_years"),
  };
  const chartSeries = (name) => [...s[name]].filter((e) => Number.isFinite(e.fy) && Number.isFinite(e.val)).sort((a, b) => a.fy - b.fy).map((e) => ({ fy: e.fy, value: e.val }));
  return {
    metrics,
    series: {
      revenue_series: chartSeries("revenue"), net_income_series: chartSeries("net_income"), eps_series: chartSeries("eps_diluted"),
      operating_margin_series: chartSeries("revenue").map((r) => ({ fy: r.fy, value: at(s.operating_income, r.fy) && r.value ? (at(s.operating_income, r.fy).val / r.value) * 100 : null })).filter((p) => Number.isFinite(p.value)),
    },
    latestFy,
    latestEntries: { revenue: rev, net_income: ni, operating_income: oi, eps, fcf, netDebt },
  };
}

export function healthScore(input) {
  // Accept computeMetrics() output or a bare computed-metrics dict. Also
  // tolerate raw SEC fundamentals ({ metrics: { revenue: { series: [...] } } }):
  // its entries have no `value`, so scoring them directly would miss every
  // computed key (revenue_growth_yoy, net_margin, …) and report a bogus 0/6.
  const isRawFundamentals = input?.metrics
    && !("revenue_growth_yoy" in input.metrics)
    && Object.values(input.metrics).some((entry) => Array.isArray(entry?.series));
  const metrics = isRawFundamentals ? computeMetrics(input).metrics : (input?.metrics ?? input ?? {});
  const get = (key) => (Number.isFinite(metrics[key]?.value) ? metrics[key].value : null);
  const criteria = [
    { name: "Positive revenue growth", threshold: "> 0%", actual: get("revenue_growth_yoy"), passed: (get("revenue_growth_yoy") ?? 0) > 0 },
    { name: "Positive net margin", threshold: "> 0%", actual: get("net_margin"), passed: (get("net_margin") ?? 0) > 0 },
    { name: "Operating margin above 10%", threshold: "> 10%", actual: get("operating_margin"), passed: (get("operating_margin") ?? 0) > 10 },
    { name: "Positive free cash flow", threshold: "> 0", actual: get("free_cash_flow"), passed: (get("free_cash_flow") ?? 0) > 0 },
    { name: "Debt to equity below 1", threshold: "< 1", actual: get("debt_to_equity"), passed: get("debt_to_equity") !== null && get("debt_to_equity") < 1 },
    { name: "Net margin improving year over year", threshold: "> 0 pp", actual: get("net_margin_change_pp"), passed: (get("net_margin_change_pp") ?? 0) > 0 },
  ];
  const score = criteria.filter((c) => c.passed).length;
  return { score, total: criteria.length, label: score >= 5 ? "healthy" : score >= 3 ? "mixed" : "weak", criteria };
}

