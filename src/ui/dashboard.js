// Equity Lens dashboard — vanilla ES modules, inline-SVG charts, no dependencies.
import { formatPct, formatMoney, formatCompact, formatDate, formatNumber, formatShares, escapeHtml } from "../lib/format.js";
import { priceChart, priceChartPoints, nearestPricePoint, PRICE_CHART_PLOT } from "../lib/price-chart.js";
import { dailyReturns, yearlyReturns, monthlyMatrix, topMoves, priceReturn } from "../lib/returns.js";
import { monthAverages, quarterAverages, quarterlyRanking, seasonalityNote, monthName } from "../lib/seasonality.js";
import { momentumSummary } from "../lib/technicals.js";
import { computeMetrics, healthScore } from "../lib/metrics.js";
import { growthVsValuation } from "../lib/valuation.js";
import { runDCF, scenarioInputs, marginOfSafety, sensitivityMatrix } from "../lib/dcf.js";
import { comparePeers } from "../lib/peers.js";
import { addHolding, updateHolding, removeHolding, portfolioTotals } from "../lib/portfolio.js";
import { importPortfolioCsv, PORTFOLIO_CSV_TEMPLATE } from "../lib/portfolio-csv.js";
import { addWatchlistItem, removeWatchlistItem, mergeWatchlistCsv, watchlistQuote, sparklineSvg, normalizeWatchlist, WATCHLIST_CSV_TEMPLATE } from "../lib/watchlist.js";
import { fetchPrices } from "../sources/price-source.js";
import { fetchTickerMap, fetchSubmissions, lookupTicker } from "../sources/sec-source.js";
import { assembleFundamentals } from "../sources/fundamentals.js";
import { loadDemoPrices, loadDemoTickerMap, assembleDemoFundamentals, loadDemoSubmissions, getSettings } from "../sources/demo.js";
import { loadPortfolio, savePortfolio } from "../sources/portfolio-store.js";
import { loadWatchlist, saveWatchlist } from "../sources/watchlist-store.js";
import { fetchMovers } from "../sources/movers-source.js";
import { fetchEightKEvents } from "../sources/eight-k.js";
import { fetchNews, fetchMarketNews } from "../sources/news.js";
import { extractEightKEvents } from "../lib/eight-k.js";
import { mapBatched } from "../lib/batch.js";
import { buildFactSheet, factSheetPaths } from "../lib/fact-sheet.js";
import { generateReport } from "../llm/generate-report.js";
import { makeStreamingTransport } from "../llm/client.js";
import { parsePartialReport } from "../llm/partial-report.js";
import { PROSE_SECTIONS } from "../llm/report-schema.js";
import { getReportEntry, setReport } from "../sources/report-cache.js";
import { runLive } from "../agent/run-live.js";
import { createTrace } from "../agent/trace.js";
import { suggestFollowUps } from "../agent/follow-ups.js";
import { addExchange } from "../agent/memory.js";
import { saveAgentTrace, loadAgentTraces, deleteAgentTrace, clearAgentTraces } from "../sources/agent-trace-store.js";

// Price quotes load in batches of this many concurrent calls, matched to
// the shared price gate in price-source.js (max 3 network loads at once,
// paced 200ms apart) so watchlist, portfolio and movers share one budget
// instead of racing each other (see src/lib/batch.js).
const QUOTE_BATCH_SIZE = 3;

const $ = (id) => document.getElementById(id);
const state = { ticker: null, candles: [], priceSource: null, fundamentals: null, computed: null, health: null, momentum: null, company: {}, demo: false, peersLoadedFor: null, peersTable: null, newsLoadedFor: null, holdings: [], watchlist: [] };
let watchlistRenderToken = 0;
let moversRenderToken = 0;
let newsRenderToken = 0;
let marketNewsRenderToken = 0;
let watchlistCollapsed = false;
let peersCache = null;

function showBanner(message, kind = "") {
  const banner = $("banner");
  if (!message) { banner.classList.add("hidden"); banner.textContent = ""; return; }
  banner.textContent = message;
  banner.className = `banner ${kind}`;
}
function toast(message) {
  const el = document.createElement("div");
  el.className = "toast"; el.textContent = message;
  document.body.append(el);
  setTimeout(() => el.remove(), 2800);
}
function kpiCard(label, valueHtml, sub, unavailable = false) {
  return `<div class="card kpi ${unavailable ? "unavailable" : ""}"><div class="label">${escapeHtml(label)}</div><div class="value">${valueHtml}</div><div class="sub">${sub}</div></div>`;
}
function metricValue(entry, fmt) {
  return entry?.available && Number.isFinite(entry.value) ? { html: fmt(entry.value), available: true } : { html: "Unavailable", available: false };
}
function metricTitle(metric) {
  if (!metric || metric.available) return "";
  const tried = Array.isArray(metric.tried) && metric.tried.length ? ` Tags tried: ${metric.tried.join(", ")}` : "";
  return `title="${escapeHtml(`Unavailable — ${metric.reason ?? "missing data"}.${tried}`)}"`;
}
function chip(text, cls = "") { return `<span class="chip ${cls}">${escapeHtml(text)}</span>`; }

function lineChart(pointsA, pointsB, { colorA = "#0d9488", colorB = "#f59e0b", labelA = "Revenue", labelB = "Net income" } = {}) {
  const all = [...pointsA, ...pointsB].filter((p) => Number.isFinite(p.value));
  if (all.length < 2) return `<p class="muted">Not enough history to chart.</p>`;
  const W = 760, H = 300, padL = 64, padR = 16, padT = 24, padB = 36;
  const max = Math.max(...all.map((p) => p.value)) * 1.08;
  const min = Math.min(0, ...all.map((p) => p.value)) * 1.08;
  const xs = [...new Set(all.map((p) => p.fy))].sort((a, b) => a - b);
  const x = (fy) => padL + (xs.length === 1 ? (W - padL - padR) / 2 : ((fy - xs[0]) / (xs[xs.length - 1] - xs[0])) * (W - padL - padR));
  const y = (v) => padT + (1 - (v - min) / (max - min || 1)) * (H - padT - padB);
  const path = (points) => points.filter((p) => Number.isFinite(p.value)).map((p, i) => `${i === 0 ? "M" : "L"}${x(p.fy).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const dots = (points, color) => points.filter((p) => Number.isFinite(p.value)).map((p) => `<circle cx="${x(p.fy)}" cy="${y(p.value)}" r="4.5" fill="#fff" stroke="${color}" stroke-width="2.5"><title>FY${p.fy}: ${formatCompact(p.value)}</title></circle>`).join("");
  const grid = [0.25, 0.5, 0.75, 1].map((f) => { const val = min + f * (max - min); return `<line x1="${padL}" x2="${W - padR}" y1="${y(val)}" y2="${y(val)}" stroke="#e2e8f0"/><text x="${padL - 8}" y="${y(val) + 4}" text-anchor="end" class="axis-label">${formatCompact(val)}</text>`; }).join("");
  const labels = xs.map((fy) => `<text x="${x(fy)}" y="${H - 12}" text-anchor="middle" class="bar-label">FY${fy}</text>`).join("");
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${labelA} and ${labelB} by fiscal year">${grid}
    <path d="${path(pointsA)}" fill="none" stroke="${colorA}" stroke-width="3" stroke-linecap="round"/><path d="${path(pointsB)}" fill="none" stroke="${colorB}" stroke-width="3" stroke-linecap="round"/>
    ${dots(pointsA, colorA)}${dots(pointsB, colorB)}${labels}
    <rect x="${padL}" y="2" width="12" height="12" fill="${colorA}"/><text x="${padL + 18}" y="12" class="axis-label">${labelA}</text>
    <rect x="${padL + 140}" y="2" width="12" height="12" fill="${colorB}"/><text x="${padL + 158}" y="12" class="axis-label">${labelB}</text></svg>`;
}

function yearlyBars(yearly) {
  if (!yearly.length) return `<p class="muted">No yearly returns available.</p>`;
  const W = 760, H = 280, padL = 56, padR = 12, padT = 26, padB = 34;
  const maxAbs = Math.max(10, ...yearly.map((r) => Math.abs(r.pct))) * 1.1;
  const zeroY = padT + (H - padT - padB) / 2;
  const bw = Math.min(64, (W - padL - padR) / yearly.length - 14);
  const bars = yearly.map((r, i) => {
    const cx = padL + (i + 0.5) * ((W - padL - padR) / yearly.length);
    const h = (Math.abs(r.pct) / (2 * maxAbs)) * (H - padT - padB);
    const y = r.pct >= 0 ? zeroY - h : zeroY;
    return `<rect x="${cx - bw / 2}" y="${y}" width="${bw}" height="${h}" rx="4" fill="${r.pct >= 0 ? "#16a34a" : "#dc2626"}"><title>${r.year}: ${formatPct(r.pct)}</title></rect>
      <text x="${cx}" y="${Math.max(14, y - 6)}" text-anchor="middle" class="bar-label" font-weight="700" fill="${r.pct >= 0 ? "#15803d" : "#b91c1c"}">${formatPct(r.pct)}</text>
      <text x="${cx}" y="${H - 12}" text-anchor="middle" class="bar-label">${r.year}</text>`;
  }).join("");
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Yearly returns">${bars}<line x1="${padL}" x2="${W - padR}" y1="${zeroY}" y2="${zeroY}" stroke="#94a3b8" stroke-dasharray="4 4"/></svg>`;
}

// priceChart lives in ../lib/price-chart.js (pure, unit-tested) — it draws
// labelled X (date) and Y (dollar) axes with gridlines. The hover readout
// below snaps the pointer to the nearest plotted daily bar and shows its
// date and close (daily bars carry a date, not an intraday time).
function priceHoverSubHtml(point) {
  const parts = [];
  if (Number.isFinite(point.open) && Number.isFinite(point.high) && Number.isFinite(point.low)) {
    parts.push(`O ${formatMoney(point.open)} · H ${formatMoney(point.high)} · L ${formatMoney(point.low)}`);
  }
  if (Number.isFinite(point.volume)) parts.push(`Vol ${formatNumber(point.volume)}`);
  return parts.length ? `<span class="chart-tooltip-sub">${parts.join(" · ")}</span>` : "";
}

function bindPriceChartHover(root) {
  if (!root) return;
  root.querySelectorAll("svg.price-chart").forEach((svg) => {
    const points = priceChartPoints(state.candles);
    const wrap = svg.closest(".chart-wrap");
    const hit = svg.querySelector(".hit-area");
    if (points.length < 2 || !wrap || !hit) return;
    const tooltip = document.createElement("div");
    tooltip.className = "chart-tooltip";
    tooltip.hidden = true;
    wrap.appendChild(tooltip);
    const line = svg.querySelector(".hover-line");
    const dot = svg.querySelector(".hover-dot");
    const show = (event) => {
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const svgX = ((event.clientX - rect.left) / rect.width) * PRICE_CHART_PLOT.width;
      const point = nearestPricePoint(points, svgX);
      if (!point) return;
      if (line) { line.setAttribute("x1", point.x); line.setAttribute("x2", point.x); line.setAttribute("opacity", "1"); }
      if (dot) { dot.setAttribute("cx", point.x); dot.setAttribute("cy", point.y); dot.setAttribute("opacity", "1"); }
      tooltip.innerHTML = `<strong>${formatDate(point.date)}</strong><span>Close <b>${formatMoney(point.close)}</b></span>${priceHoverSubHtml(point)}`;
      const px = (point.x / PRICE_CHART_PLOT.width) * rect.width;
      const py = (point.y / PRICE_CHART_PLOT.height) * rect.height;
      const flipX = px > rect.width * 0.62;
      const flipY = py < 64;
      tooltip.style.left = `${flipX ? px - 12 : px + 12}px`;
      tooltip.style.top = `${flipY ? py + 12 : py - 12}px`;
      tooltip.style.transform = flipX ? "translateX(-100%)" : "";
      tooltip.hidden = false;
    };
    const hide = () => {
      tooltip.hidden = true;
      if (line) line.setAttribute("opacity", "0");
      if (dot) dot.setAttribute("opacity", "0");
    };
    hit.addEventListener("pointermove", show);
    hit.addEventListener("pointerleave", hide);
  });
}


// ---------- Data loading ----------
async function resolveCompany(ticker) {
  if (state.demo) {
    const res = await loadDemoTickerMap();
    if (!res.ok) throw new Error("Demo ticker data could not be loaded.");
    const found = res.map?.[ticker];
    if (!found) throw new Error(`Demo mode ships sample data for AAPL and SPY only. “${ticker}” is not included — switch Demo mode off in Settings for live data.`);
    return { ticker, ...found, demo: true };
  }
  const res = await fetchTickerMap();
  if (!res.ok) throw new Error(`Could not load the SEC ticker list (${res.reason ?? "network error"}). Check your connection and try again.`);
  // Absent from the SEC list ≠ bad symbol: ETFs such as SPYM have no
  // per-ticker CIK/XBRL. lookupTicker returns a price-only company for
  // them, and loadTicker still tries prices before failing.
  const company = lookupTicker(res.map, ticker);
  if (!company) throw new Error(`Enter a ticker first — for example AAPL.`);
  return company;
}

async function fetchCompanyMeta(company) {
  // Submissions enrich the header (SIC / filings). Best-effort: never blocks the analysis.
  try {
    if (!company.cik) return;
    const res = state.demo ? await loadDemoSubmissions(company.ticker) : await fetchSubmissions(company.cik);
    if (res.ok && res.data) {
      if (res.data.name) company.name = res.data.name;
      company.sic = res.data.sic; company.sicDescription = res.data.sicDescription;
      company.fiscalYearEnd = res.data.fiscalYearEnd;
    }
  } catch { /* header falls back to ticker-map data */ }
}

function priceCagr() {
  const sorted = [...state.candles].sort((a, b) => (a.date < b.date ? -1 : 1));
  if (sorted.length < 2) return null;
  const first = sorted[0], last = sorted[sorted.length - 1];
  const years = (Date.parse(last.date) - Date.parse(first.date)) / (365.25 * 86400000);
  if (!Number.isFinite(years) || years <= 0 || first.close <= 0) return null;
  const v = (Math.pow(last.close / first.close, 1 / years) - 1) * 100;
  return Number.isFinite(v) ? v : null;
}

function growthValuation() {
  if (!state.computed) return null;
  return growthVsValuation({
    priceCagr: priceCagr(),
    epsCagr: state.computed.metrics.eps_cagr_3y?.available ? state.computed.metrics.eps_cagr_3y.value : null,
    revenueCagr: state.computed.metrics.revenue_cagr_3y?.available ? state.computed.metrics.revenue_cagr_3y.value : null,
  });
}

function priceErrorMessage(ticker, priceRes, { priceOnly = false } = {}) {
  // priceRes.detail already carries both failures when the Yahoo fallback ran
  // (e.g. "HTTP 403 — Stooq is blocking… Yahoo fallback: http_error (…)").
  const reason = priceRes?.reason ?? "no data";
  const head = `No price history was returned for ${ticker} (${reason}${priceRes?.detail ? `: ${priceRes.detail}` : ""})`;
  if (priceOnly) {
    // Price-only symbols (e.g. ETFs) never had SEC fundamentals to lose, so
    // this is the one place a missing SEC entry can still mean "bad symbol":
    // both price sources failed to confirm the symbol trades.
    return `${head}. “${ticker}” is also not in the SEC company-tickers list, so it could not be confirmed as a traded ETF/stock — check the symbol and try again.`;
  }
  return `${head}. SEC fundamentals were also unavailable. Demo mode works offline; try again later.`;
}

// The tab bar and its panels only exist once a ticker is being analysed;
// with no ticker they would be a row of empty placeholders, so hide them.
function setAnalysisVisible(visible) {
  $("tabsNav")?.classList.toggle("hidden", !visible);
  $("mainPanels")?.classList.toggle("hidden", !visible);
}
async function loadTicker(rawTicker) {
  const ticker = String(rawTicker ?? "").trim().toUpperCase();
  if (!ticker) { showBanner("Enter a ticker first — for example AAPL.", ""); return; }
  state.ticker = ticker; state.peersLoadedFor = null; state.peersTable = null; state.newsLoadedFor = null;
  // Switching stocks is the only thing that resets the Report tab: stop
  // any generation for the old ticker and forget its rendered view.
  reportAbort?.abort();
  reportRequestToken += 1;
  reportView = null;
  setAnalysisVisible(true);
  agentAbort?.abort();
  agentRequestToken += 1;
  agentHistory = [];
  delete $("agentOutput")?.dataset.agentTouched;
  showBanner("");
  $("loadBtn").disabled = true; $("loadBtn").textContent = "Loading…";
  const panels = ["fundamentals", "returns", "valuation", "peers", "report", "news"];
  for (const p of panels) $(`panel-${p}`).innerHTML = `<div class="skeleton"><span class="spinner"></span>Fetching ${p} data for ${escapeHtml(ticker)}…</div>`;
  try {
    const company = await resolveCompany(ticker);
    state.company = company;
    await fetchCompanyMeta(company);
    const [priceRes, fundRes] = await Promise.all([
      state.demo ? loadDemoPrices(ticker) : fetchPrices(ticker),
      company.cik ? (state.demo ? assembleDemoFundamentals(ticker) : assembleFundamentals(company.cik)) : Promise.resolve(null),
    ]);
    // Prices and fundamentals are independent: a Stooq outage must not hide
    // SEC data, and vice versa. Only fail the whole load when both are gone.
    const pricesOk = priceRes?.ok && Array.isArray(priceRes.candles) && priceRes.candles.length > 0;
    state.candles = pricesOk ? priceRes.candles : [];
    state.priceSource = pricesOk ? (priceRes.source ?? (state.demo ? "demo" : "stooq")) : null;
    state.fundamentals = fundRes?.ok ? fundRes : null;
    if (!pricesOk && !state.fundamentals) {
      throw new Error(priceErrorMessage(ticker, priceRes, { priceOnly: Boolean(company.priceOnly) }));
    }
    state.computed = state.fundamentals ? computeMetrics(state.fundamentals) : null;
    // healthScore scores computed metrics (revenue_growth_yoy, net_margin, …),
    // not raw SEC series — passing state.fundamentals here looked every
    // criterion up as undefined and always reported 0/6.
    state.health = state.computed ? healthScore(state.computed) : null;
    state.momentum = pricesOk ? momentumSummary(state.candles) : null;
    renderCompanyHeader();
    renderFundamentals();
    renderReturns();
    prefillValuation();
    if (state.tab === "agent") renderAgent();
    $("emptyState").classList.add("hidden");
    $("companyHeader").classList.remove("hidden");
    if (!pricesOk) {
      showBanner(`Fundamentals loaded for ${ticker}, but price history is unavailable (${priceRes?.reason ?? "no data"}${priceRes?.detail ? `: ${priceRes.detail}` : ""}). Returns, momentum and the DCF margin of safety need prices.`, "error");
    } else if (!company.cik) {
      showBanner(`Price-only load for ${ticker} (${state.priceSource === "yahoo" ? "Yahoo Finance fallback" : "Stooq"}) — no per-ticker CIK in the SEC company-tickers list (typical for ETFs), so SEC fundamentals and the DCF are unavailable. Returns and technicals work from prices.`, "");
    } else if (state.demo) {
      showBanner(`Demo data loaded for ${ticker} (sample fixtures).`, "success");
    } else if (state.priceSource === "yahoo") {
      showBanner(`Live data loaded for ${ticker} — prices via Yahoo Finance fallback (Stooq was unavailable).`, "success");
    } else {
      showBanner(`Live data loaded for ${ticker}.`, "success");
    }
  } catch (error) {
    console.error(error);
    showBanner(error.message || `Could not load ${ticker}.`, "error");
    $("emptyState").classList.remove("hidden");
    $("companyHeader").classList.add("hidden");
    setAnalysisVisible(false);
  } finally {
    $("loadBtn").disabled = false; $("loadBtn").textContent = "Load analysis";
  }
}

function lastCloseChange() {
  const sorted = [...state.candles].sort((a, b) => (a.date < b.date ? -1 : 1));
  if (sorted.length < 2) return null;
  const prev = sorted[sorted.length - 2].close;
  const last = sorted[sorted.length - 1].close;
  return { last, prev, changePct: prev ? (last - prev) / prev : null, date: sorted[sorted.length - 1].date };
}

function renderCompanyHeader() {
  const change = lastCloseChange();
  const c = state.company;
  $("coTicker").textContent = c.ticker?.toUpperCase() ?? state.ticker;
  $("coName").textContent = c.name ?? state.ticker;
  $("coMeta").textContent = [c.sicDescription, c.sic ? `SIC ${c.sic}` : null, state.demo ? "Sample demo fixture" : !c.cik ? `Prices only · ${state.priceSource === "yahoo" ? "Yahoo Finance prices (fallback)" : "Stooq"}` : state.priceSource === "yahoo" ? "SEC EDGAR · Yahoo Finance prices (fallback)" : "SEC EDGAR · Stooq"].filter(Boolean).join(" · ");
  $("coPrice").textContent = change ? formatMoney(change.last) : "—";
  const meta = change && change.changePct !== null
    ? `${change.changePct >= 0 ? "+" : ""}${formatPct(change.changePct)} vs prior close · ${formatDate(change.date)}`
    : "Latest available close";
  $("coPriceMeta").textContent = meta;
  $("coPriceMeta").className = change && change.changePct !== null ? (change.changePct >= 0 ? "up" : "down") : "muted";
  const chips = [];
  if (state.health) chips.push(chip(`Health ${state.health.score}/${state.health.total} · ${state.health.label}`, state.health.score >= 5 ? "good" : state.health.score >= 3 ? "warn" : "bad"));
  const label = state.momentum?.label;
  if (label) chips.push(chip(`Momentum: ${label}`, label === "strong" || label === "constructive" ? "good" : label === "weak" || label === "oversold" ? "bad" : "warn"));
  const rsi = state.momentum?.rsi;
  if (rsi?.available) chips.push(chip(`RSI(14) ${formatNumber(rsi.value, 0)}${rsi.value >= 70 ? " · overbought" : rsi.value <= 30 ? " · oversold" : ""}`, rsi.value >= 70 || rsi.value <= 30 ? "warn" : ""));
  const range = state.momentum?.range;
  if (range?.available) chips.push(chip(`52-week position ${formatPct(range.positionPct)}`, range.positionPct >= 70 ? "good" : range.positionPct <= 30 ? "bad" : ""));
  const gv = growthValuation();
  if (gv?.available) {
    const display = { undervalued: "Undervalued", overvalued: "Overvalued", catching_up: "Catching up", fairly_valued: "Fairly valued" }[gv.label] ?? gv.label;
    chips.push(chip(display, gv.label === "undervalued" ? "good" : gv.label === "overvalued" ? "bad" : "warn"));
  }
  $("coChips").innerHTML = chips.join("");
}


// ---------- Fundamentals tab ----------
// Price-only (e.g. ETFs with no CIK) and SEC-backed tickers share this: the
// technicals come from daily prices, which every loaded ticker has.
function technicalSnapshotHtml() {
  const rsi = state.momentum?.rsi, ma50 = state.momentum?.ma50, ma200 = state.momentum?.ma200, range = state.momentum?.range;
  const vsMa = (ma) => (ma?.available && Number.isFinite(ma.lastClose) ? formatPct(((ma.lastClose - ma.value) / ma.value) * 100) : "Unavailable");
  return `<div class="card panel-card" style="margin-top:1rem"><h3>Technical snapshot <span>from daily prices</span></h3>
      <div class="grid kpi">
        ${kpiCard("RSI (14)", rsi?.available ? formatNumber(rsi.value, 1) : "Unavailable", rsi?.available ? (rsi.value >= 70 ? "Overbought zone (≥ 70)" : rsi.value <= 30 ? "Oversold zone (≤ 30)" : "Neutral zone") : "Needs 15+ closes", !rsi?.available)}
        ${kpiCard("Price vs MA50", vsMa(ma50), ma50?.available ? `MA50 ${formatMoney(ma50.value)} · ${ma50.above ? "above" : "below"}` : "Needs 50 closes", !ma50?.available)}
        ${kpiCard("Price vs MA200", vsMa(ma200), ma200?.available ? `MA200 ${formatMoney(ma200.value)} · ${ma200.above ? "above" : "below"}` : "Needs 200 closes", !ma200?.available)}
        ${kpiCard("52-week range", range?.available ? `${formatMoney(range.high, 0)} / ${formatMoney(range.low, 0)}` : "Unavailable", range?.available ? `Position ${formatPct(range.positionPct)} of range` : "Needs 52 weeks of data", !range?.available)}
      </div>
      ${state.momentum?.label ? `<p style="margin-top:1rem"><span class="chip ${state.momentum.label === "strong" || state.momentum.label === "constructive" ? "good" : state.momentum.label === "weak" || state.momentum.label === "oversold" ? "bad" : "warn"}">Momentum: ${escapeHtml(state.momentum.label)}</span> <span class="muted">${escapeHtml((state.momentum.reasons ?? []).join(" · "))}</span></p>` : ""}
    </div>`;
}

function renderFundamentals() {
  const panel = $("panel-fundamentals");
  const f = state.fundamentals, m = state.computed;
  if (!f || !m) {
    // Price-only: no CIK, so no SEC XBRL / DCF — but returns and technicals
    // from prices are the analysis. Say so instead of dropping the tab.
    panel.innerHTML = `<div class="card panel-card"><h3>Fundamentals</h3><p class="muted">No SEC fundamentals are available for ${escapeHtml(state.ticker)} — it has no per-ticker CIK in the SEC company-tickers list (for example, an index ETF such as SPYM). The DCF needs company filings, so it is unavailable; price-based analysis below still works.</p></div>
      ${technicalSnapshotHtml()}
      <div class="grid" style="margin-top:1rem"><div class="card panel-card"><h3>Price history <span>${state.candles.length} daily bars</span></h3><div class="chart-wrap">${priceChart(state.candles)}</div></div></div>`;
    bindPriceChartHover(panel);
    return;
  }
  const M = m.metrics;
  const cards = [
    { label: `Revenue FY${m.latestFy ?? "—"}`, v: metricValue(M.revenue_latest, formatCompact), sub: `FY${m.latestFy ?? "—"} · tag ${f.metrics.revenue?.tag ?? "—"}` },
    { label: "Revenue growth (YoY)", v: metricValue(M.revenue_growth_yoy, formatPct), sub: M.revenue_growth_yoy?.available ? `vs FY${(m.latestFy ?? 0) - 1}` : "Needs two fiscal years" },
    { label: "Net income", v: metricValue(M.net_income_latest, formatCompact), sub: `FY${m.latestFy ?? "—"}` },
    { label: "Net margin", v: metricValue(M.net_margin, formatPct), sub: "Net income ÷ revenue" },
    { label: "Operating margin", v: metricValue(M.operating_margin, formatPct), sub: "Operating income ÷ revenue" },
    { label: "EPS (diluted)", v: metricValue(M.eps_diluted, (x) => formatMoney(x)), sub: `FY${m.latestFy ?? "—"}` },
    { label: "Free cash flow", v: metricValue(M.free_cash_flow, formatCompact), sub: "Operating cash flow − capex" },
    { label: "Net debt", v: metricValue(M.net_debt, formatCompact), sub: "Debt − cash" },
    { label: "Debt / equity", v: metricValue(M.debt_to_equity, (x) => `${formatNumber(x, 2)}×`), sub: "Total debt ÷ equity" },
  ];
  const kpis = cards.map((c) => kpiCard(c.label, c.v.html, c.sub, !c.v.available)).join("");
  const revPoints = m.series.revenue_series ?? [];
  const niPoints = m.series.net_income_series ?? [];
  const fmtActual = (c) => Number.isFinite(c.actual) ? (c.name.includes("Debt") ? `${formatNumber(c.actual, 2)}×` : `${formatPct(c.actual)}`) : "—";
  const criteria = state.health ? state.health.criteria.map((c) => `<li><span>${escapeHtml(c.name)} <span class="muted">(${escapeHtml(c.threshold)} · actual ${fmtActual(c)})</span></span><span class="${c.passed ? "pass" : "fail"}">${c.passed ? "✓ Pass" : "✗ Fail"}</span></li>`).join("") : "";
  const gv = growthValuation();
  panel.innerHTML = `
    <div class="grid kpi">${kpis}</div>
    <div class="grid two-wide" style="margin-top:1rem">
      <div class="card panel-card"><h3>Revenue &amp; net income <span>SEC XBRL, fiscal years</span></h3><div class="chart-wrap">${lineChart(revPoints, niPoints)}</div>
        <p class="muted">Values in USD (compact). Each series uses the first XBRL tag with annual data; hover a point for the exact figure.</p></div>
      <div class="card panel-card"><h3>Health score <span>6 stated criteria</span></h3>
        <div class="score-ring"><span class="score-num">${state.health?.score ?? "—"}</span><span class="muted">of ${state.health?.total ?? 6} · ${escapeHtml(state.health?.label ?? "")}<br>latest fiscal year</span></div>
        <ul class="criteria">${criteria}</ul>
        ${gv?.available ? `<p style="margin-top:1rem"><span class="chip ${gv.label === "undervalued" ? "good" : gv.label === "overvalued" ? "bad" : "warn"}">${escapeHtml(gv.label.replaceAll("_", " "))}</span> <span class="muted">${escapeHtml(gv.rule)}</span></p>` : `<p class="muted" style="margin-top:1rem">Growth-vs-valuation unavailable: ${escapeHtml(gv?.reason ?? "insufficient history")}.</p>`}</div>
    </div>
    ${technicalSnapshotHtml()}`;
}


// ---------- Returns tab ----------
function heatColor(pct) {
  const intensity = Math.min(1, Math.abs(pct) / 25);
  return pct >= 0 ? `background:rgba(22,163,74,${0.12 + intensity * 0.55})` : `background:rgba(220,38,38,${0.12 + intensity * 0.55})`;
}
function retKpi(label, pct, okSub, badSub) {
  return Number.isFinite(pct) ? kpiCard(label, formatPct(pct), okSub) : kpiCard(label, "Unavailable", badSub, true);
}
function renderReturns() {
  const panel = $("panel-returns");
  if (!state.candles?.length) {
    panel.innerHTML = `<div class="card panel-card"><h3>Returns</h3><p class="muted">No price history for ${escapeHtml(state.ticker)} — prices could not be loaded from Stooq or the Yahoo Finance fallback. Fundamentals, valuation and peers still work; this tab fills in automatically once prices load.</p></div>`;
    return;
  }
  const yearly = yearlyReturns(state.candles);
  const matrix = monthlyMatrix(state.candles);
  const dailies = dailyReturns(state.candles);
  const moves = topMoves(dailies, 5);
  const kpis = [
    retKpi("1-year return", priceReturn(state.candles, 252), "Trailing 252 trading days", "Needs 253 bars"),
    retKpi("3-year return", priceReturn(state.candles, 756), "Trailing 756 trading days", "Needs 757 bars"),
    retKpi("5-year return", priceReturn(state.candles, 1260), "Trailing 1,260 trading days", "Needs 1,261 bars"),
    retKpi("Since first bar", priceReturn(state.candles, Math.max(1, state.candles.length - 1)), `${state.candles.length} daily bars`, "Needs 2 bars"),
  ];
  const head = `<tr><th>Year</th>${matrix.months.map((m) => `<th>${monthName(m)}</th>`).join("")}<th>Year total</th></tr>`;
  const rows = matrix.years.map((yr) => {
    const cells = matrix.months.map((m) => {
      const cell = matrix.cells[`${yr}-${m}`];
      return cell === undefined || cell === null ? `<td class="no-data">—</td>` : `<td class="${cell >= 0 ? "pos" : "neg"}" style="${heatColor(cell)}">${formatPct(cell)}</td>`;
    }).join("");
    const total = yearly.find((y) => y.year === yr);
    return `<tr><td><b>${yr}</b></td>${cells}<td><b>${total ? formatPct(total.pct) : "—"}</b></td></tr>`;
  }).join("");
  const avgs = monthAverages(matrix);
  const monthAvgs = avgs.map((m) => `<li>${monthName(m.month)} — <b>${formatPct(m.meanPct)}</b> (n=${m.years})</li>`).join("");
  const ranking = quarterlyRanking(dailies);
  const qHtml = ranking.map((q) => `<li>Q${q.quarter} — <b>${formatPct(q.meanPct)}</b> (n=${q.observations})</li>`).join("");
  const movesHtml = moves.length ? moves.map((mv) => `<tr><td>${formatDate(mv.date)}</td><td class="${mv.pct >= 0 ? "up" : "down"}">${formatPct(mv.pct)}</td></tr>`).join("") : `<tr><td colspan="2">No moves available.</td></tr>`;
  panel.innerHTML = `
    <div class="grid kpi">${kpis.join("")}</div>
    <div class="card panel-card" style="margin-top:1rem"><h3>Price history <span>${formatDate([...state.candles].sort((a, b) => a.date < b.date ? -1 : 1)[0]?.date ?? "—")} → latest</span></h3><div class="chart-wrap">${priceChart(state.candles)}</div></div>
    <div class="card panel-card" style="margin-top:1rem"><h3>Yearly returns <span>calendar years</span></h3><div class="chart-wrap">${yearlyBars(yearly)}</div></div>
    <div class="card panel-card" style="margin-top:1rem"><h3>Monthly returns <span>first trading day → last trading day of each month</span></h3>
      <div class="heatmap"><table><thead>${head}</thead><tbody>${rows || `<tr><td colspan="14">No monthly data yet.</td></tr>`}</tbody></table></div>
      <div class="legend"><span><i style="background:rgba(22,163,74,.65)"></i>Strong month</span><span><i style="background:rgba(220,38,38,.65)"></i>Weak month</span><span><i style="background:#f1f5f9"></i>Missing month</span></div>
      <p class="muted">Cells are coloured by magnitude (capped at ±25%). Colour is decorative — the value always matters more.</p></div>
    <div class="grid two" style="margin-top:1rem">
      <div class="card panel-card"><h3>Month-of-year averages</h3><ul>${monthAvgs || `<li class="muted">No data.</li>`}</ul>
        <p class="warning" style="margin-top:.8rem">${escapeHtml(seasonalityNote(avgs))}</p></div>
      <div class="card panel-card"><h3>Quarter averages &amp; ranking</h3><ol>${qHtml || `<li class="muted">No data.</li>`}</ol>
        <p class="muted">Ranked from highest average quarterly return to lowest. Averages pool every daily return in the sample.</p>
        <h3 style="margin-top:1.2rem">Biggest daily moves</h3>
        <table><thead><tr><th>Date</th><th>Change</th></tr></thead><tbody>${movesHtml}</tbody></table></div>
    </div>`;
  bindPriceChartHover(panel);
}


// ---------- Valuation tab ----------
function field(id, label, value, hint, step = "0.1") {
  return `<div class="field"><label for="${id}">${label}</label><input type="number" id="${id}" step="${step}" value="${value}"><div class="hint">${hint}</div></div>`;
}
function prefillValuation() {
  const panel = $("panel-valuation");
  if (!state.computed) {
    // Price-only tickers (ETFs with no CIK) have no SEC filings to seed a
    // DCF from at all; other tickers may just be missing fundamentals.
    panel.innerHTML = state.company?.priceOnly
      ? `<div class="card panel-card"><h3>DCF valuation</h3><p class="muted">A DCF discounts a company's free cash flow — an ETF such as ${escapeHtml(state.ticker)} has no company filings, revenue or shares, so there is nothing to seed it from. Returns and technicals (price-based) still work. For a DCF, load a stock such as AAPL.</p></div>`
      : `<div class="card panel-card"><h3>DCF valuation</h3><p class="muted">DCF needs SEC fundamentals (latest free cash flow, shares and net debt). This ticker has no fundamentals — try AAPL in live mode, or enable Demo mode for the sample AAPL data.</p></div>`;
    return;
  }
  const M = state.computed.metrics;
  const fcfB = M.free_cash_flow?.available ? M.free_cash_flow.value / 1e9 : 10;
  const sharesB = M.shares_latest?.available ? M.shares_latest.value / 1e9 : 10;
  const debtB = M.net_debt?.available ? M.net_debt.value / 1e9 : 0;
  const growth = M.revenue_growth_yoy?.available ? M.revenue_growth_yoy.value : 8;
  panel.innerHTML = `
    <div class="card panel-card">
      <h3>Two-stage DCF <span>Years 1–5 grow, years 6–10 fade, Gordon terminal value</span></h3>
      <p class="muted">Seeded from the latest fiscal year (FY${state.computed.latestFy ?? "—"}). Money inputs are in <b>$ billions</b> and shares in <b>billions</b> — edit anything. Rates are in <b>%</b>. Every change recalculates instantly.</p>
      <div class="form-grid" style="margin-top:1rem">
        ${field("dcfFcf", "Base free cash flow ($B)", fcfB.toFixed(2), "Latest FY free cash flow")}
        ${field("dcfShares", "Shares outstanding (B)", sharesB.toFixed(2), "Diluted weighted-average shares", "0.01")}
        ${field("dcfDebt", "Net debt ($B)", debtB.toFixed(2), "Debt minus cash (negative = net cash)")}
        ${field("dcfG1", "Growth, years 1–5 (%)", growth.toFixed(1), "Seeded from YoY revenue growth")}
        ${field("dcfG2", "Growth, years 6–10 (%)", Math.max(0, growth - 4).toFixed(1), "Fade target; linear fade 6→10")}
        ${field("dcfTerm", "Terminal growth (%)", 3, "Must stay below discount rate")}
        ${field("dcfDisc", "Discount rate (%)", 10, "Required return on equity")}
      </div>
      <p class="muted" style="margin-top:1rem">Bear / bull scenarios shift growth by ∓3 points and the discount rate by ±2 points. The sensitivity grid varies growth (columns) against the discount rate (rows) around your base case.</p>
    </div>
    <div id="dcfOutput" style="margin-top:1rem"></div>`;
  for (const id of ["dcfFcf", "dcfShares", "dcfDebt", "dcfG1", "dcfG2", "dcfTerm", "dcfDisc"]) {
    $(id).addEventListener("input", runValuation);
  }
  runValuation();
}
function readDcfInputs() {
  const num = (id) => Number($(id).value);
  return {
    fcfBase: num("dcfFcf") * 1e9, shares: num("dcfShares") * 1e9, netDebt: num("dcfDebt") * 1e9,
    growthYears1to5: num("dcfG1") / 100, growthYears6to10: num("dcfG2") / 100,
    terminalGrowth: num("dcfTerm") / 100, discountRate: num("dcfDisc") / 100,
  };
}

function runValuation() {
  const out = $("dcfOutput");
  if (!out) return;
  const base = readDcfInputs();
  const price = lastCloseChange()?.last ?? null;
  const scenarios = ["bear", "base", "bull"].map((name) => {
    const result = runDCF(scenarioInputs(base, name));
    return { name, result, mos: result.ok ? marginOfSafety(result.fairValue, price) : null };
  });
  const baseResult = scenarios[1].result;
  if (!baseResult.ok) {
    out.innerHTML = `<div class="card panel-card"><p class="warning">⚠ DCF refused: <b>${escapeHtml(baseResult.reason.replaceAll("_", " "))}</b>. Fix the inputs — usually the discount rate must exceed terminal growth, or shares must be positive.</p></div>`;
    return;
  }
  const offsets = [-0.04, -0.02, 0, 0.02, 0.04];
  const discRates = offsets.map((d) => base.discountRate + d);
  const growthRates = offsets.map((g) => base.growthYears1to5 + g);
  const grid = sensitivityMatrix(base, discRates, growthRates);
  const cellColor = (v) => {
    if (!Number.isFinite(v)) return "";
    const ratio = price ? v / price : 1;
    return ratio >= 1.2 ? "background:rgba(22,163,74,.22)" : ratio <= 0.8 ? "background:rgba(220,38,38,.18)" : "";
  };
  const sensRows = discRates.map((d, r) => `<tr><th>${formatPct(d * 100)}</th>${grid[r].map((cell, c) => {
    const isBase = Math.abs(d - base.discountRate) < 1e-9 && Math.abs(growthRates[c] - base.growthYears1to5) < 1e-9;
    return cell ? `<td class="${isBase ? "base" : ""}" style="${cellColor(cell.fairValue)}">${formatMoney(cell.fairValue)}</td>` : `<td class="no-data">—</td>`;
  }).join("")}</tr>`).join("");
  const scenRows = scenarios.map((s) => `<tr><td><b>${s.name.toUpperCase()}</b></td><td>${s.result.ok ? formatMoney(s.result.fairValue) : escapeHtml(s.result.reason)}</td><td>${s.result.ok ? formatCompact(s.result.enterpriseValue) : "—"}</td><td>${s.mos?.available ? formatPct(s.mos.pct, 1, { signed: true }) : "—"}</td><td>${s.mos?.available ? escapeHtml(s.mos.label) : "—"}</td></tr>`).join("");
  const schedule = baseResult.schedule.map((y) => `<tr><td>${y.year}</td><td>${formatPct(y.growth * 100)}</td><td>${formatCompact(y.fcf)}</td><td>${formatCompact(y.pv)}</td></tr>`).join("");
  out.innerHTML = `
    <div class="grid kpi">
      ${kpiCard("Fair value / share", formatMoney(baseResult.fairValue), price ? `vs price ${formatMoney(price)}` : "No price available")}
      ${kpiCard("Enterprise value", formatCompact(baseResult.enterpriseValue), `PV explicit ${formatCompact(baseResult.pvExplicit)} + PV terminal ${formatCompact(baseResult.pvTerminal)}`)}
      ${kpiCard("Margin of safety", scenarios[1].mos?.available ? formatPct(scenarios[1].mos.pct, 1, { signed: true }) : "Unavailable", scenarios[1].mos?.available ? scenarios[1].mos.label : "Needs fair value and price")}
      ${kpiCard("Terminal value (Y10)", formatCompact(baseResult.terminalValue), "Gordon growth at year 10")}
    </div>
    ${baseResult.warnings?.length ? `<div class="card panel-card" style="margin-top:1rem"><p class="warning">⚠ ${escapeHtml(baseResult.warnings.join(" · "))}</p></div>` : ""}
    <div class="grid two-wide" style="margin-top:1rem">
      <div class="card panel-card"><h3>Scenarios <span>growth ∓3pp · discount ±2pp</span></h3>
        <table><thead><tr><th>Scenario</th><th>Fair value</th><th>Enterprise value</th><th>Margin of safety</th><th>Signal</th></tr></thead><tbody>${scenRows}</tbody></table>
        <h3 style="margin-top:1.2rem">Sensitivity — fair value / share</h3>
        <table class="sens"><thead><tr><th>Discount ↓ / Growth →</th>${growthRates.map((g) => `<th>${formatPct(g * 100)}</th>`).join("")}</tr></thead><tbody>${sensRows}</tbody></table>
        <p class="muted">Highlighted cell is your base case. Green = fair value ≥ 1.2× price, red = ≤ 0.8× price.</p></div>
      <div class="card panel-card"><h3>Projection schedule</h3>
        <table><thead><tr><th>Year</th><th>Growth</th><th>FCF</th><th>Present value</th></tr></thead><tbody>${schedule}</tbody></table>
        <p class="muted" style="margin-top:.8rem">Years 6–10 fade linearly from ${formatPct(base.growthYears1to5 * 100)} to ${formatPct(base.growthYears6to10 * 100)}. Terminal value uses ${formatPct(base.terminalGrowth * 100)} perpetual growth discounted at ${formatPct(base.discountRate * 100)}.</p></div>
    </div>`;
}


// ---------- Report tab (local LLM over the deterministic fact sheet) ----------
// The report is generated from exactly the same computed state as the other
// tabs, via buildFactSheet. Numbers are never invented: generateReport
// validates the reply against the sheet and retries exactly once.
let reportAbort = null;
let reportRequestToken = 0;
// The report currently on screen: { ticker, fingerprint, phase } where
// phase is loading | empty | streaming | ready | error | unavailable.
// Tab switches never clear it — only loading a different stock does —
// so renderReport() can leave an in-progress or finished report alone.
let reportView = null;

function defaultDcfInputs() {
  if (!state.computed) return null;
  const M = state.computed.metrics;
  const fcfB = M.free_cash_flow?.available ? M.free_cash_flow.value / 1e9 : 10;
  const sharesB = M.shares_latest?.available ? M.shares_latest.value / 1e9 : 10;
  const debtB = M.net_debt?.available ? M.net_debt.value / 1e9 : 0;
  const growth = M.revenue_growth_yoy?.available ? M.revenue_growth_yoy.value : 8;
  return {
    fcfBase: fcfB * 1e9, shares: sharesB * 1e9, netDebt: debtB * 1e9,
    growthYears1to5: growth / 100, growthYears6to10: Math.max(0, growth - 4) / 100,
    terminalGrowth: 0.03, discountRate: 0.10,
  };
}

function reportDcf() {
  const base = defaultDcfInputs();
  if (!base) return null;
  const price = lastCloseChange()?.last ?? null;
  const pick = (name) => {
    const result = runDCF(scenarioInputs(base, name));
    if (!result.ok) return null;
    const mos = marginOfSafety(result.fairValue, price);
    return { fairValue: result.fairValue, marginOfSafetyPct: mos.available ? mos.pct : null };
  };
  const main = pick("base");
  if (!main) return null;
  return { ...main, price, scenarios: { bear: pick("bear"), base: main, bull: pick("bull") } };
}

function reportReturns() {
  if (!state.candles?.length) return null;
  const sorted = [...state.candles].sort((a, b) => (a.date < b.date ? -1 : 1));
  const tail = sorted.slice(-757);
  let threeYearCagrPct = null;
  if (tail.length >= 2 && tail[0].close > 0) {
    const years = (Date.parse(tail[tail.length - 1].date) - Date.parse(tail[0].date)) / (365.25 * 86400000);
    if (Number.isFinite(years) && years > 0) threeYearCagrPct = (Math.pow(tail[tail.length - 1].close / tail[0].close, 1 / years) - 1) * 100;
  }
  const avgs = monthAverages(monthlyMatrix(state.candles));
  const extreme = (best) => {
    const m = best ? avgs.reduce((a, b) => (b.meanPct > a.meanPct ? b : a), avgs[0]) : avgs.reduce((a, b) => (b.meanPct < a.meanPct ? b : a), avgs[0]);
    return m ? { month: monthName(m.month), meanPct: m.meanPct } : null;
  };
  return {
    oneYearPct: priceReturn(state.candles, 252),
    threeYearCagrPct,
    bestMonth: avgs.length ? extreme(true) : null,
    worstMonth: avgs.length ? extreme(false) : null,
  };
}

function buildReportFactSheet() {
  if (!state.computed) return null;
  return buildFactSheet({
    ticker: state.ticker,
    name: state.company?.name ?? state.ticker,
    fiscalYear: state.computed.latestFy ?? null,
    metrics: state.computed.metrics,
    health: state.health,
    dcf: reportDcf(),
    technicals: state.momentum ? {
      rsi: state.momentum.rsi?.available ? state.momentum.rsi.value : null,
      aboveMa50: state.momentum.ma50?.available ? state.momentum.ma50.above : null,
      aboveMa200: state.momentum.ma200?.available ? state.momentum.ma200.above : null,
      rangePositionPct: state.momentum.range?.available ? state.momentum.range.positionPct : null,
    } : null,
    returns: reportReturns(),
  });
}

const VERDICT_LABELS = { strong_buy: "Strong buy", buy: "Buy", hold: "Hold", caution: "Caution", avoid: "Avoid" };

const SECTION_LABELS = {
  executive_summary: "Executive summary",
  investment_thesis: "Investment thesis",
  financial_performance: "Financial performance",
  balance_sheet_cash_flow: "Balance sheet & cash flow",
  valuation: "Valuation",
  ownership_and_returns: "Ownership & returns",
  technical_position: "Technical position",
  risks: "Risks",
};

function formatLatency(ms) {
  if (!Number.isFinite(ms)) return "—";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function tokenCount(usage, ...keys) {
  if (!usage || typeof usage !== "object") return null;
  for (const key of keys) {
    if (Number.isFinite(usage[key])) return usage[key];
  }
  return null;
}

function formatAge(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 60 * 1000) return "just now";
  if (ms < 60 * 60 * 1000) return `${Math.round(ms / (60 * 1000))} min ago`;
  if (ms < 24 * 60 * 60 * 1000) return `${Math.round(ms / (60 * 60 * 1000))} hours ago`;
  return `${Math.round(ms / (24 * 60 * 60 * 1000))} days ago`;
}

function formatRemaining(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "expired";
  if (ms < 60 * 60 * 1000) return `${Math.max(1, Math.round(ms / (60 * 1000)))} min`;
  if (ms < 24 * 60 * 60 * 1000) return `${Math.round(ms / (60 * 60 * 1000))} hours`;
  return `${Math.round(ms / (24 * 60 * 60 * 1000))} days`;
}

function reportHtml(report, factSheet, { cached = false, model = "", baseUrl = "", attempts = null, latencyMs = null, usage = null, generatedAt = null, expiresAt = null } = {}) {
  const paths = factSheetPaths(factSheet);
  const unitFor = (metric) => {
    const key = String(metric ?? "").startsWith("metrics.") ? String(metric).split(".")[1] : null;
    return key ? factSheet.metrics?.[key]?.unit ?? "" : "";
  };
  const fmtValue = (metric, value) => {
    if (!Number.isFinite(value)) return "—";
    const unit = unitFor(metric);
    if (unit === "pct") return formatPct(value);
    if (unit === "usd") return formatMoney(value);
    return formatNumber(value, 2);
  };
  const citations = Array.isArray(report.citations) ? report.citations : [];
  const citationRows = citations.map((c) => {
    const sheetValue = paths.get(c.metric);
    // Same 0.5% tolerance validateReport applies — a shown ✓ is a real pass.
    const ok = sheetValue !== undefined && Math.abs(c.value - sheetValue) <= Math.abs(sheetValue) * 0.005;
    return { c, sheetValue, ok };
  });
  const matched = citationRows.filter((r) => r.ok).length;
  const confidencePct = Number.isFinite(report.confidence) ? report.confidence * 100 : null;
  const promptTokens = tokenCount(usage, "prompt_tokens", "promptTokens", "input_tokens");
  const completionTokens = tokenCount(usage, "completion_tokens", "completionTokens", "output_tokens");
  const totalTokens = tokenCount(usage, "total_tokens", "totalTokens")
    ?? (promptTokens !== null && completionTokens !== null ? promptTokens + completionTokens : null);
  const metrics = [
    ["Verdict", escapeHtml(VERDICT_LABELS[report.verdict] ?? report.verdict)],
    ["Confidence", confidencePct === null ? "—" : formatPct(confidencePct)],
    ["Citations validated", `${matched}/${citations.length || 0} within 0.5%`],
    ["Attempts", attempts === null ? "—" : String(attempts)],
    ["Generation time", formatLatency(latencyMs)],
    ["Prompt tokens", promptTokens === null ? "—" : formatNumber(promptTokens)],
    ["Completion tokens", completionTokens === null ? "—" : formatNumber(completionTokens)],
    ["Total tokens", totalTokens === null ? "—" : formatNumber(totalTokens)],
    ["Model", escapeHtml(model || (cached ? "local model (cached)" : "local model"))],
    ["Endpoint", escapeHtml(baseUrl || "—")],
    ["Source", cached ? "Cached (14-day history)" : "Fresh generation"],
    ["Generated", generatedAt ? escapeHtml(new Date(generatedAt).toLocaleString()) : (cached ? "Earlier — cached copy" : "—")],
    ["Fact-sheet fingerprint", escapeHtml(factSheet.fingerprint)],
  ];
  return `<div class="card panel-card">
      <div class="report-head">
        <h3 style="margin:0">Research report <span>${escapeHtml(state.ticker ?? "")}</span></h3>
        <span class="report-verdict ${escapeHtml(report.verdict)}">${escapeHtml(VERDICT_LABELS[report.verdict] ?? report.verdict)}</span>
      </div>
      ${confidencePct === null ? "" : `<div class="confidence-bar" role="img" aria-label="Confidence ${formatPct(confidencePct)}"><span class="confidence-fill ${escapeHtml(report.verdict)}" style="width:${Math.min(100, Math.max(0, confidencePct))}%"></span></div>
      <p class="report-meta">Confidence ${formatPct(confidencePct)} · every number validated against the deterministic fact sheet${cached && generatedAt && expiresAt ? ` · retained for 14 days — generated ${formatAge(Date.now() - new Date(generatedAt).getTime())} · leaves the history in ${formatRemaining(new Date(expiresAt).getTime() - Date.now())}` : cached ? " · cached for this fact-sheet fingerprint" : ""}</p>`}
      <dl class="report-metrics">${metrics.map(([label, value]) => `<div class="report-metric"><dt>${escapeHtml(label)}</dt><dd>${value}</dd></div>`).join("")}</dl>
      <div class="report-actions"><button class="btn primary" type="button" data-report-action="regenerate">↻ Regenerate</button></div>
    </div>
    ${PROSE_SECTIONS.map((key) => `<div class="card panel-card" style="margin-top:1rem"><h3>${escapeHtml(SECTION_LABELS[key] ?? key)}</h3><p class="report-section">${escapeHtml(report[key])}</p></div>`).join("")}
    <div class="card panel-card" style="margin-top:1rem"><h3>Citations <span>checked against the fact sheet</span></h3>
      <table><thead><tr><th>Metric</th><th>Report value</th><th>Fact sheet</th><th>Match</th></tr></thead><tbody>
      ${citationRows.map(({ c, sheetValue, ok }) => `<tr><td><code>${escapeHtml(c.metric)}</code></td><td>${fmtValue(c.metric, c.value)}</td><td>${sheetValue === undefined ? "—" : fmtValue(c.metric, sheetValue)}</td><td class="${ok ? "pass" : "fail"}">${ok ? "✓ within 0.5%" : "✗"}</td></tr>`).join("") || `<tr><td colspan="4" class="muted">No citations.</td></tr>`}
      </tbody></table></div>
    <p class="muted" style="margin-top:1rem">Generated locally; every number was validated against the deterministic fact sheet before display. For education only — not investment advice.</p>`;
}

// Readable preview of a still-streaming reply, shown above the raw JSON
// log. Sections appear only once their JSON string has fully arrived;
// nothing here is final until generateReport validates the whole reply.
function reportPreviewHtml(preview, statusLine) {
  const hasContent = Object.keys(preview.fields).length > 0 || preview.verdict !== undefined
    || preview.confidence !== undefined || preview.citations.length > 0;
  if (!hasContent) {
    return `<p class="report-meta">${escapeHtml(statusLine)}</p>
      <p class="muted preview-empty">Waiting for complete JSON fields… the readable report fills in section by section as the model streams.</p>`;
  }
  const confidencePct = Number.isFinite(preview.confidence) ? preview.confidence * 100 : null;
  return `<p class="report-meta">${escapeHtml(statusLine)}</p>
    <div class="report-head">
      ${preview.verdict !== undefined ? `<span class="report-verdict ${escapeHtml(preview.verdict)}">${escapeHtml(VERDICT_LABELS[preview.verdict] ?? preview.verdict)}</span>` : `<span class="muted">Verdict not arrived yet…</span>`}
      ${confidencePct === null ? "" : `<span class="report-meta">Confidence ${formatPct(confidencePct)}</span>`}
    </div>
    ${confidencePct === null ? "" : `<div class="confidence-bar" role="img" aria-label="Confidence ${formatPct(confidencePct)} (preliminary)"><span class="confidence-fill ${escapeHtml(preview.verdict ?? "")}" style="width:${Math.min(100, Math.max(0, confidencePct))}%"></span></div>`}
    ${PROSE_SECTIONS.filter((key) => key in preview.fields).map((key) => `<div class="report-preview-section"><h4>${escapeHtml(SECTION_LABELS[key] ?? key)}</h4><p class="report-section">${escapeHtml(preview.fields[key])}</p></div>`).join("")}
    ${preview.citations.length ? `<p class="report-meta">${preview.citations.length} citation${preview.citations.length === 1 ? "" : "s"} received so far (validated against the fact sheet after the stream ends).</p>` : ""}
    <p class="muted preview-empty">Live preview — nothing is shown as final until the full reply passes validation.</p>`;
}

function bindReportPanel(panel, factSheet) {
  panel.querySelectorAll("[data-report-action='regenerate']").forEach((btn) => {
    btn.addEventListener("click", () => generateReportForTicker(factSheet));
  });
}

// The latest retained (historical) report for this fact sheet, with an
// optional notice above it (e.g. fresh generation failed). The report
// itself carries the 14-day retention age; Regenerate always re-asks
// the local model.
function showRetainedReport(panel, factSheet, found, noticeHtml = "") {
  reportView = { ticker: state.ticker, fingerprint: factSheet.fingerprint, phase: "ready" };
  panel.innerHTML = noticeHtml + reportHtml(found.report, factSheet, {
    cached: true,
    generatedAt: Number.isFinite(found.storedAt) ? new Date(found.storedAt).toISOString() : null,
    expiresAt: Number.isFinite(found.expiresAt) ? new Date(found.expiresAt).toISOString() : null,
  });
  bindReportPanel(panel, factSheet);
}

async function renderReport() {
  const panel = $("panel-report");
  if (!panel) return;
  if (!state.ticker) {
    reportView = null;
    panel.innerHTML = `<div class="card panel-card"><h3>Report</h3><p class="muted">Load a ticker to generate a research report.</p></div>`;
    return;
  }
  const factSheet = buildReportFactSheet();
  if (!factSheet) {
    if (reportView?.ticker === state.ticker && reportView.phase === "unavailable") return;
    reportView = { ticker: state.ticker, fingerprint: null, phase: "unavailable" };
    panel.innerHTML = `<div class="card panel-card"><h3>Research report</h3><p class="muted">A report needs SEC fundamentals and prices for ${escapeHtml(state.ticker)}. Price-only tickers (ETFs with no CIK) have no fact sheet to generate from.</p></div>`;
    return;
  }
  // Switching tabs must not lose the report: if this ticker + fingerprint
  // already has a rendered view — cache check in flight, streaming, or
  // finished — leave the panel exactly as it is. Only a different stock
  // (loadTicker clears reportView) or a new fact sheet re-renders.
  if (reportView?.ticker === state.ticker && reportView.fingerprint === factSheet.fingerprint) return;
  reportView = { ticker: state.ticker, fingerprint: factSheet.fingerprint, phase: "loading" };
  panel.innerHTML = `<div class="card panel-card"><h3>Research report <span>${escapeHtml(state.ticker)}</span></h3>
    <p class="muted">Checking the 14-day history for fact-sheet fingerprint <code>${escapeHtml(factSheet.fingerprint)}</code>…</p></div>`;
  const found = await getReportEntry(state.ticker, factSheet.fingerprint);
  if (reportView?.phase !== "loading" || reportView.ticker !== state.ticker || reportView.fingerprint !== factSheet.fingerprint) return; // a newer load superseded this one
  // The tab shows the latest retained analysis; Generate (below, on the
  // rendered report) always tries the model first and falls back here.
  if (found) { showRetainedReport(panel, factSheet, found); return; }
  reportView = { ticker: state.ticker, fingerprint: factSheet.fingerprint, phase: "empty" };
  panel.innerHTML = `<div class="card panel-card"><h3>Research report <span>${escapeHtml(state.ticker)}</span></h3>
    <p class="muted">No cached report for this fact sheet. Generate one with your local model — every number is validated against the fact sheet, and a fabricated number triggers exactly one retry.</p>
    <div class="report-actions"><button class="btn primary" type="button" data-report-action="generate">Generate report</button></div></div>`;
  panel.querySelector("[data-report-action='generate']")?.addEventListener("click", () => generateReportForTicker(factSheet));
}

function showGenerateAgain(panel, factSheet, messageHtml) {
  reportView = { ticker: state.ticker, fingerprint: factSheet.fingerprint, phase: "empty" };
  panel.innerHTML = `<div class="card panel-card"><h3>Research report</h3>${messageHtml}
    <div class="report-actions"><button class="btn primary" type="button" data-report-action="generate">Generate report</button></div></div>`;
  panel.querySelector("[data-report-action='generate']")?.addEventListener("click", () => generateReportForTicker(factSheet));
}

async function generateReportForTicker(factSheet) {
  // A generation already streaming for this fact sheet keeps running —
  // starting a second one would abort it and wipe the preview.
  if (reportView?.phase === "streaming" && reportView.ticker === state.ticker && reportView.fingerprint === factSheet.fingerprint) return;
  const tickerAtStart = state.ticker;
  const panel = $("panel-report");
  const settings = await getSettings();
  if (state.ticker !== tickerAtStart) return; // switched stocks while reading settings
  if (!settings.model) {
    // No model to ask: show the latest retained analysis instead of an
    // empty state, when one exists for this fact sheet.
    const retained = await getReportEntry(state.ticker, factSheet.fingerprint);
    if (state.ticker !== tickerAtStart) return;
    if (retained) {
      showRetainedReport(panel, factSheet, retained,
        `<div class="card panel-card"><p class="warning">No local model is configured, so this is the latest retained report. Open <b>Settings</b> and configure a model to generate a fresh one.</p></div>`);
      return;
    }
    panel.innerHTML = `<div class="card panel-card"><h3>Research report</h3>
      <p class="warning">No local model is configured. Open <b>Settings</b>, set a model name (and endpoint if it is not the Ollama default) and make sure the server is running.</p>
      <div class="report-actions"><button class="btn" type="button" id="reportOpenSettings">Open Settings</button><button class="btn primary" type="button" data-report-action="generate">Try again</button></div></div>`;
    $("reportOpenSettings")?.addEventListener("click", () => {
      if (typeof chrome !== "undefined" && chrome?.runtime?.openOptionsPage) chrome.runtime.openOptionsPage();
      else window.open("options.html", "_blank");
    });
    panel.querySelector("[data-report-action='generate']")?.addEventListener("click", () => generateReportForTicker(factSheet));
    return;
  }
  const token = ++reportRequestToken;
  reportAbort?.abort();
  reportAbort = new AbortController();
  reportView = { ticker: state.ticker, fingerprint: factSheet.fingerprint, phase: "streaming" };
  panel.innerHTML = `<div class="card panel-card"><h3>Research report <span>${escapeHtml(state.ticker)}</span></h3>
    <div class="report-preview" id="reportPreview"></div>
    <h4 class="report-log-title">Raw model stream (JSON)</h4>
    <pre class="report-stream" id="reportStream" aria-live="polite"></pre>
    <div class="report-actions"><button class="btn" type="button" id="reportCancel">Cancel</button></div></div>`;
  $("reportCancel")?.addEventListener("click", () => reportAbort?.abort());
  let buffer = "";
  let startedAt = null;
  let currentAttempt = 1;
  let previewKey = "";
  let retryNote = "";
  const statusLine = () => `Attempt ${currentAttempt} — streaming… · ${formatNumber(buffer.length)} chars received${startedAt ? ` · ${formatLatency(performance.now() - startedAt)} elapsed` : ""}${retryNote ? ` · ${retryNote}` : ""}`;
  const renderPreview = () => {
    const el = $("reportPreview");
    if (!el) return;
    el.innerHTML = reportPreviewHtml(parsePartialReport(buffer), statusLine());
  };
  const transport = makeStreamingTransport({ settings });
  const result = await generateReport({
    factSheet,
    transport,
    signal: reportAbort.signal,
    onAttempt: (n) => {
      currentAttempt = n;
      if (n === 1) startedAt = performance.now();
      // A retry streams a fresh reply: drop the failed attempt's text so
      // the log and preview describe only the attempt in flight.
      if (n > 1) { buffer = ""; previewKey = ""; }
      renderPreview();
    },
    onRetry: (errors) => {
      retryNote = `first reply failed validation (${errors.length} issue${errors.length === 1 ? "" : "s"}); retrying once`;
    },
    onDelta: (delta) => {
      buffer += delta;
      const el = $("reportStream");
      if (el) { el.textContent = buffer; el.scrollTop = el.scrollHeight; }
      // Re-render the preview only when a complete field actually landed,
      // not on every token.
      const preview = parsePartialReport(buffer);
      const key = JSON.stringify([preview.fields, preview.verdict, preview.confidence, preview.citations.length]);
      if (key !== previewKey) {
        previewKey = key;
        const previewEl = $("reportPreview");
        if (previewEl) previewEl.innerHTML = reportPreviewHtml(preview, statusLine());
      }
    },
  });
  const latencyMs = startedAt ? performance.now() - startedAt : null;
  if (token !== reportRequestToken) return; // superseded by a newer generation
  if (reportAbort?.signal.aborted) {
    showGenerateAgain(panel, factSheet, `<p class="muted">Generation cancelled.</p>`);
    return;
  }
  if (!result.ok) {
    // Unreachable model or no valid report after the retry: fall back to
    // the latest retained analysis (14-day history) rather than showing
    // nothing. A successful fresh generation always wins over this.
    const retained = await getReportEntry(state.ticker, factSheet.fingerprint);
    if (token !== reportRequestToken) return; // superseded while looking up the history
    if (retained) {
      showRetainedReport(panel, factSheet, retained,
        `<div class="card panel-card"><p class="warning">Fresh generation failed after ${result.attempts} attempt${result.attempts === 1 ? "" : "s"}${latencyMs !== null ? ` (took ${formatLatency(latencyMs)})` : ""} — the local model may be unreachable or returned no valid report. Showing the latest retained report for this fact sheet instead.</p>
        <div class="report-errors"><strong>Validation errors</strong><ul>${(result.errors ?? []).map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul></div></div>`);
      return;
    }
    reportView = { ticker: state.ticker, fingerprint: factSheet.fingerprint, phase: "error" };
    panel.innerHTML = `<div class="card panel-card"><h3>Research report</h3>
      <p class="warning">The model did not produce a valid report after ${result.attempts} attempt${result.attempts === 1 ? "" : "s"}${latencyMs !== null ? ` (took ${formatLatency(latencyMs)})` : ""}. Nothing was shown or cached.</p>
      <div class="report-errors"><strong>Validation errors</strong><ul>${(result.errors ?? []).map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul></div>
      <div class="report-actions"><button class="btn primary" type="button" data-report-action="generate">Try again</button></div></div>`;
    panel.querySelector("[data-report-action='generate']")?.addEventListener("click", () => generateReportForTicker(factSheet));
    return;
  }
  await setReport(state.ticker, factSheet.fingerprint, result.report);
  reportView = { ticker: state.ticker, fingerprint: factSheet.fingerprint, phase: "ready" };
  panel.innerHTML = reportHtml(result.report, factSheet, {
    model: settings.model,
    baseUrl: settings.baseUrl,
    attempts: result.attempts,
    latencyMs,
    usage: result.usage,
    generatedAt: new Date().toISOString(),
  });
  bindReportPanel(panel, factSheet);
}

// ---------- Peers tab ----------
async function loadPeerSets() {
  if (peersCache) return peersCache;
  const url = (typeof chrome !== "undefined" && chrome?.runtime?.getURL) ? chrome.runtime.getURL("data/peers.json") : "data/peers.json";
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load peer sets (${res.status}).`);
  peersCache = await res.json();
  return peersCache;
}
function rowFromComputed(ticker, name, computed, price) {
  const M = computed?.metrics ?? {};
  const eps = M.eps_diluted?.available ? M.eps_diluted.value : null;
  return {
    ticker, name,
    revenueGrowth: M.revenue_growth_yoy?.available ? M.revenue_growth_yoy.value : null,
    netMargin: M.net_margin?.available ? M.net_margin.value : null,
    operatingMargin: M.operating_margin?.available ? M.operating_margin.value : null,
    pe: Number.isFinite(price) && Number.isFinite(eps) && eps > 0 ? price / eps : null,
  };
}
async function fetchCompanyRow(ticker) {
  // Peers may be price-only ETFs (no CIK) — lookupTicker keeps them as
  // price-only rows instead of treating a missing SEC entry as a failure.
  let cik = null, name = ticker;
  const mapRes = state.demo ? await loadDemoTickerMap() : await fetchTickerMap();
  if (mapRes.ok) {
    const resolved = lookupTicker(mapRes.map, ticker);
    cik = resolved?.cik ?? null; name = resolved?.name ?? ticker;
  }
  const [priceRes, fundRes] = await Promise.all([
    state.demo ? loadDemoPrices(ticker) : fetchPrices(ticker),
    cik ? (state.demo ? assembleDemoFundamentals(ticker) : assembleFundamentals(cik)) : Promise.resolve(null),
  ]);
  const price = priceRes?.ok && priceRes.candles?.length ? [...priceRes.candles].sort((a, b) => (a.date < b.date ? -1 : 1)).at(-1).close : null;
  const computed = fundRes?.ok ? computeMetrics(fundRes) : null;
  // A price-only peer (no CIK, e.g. QQQ in SPY's set) has no fundRes by
  // design — that alone is not a failure if its prices loaded.
  return { row: rowFromComputed(ticker, name, computed, price), failed: !priceRes?.ok || Boolean(cik && !fundRes?.ok) };
}
async function renderPeers() {
  const panel = $("panel-peers");
  if (!state.ticker) return;
  if (state.peersLoadedFor === state.ticker) return;
  panel.innerHTML = `<div class="skeleton"><span class="spinner"></span>Loading curated peers for ${escapeHtml(state.ticker)}…</div>`;
  try {
    const sets = await loadPeerSets();
    const tickers = sets?.[state.ticker] ?? [];
    const targetRow = rowFromComputed(state.ticker, state.company.name ?? state.ticker, state.computed, lastCloseChange()?.last ?? null);
    if (!tickers.length) {
      panel.innerHTML = `<div class="card panel-card"><h3>Peers</h3><p class="muted">No curated peer set exists for <b>${escapeHtml(state.ticker)}</b> yet. Peer sets are chosen by hand (see <code>data/peers.json</code>), not discovered by industry classification.</p></div>`;
      state.peersLoadedFor = state.ticker;
      state.peersTable = null;
      return;
    }
    const results = await Promise.allSettled(tickers.map((t) => fetchCompanyRow(t)));
    const rows = [];
    const failed = [];
    results.forEach((r, i) => { if (r.status === "fulfilled") rows.push(r.value.row); else failed.push(tickers[i]); });
    const comparison = comparePeers(targetRow, rows);
    const fmtCell = (v, fmt) => (Number.isFinite(v) ? fmt(v) : "—");
    const body = comparison.rows.map((r) => `<tr class="${r.isTarget ? "target-row" : ""}"><td>${r.isTarget ? `<span class="target-dot"></span>` : ""}<b>${escapeHtml(r.ticker)}</b><br><span class="muted">${escapeHtml(r.name ?? "")}</span></td>
      <td>${fmtCell(r.revenueGrowth, formatPct)}</td><td>${fmtCell(r.netMargin, formatPct)}</td><td>${fmtCell(r.operatingMargin, formatPct)}</td><td>${fmtCell(r.pe, (x) => `${formatNumber(x, 1)}×`)}</td></tr>`).join("");
    const medianOf = (key) => { const vals = comparison.rows.map((r) => r[key]).filter(Number.isFinite).sort((a, b) => a - b); if (!vals.length) return null; const mid = Math.floor(vals.length / 2); return vals.length % 2 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2; };
    // Keep the computed table so the Agent tab can answer from it via
    // get_current_analysis instead of re-fetching every peer.
    state.peersTable = {
      ticker: state.ticker,
      rows: comparison.rows,
      medians: { revenueGrowth: medianOf("revenueGrowth"), netMargin: medianOf("netMargin"), operatingMargin: medianOf("operatingMargin"), pe: medianOf("pe") },
    };
    panel.innerHTML = `
      <div class="card panel-card"><h3>Curated peers <span>${escapeHtml(state.ticker)} vs ${tickers.length} hand-picked companies</span></h3>
        <table><thead><tr><th>Company</th><th>Revenue growth</th><th>Net margin</th><th>Operating margin</th><th>P/E</th></tr></thead><tbody>${body}</tbody></table>
        <p class="muted" style="margin-top:.8rem">Medians across the table: growth ${fmtCell(medianOf("revenueGrowth"), formatPct)} · net margin ${fmtCell(medianOf("netMargin"), formatPct)} · operating margin ${fmtCell(medianOf("operatingMargin"), formatPct)} · P/E ${fmtCell(medianOf("pe"), (x) => `${formatNumber(x, 1)}×`)}.</p>
        ${failed.length ? `<p class="warning" style="margin-top:.6rem">Could not load ${failed.join(", ")} — shown as missing rather than estimated.</p>` : ""}
        <p class="muted">Peer sets are curated by hand in <code>data/peers.json</code> (same business, listed in the US). P/E uses the latest price ÷ latest diluted EPS. Missing values are dashes, never zero.</p>
      </div>`;
    state.peersLoadedFor = state.ticker;
  } catch (error) {
    panel.innerHTML = `<div class="card panel-card"><p class="warning">⚠ ${escapeHtml(error.message)}</p></div>`;
  }
}


// ---------- News: market pane (generic) + News tab (ticker-specific) ----------
// The left pane is generic market news — top stories from the general
// feeds plus Federal Reserve / ECB releases, independent of any ticker.
// The News tab below is specific to the loaded ticker: SEC 8-K item
// headlines (primary source) and curated headlines matching it. Both
// degrade per-section and never invent headlines. Demo mode makes no
// network calls, so the RSS parts report that honestly while the 8-K
// part uses the demo fixture.
function newsUnavailableNote(unavailable) {
  return unavailable?.length
    ? `<p class="muted" style="margin-top:.7rem">Unavailable: ${unavailable.map((u) => `${escapeHtml(u.name)} (${escapeHtml(u.reason)})`).join(" · ")}.</p>`
    : "";
}
async function renderMarketNews(refresh = false) {
  const panel = $("panel-market");
  if (!panel) return;
  const token = ++marketNewsRenderToken;
  panel.innerHTML = `<div class="skeleton"><span class="spinner"></span>Loading market news…</div>`;
  const result = state.demo ? { ok: false, reason: "demo_mode" } : await fetchMarketNews({ refresh });
  if (token !== marketNewsRenderToken) return;
  if (!result?.ok) {
    panel.innerHTML = `<div class="card panel-card"><h3>Market news</h3><p class="warning">⚠ ${result?.reason === "demo_mode" ? "Market news feeds are not available in demo mode — demo makes no network calls." : "Every market news feed failed. Try again shortly."}</p></div>`;
    return;
  }
  const headlineRows = (items) => items.map((item) => `<li class="news-item">
      <a href="${safeHref(item.link)}" target="_blank" rel="noopener">${escapeHtml(item.title)}</a>
      <span class="news-meta">${newsMeta(item)}</span>
    </li>`).join("");
  const marketHtml = result.items.length
    ? `<div class="card panel-card"><h3>Market news <span>General feeds · latest first</span></h3><ul class="news-list">${headlineRows(result.items)}</ul>${newsUnavailableNote(result.unavailable)}</div>`
    : `<div class="card panel-card"><h3>Market news</h3><p class="muted">No market headlines from the curated feeds right now.</p>${newsUnavailableNote(result.unavailable)}</div>`;
  const macroHtml = result.macro.length
    ? `<div class="card panel-card"><h3>Markets &amp; policy</h3><ul class="news-list">${headlineRows(result.macro)}</ul></div>`
    : "";
  panel.innerHTML = `${marketHtml}${macroHtml}`;
}
function safeHref(url) {
  return typeof url === "string" && /^https?:\/\//i.test(url) ? escapeHtml(url) : "#";
}
function newsMeta(item) {
  return `${escapeHtml(item.source ?? "")}${item.publishedAt ? ` · ${formatDate(item.publishedAt)}` : ""}`;
}
async function renderNews() {
  const panel = $("panel-news");
  if (!state.ticker) return;
  if (state.newsLoadedFor === state.ticker) return;
  const token = ++newsRenderToken;
  const ticker = state.ticker;
  panel.innerHTML = `<div class="skeleton"><span class="spinner"></span>Loading news for ${escapeHtml(ticker)}…</div>`;
  let eightK;
  if (state.demo) {
    const res = await loadDemoSubmissions(ticker);
    eightK = res.ok && res.data
      ? { ok: true, priceOnly: false, events: extractEightKEvents(res.data.filings, { cik: state.company?.cik ?? null }) }
      : { ok: false, reason: res.reason ?? "no_demo_data" };
  } else {
    eightK = await fetchEightKEvents(ticker);
  }
  if (token !== newsRenderToken || state.ticker !== ticker) return;
  let news;
  if (state.demo) {
    news = { ok: false, reason: "demo_mode" };
  } else {
    news = await fetchNews(ticker, { companyName: state.company.name ?? null });
  }
  if (token !== newsRenderToken || state.ticker !== ticker) return;

  let eightKHtml;
  if (!eightK?.ok) {
    eightKHtml = `<div class="card panel-card"><h3>SEC 8-K events</h3><p class="warning">⚠ Could not load 8-K filings for ${escapeHtml(ticker)} (${escapeHtml(eightK?.reason ?? "unknown error")}).</p></div>`;
  } else if (eightK.priceOnly) {
    eightKHtml = `<div class="card panel-card"><h3>SEC 8-K events</h3><p class="muted">${escapeHtml(ticker)} is a price-only symbol with no SEC filings, so there are no 8-K events.</p></div>`;
  } else if (!eightK.events.length) {
    eightKHtml = `<div class="card panel-card"><h3>SEC 8-K events</h3><p class="muted">No 8-K filings for ${escapeHtml(ticker)} in the last 90 days.</p></div>`;
  } else {
    const rows = eightK.events.map((event) => `<li class="news-item">
      <span class="news-meta">Filed ${formatDate(event.filingDate)}</span>
      ${event.items.length
        ? event.items.map((item) => `<span class="item-headline">${escapeHtml(item.headline)}</span>`).join("")
        : `<span class="item-headline muted">Item codes unavailable</span>`}
      <a href="${safeHref(event.url)}" target="_blank" rel="noopener">View filing ↗</a>
    </li>`).join("");
    eightKHtml = `<div class="card panel-card"><h3>SEC 8-K events <span>Primary source · last 90 days</span></h3><ul class="news-list">${rows}</ul></div>`;
  }

  let newsHtml;
  if (!news?.ok) {
    newsHtml = `<div class="card panel-card"><h3>Trusted news</h3><p class="warning">⚠ ${news?.reason === "demo_mode" ? "News feeds are not available in demo mode — demo makes no network calls." : "Every curated news feed failed. Try again shortly."}</p></div>`;
  } else if (!news.company.length) {
    newsHtml = `<div class="card panel-card"><h3>Trusted news</h3><p class="muted">No matching headlines from the curated feeds for ${escapeHtml(ticker)} right now.</p></div>`;
  } else {
    const rows = news.company.map((item) => `<li class="news-item">
      <a href="${safeHref(item.link)}" target="_blank" rel="noopener">${escapeHtml(item.title)}</a>
      <span class="news-meta">${newsMeta(item)}</span>
    </li>`).join("");
    newsHtml = `<div class="card panel-card"><h3>Trusted news <span>Curated RSS allowlist · headlines, not verified facts</span></h3><ul class="news-list">${rows}</ul>${newsUnavailableNote(news.unavailable)}</div>`;
  }

  panel.innerHTML = `${eightKHtml}${newsHtml}`;
  state.newsLoadedFor = ticker;
}

// ---------- Portfolio tab ----------
let portfolioRenderToken = 0;
async function refreshPortfolio() {
  const panel = $("panel-portfolio");
  const token = ++portfolioRenderToken;
  try {
    const settings = await getSettings();
    const benchmark = settings.benchmark || "SPY";
    const targets = [...new Set([...state.holdings.map((h) => h.ticker.toUpperCase()), benchmark])];
    const priceMap = {};
    // Paint the shell (holdings + form) at once, then repaint as each price
    // lands — a cold load used to leave this tab blank until the slowest
    // Stooq/Yahoo fallback finished.
    paintPortfolioPanel(priceMap, benchmark, false);
    await mapBatched(targets, async (t) => {
      const res = state.demo ? await loadDemoPrices(t) : await fetchPrices(t);
      const price = res?.ok && res.candles?.length ? [...res.candles].sort((a, b) => (a.date < b.date ? -1 : 1)).at(-1).close : null;
      return [t, price];
    }, {
      concurrency: QUOTE_BATCH_SIZE,
      onSettled: (settled) => {
        if (token !== portfolioRenderToken || settled.status !== "fulfilled") return;
        priceMap[settled.value[0]] = settled.value[1];
        paintPortfolioPanel(priceMap, benchmark, false);
      },
    });
    if (token === portfolioRenderToken) paintPortfolioPanel(priceMap, benchmark, true);
  } catch (error) {
    if (token === portfolioRenderToken) panel.innerHTML = `<div class="card panel-card"><p class="warning">⚠ ${escapeHtml(error.message)}</p></div>`;
  }
}
function paintPortfolioPanel(priceMap, benchmark, complete) {
  const panel = $("panel-portfolio");
  const totals = portfolioTotals(state.holdings, priceMap);
  const benchPrice = priceMap[benchmark];
  const rows = totals.rows.map((r) => `<tr><td><b>${escapeHtml(r.ticker)}</b></td><td>${formatNumber(r.shares, 2)}</td><td>${formatMoney(r.costBasis)}</td>
    <td>${r.price ? formatMoney(r.price) : "—"}</td><td>${r.marketValue ? formatMoney(r.marketValue) : "—"}</td>
    <td class="${r.gainPct >= 0 ? "up" : "down"}">${r.gainPct !== null && r.gainPct !== undefined ? formatPct(r.gainPct, 1, { signed: true }) : "—"}</td>
    <td><button class="btn small" data-edit="${escapeHtml(r.ticker)}">Edit</button> <button class="btn small danger" data-remove="${escapeHtml(r.ticker)}">Remove</button></td></tr>`).join("");
  panel.innerHTML = `
    <div class="card panel-card">
      <h3>My portfolio <span>Stored only in this browser (chrome.storage.local)</span></h3>
      <div class="grid kpi">
        ${kpiCard("Market value", !complete && state.holdings.length ? "…" : totals.available ? formatMoney(totals.marketValue) : "Unavailable", totals.pricedCount ? `${totals.pricedCount} of ${state.holdings.length} holdings priced` : (!complete && state.holdings.length ? "Loading prices…" : "Add a holding below"), !totals.available)}
        ${kpiCard("Cost basis", totals.available ? formatMoney(totals.costValue) : "Unavailable", "Total invested", !totals.available)}
        ${kpiCard("Total gain", totals.available ? formatPct(totals.gainPct, 1, { signed: true }) : "Unavailable", totals.available ? formatMoney(totals.gain, 0) : "Needs priced holdings", !totals.available)}
        ${kpiCard("Benchmark", `${benchmark} ${benchPrice ? formatMoney(benchPrice) : "—"}`, "Latest close (Settings)")}
      </div>
      ${complete && totals.missing.length ? `<p class="warning" style="margin-top:1rem">No price available for: <b>${totals.missing.join(", ")}</b>. Those holdings are excluded from totals until prices load.</p>` : ""}
      ${state.holdings.length ? `<table style="margin-top:1rem"><thead><tr><th>Ticker</th><th>Shares</th><th>Cost / share</th><th>Latest price</th><th>Market value</th><th>Gain</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : `<p class="muted" style="margin-top:1rem">No holdings yet. Add your first position below.</p>`}
      <h3 style="margin-top:1.4rem">Add / update a holding</h3>
      <form id="holdingForm" class="form-grid">
        <div class="field"><label for="hTicker">Ticker</label><input type="text" id="hTicker" placeholder="AAPL" maxlength="10" style="text-transform:uppercase"></div>
        <div class="field"><label for="hShares">Shares</label><input type="number" id="hShares" step="0.01" min="0"></div>
        <div class="field"><label for="hCost">Cost basis / share ($)</label><input type="number" id="hCost" step="0.01" min="0"></div>
        <div class="field"><label aria-hidden="true">&nbsp;</label><button class="btn primary" type="submit">Save holding</button></div>
      </form>
      <p class="muted" style="margin-top:.8rem">Saving an existing ticker updates its shares and cost basis. Holdings never leave this device.</p>
      <div class="import-row">
        <button class="btn small" id="portfolioRefreshBtn" type="button">↻ Refresh prices</button>
        <button class="btn small" id="portfolioImportBtn" type="button">📥 Import CSV</button>
        <button class="btn small" id="portfolioTemplateBtn" type="button">CSV template</button>
        <input type="file" id="portfolioImportFile" accept=".csv,text/csv" hidden>
        <p class="muted" style="margin:0">Columns <code>ticker,shares,cost_basis</code> — e.g. <code>AAPL,10,150.00</code>. Existing tickers are updated; bad rows are skipped and reported.</p>
      </div>
    </div>`;
  $("portfolioRefreshBtn").addEventListener("click", () => refreshPortfolio());
  $("portfolioImportBtn").addEventListener("click", () => $("portfolioImportFile").click());
  $("portfolioTemplateBtn").addEventListener("click", () => downloadCsv("portfolio-template.csv", PORTFOLIO_CSV_TEMPLATE));
  $("portfolioImportFile").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const result = importPortfolioCsv(state.holdings, await file.text());
    if (!result.ok) { showBanner(`Import failed: ${result.error}`, "error"); return; }
    state.holdings = result.holdings;
    await savePortfolio(state.holdings);
    const parts = [`Imported ${result.added} added, ${result.updated} updated`];
    if (result.skipped.length) parts.push(`${result.skipped.length} skipped (${result.skipped.slice(0, 3).map((s) => `row ${s.row}: ${s.reason}`).join("; ")}${result.skipped.length > 3 ? "; …" : ""})`);
    showBanner(parts.join(" · ") + ".", "success");
    refreshPortfolio();
  });
  $("holdingForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = { ticker: $("hTicker").value.trim().toUpperCase(), shares: Number($("hShares").value), costBasis: Number($("hCost").value) };
    const existing = state.holdings.find((h) => h.ticker === input.ticker);
    const result = existing ? updateHolding(state.holdings, input.ticker, input) : addHolding(state.holdings, input);
    if (!result.ok) { showBanner(result.error, "error"); return; }
    state.holdings = result.holdings;
    await savePortfolio(state.holdings);
    showBanner(existing ? `${input.ticker} updated.` : `${input.ticker} added to your portfolio.`, "success");
    refreshPortfolio();
  });
  panel.querySelectorAll("[data-remove]").forEach((btn) => btn.addEventListener("click", async () => {
    const result = removeHolding(state.holdings, btn.dataset.remove);
    if (result.ok) { state.holdings = result.holdings; await savePortfolio(state.holdings); refreshPortfolio(); toast(`${btn.dataset.remove} removed`); }
  }));
  panel.querySelectorAll("[data-edit]").forEach((btn) => btn.addEventListener("click", () => {
    const h = state.holdings.find((x) => x.ticker === btn.dataset.edit);
    if (h) { $("hTicker").value = h.ticker; $("hShares").value = h.shares; $("hCost").value = h.costBasis; $("hTicker").focus(); }
  }));
}

// ---------- Watchlist sidebar ----------
// Yahoo-style rows: ticker + company name, a 7-trading-day sparkline, the
// latest daily close and today's move in dollars and percent (latest close
// vs previous close — the sources ship daily bars, not intraday quotes).
function downloadCsv(filename, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function signedMoney(value) {
  return Number.isFinite(value) ? `${value > 0 ? "+" : ""}${formatMoney(value)}` : "—";
}
const UNAVAILABLE_QUOTE = { available: false, last: null, change: null, changePct: null, sparkCloses: [] };
function watchlistRowHtml({ ticker, name, quote }, index, { loading = false } = {}) {
  const changeHtml = loading
    ? `<span class="muted">Loading…</span>`
    : quote.available && quote.change !== null && quote.changePct !== null
      ? `<span class="${quote.change >= 0 ? "up" : "down"}">${signedMoney(quote.change)} (${formatPct(quote.changePct, 2, { signed: true })})</span>`
      : `<span class="muted">—</span>`;
  return `<div class="wl-row" data-wl-row-index="${index}">
    <div><button class="wl-ticker" data-wl-ticker="${escapeHtml(ticker)}">${escapeHtml(ticker)}</button><span class="wl-name">${escapeHtml(name)}</span></div>
    <span class="wl-spark">${loading || !quote.available ? `<span class="spark-na">—</span>` : sparklineSvg(quote.sparkCloses)}</span>
    <div><div class="wl-price">${loading ? "…" : quote.available ? formatMoney(quote.last) : "—"}</div><div class="wl-change">${changeHtml}</div></div>
    <button class="wl-remove" data-wl-remove="${escapeHtml(ticker)}" title="Remove ${escapeHtml(ticker)}" aria-label="Remove ${escapeHtml(ticker)}">🗑</button>
  </div>`;
}
async function renderWatchlist({ refresh = false } = {}) {
  const listEl = $("watchlistList");
  if (!listEl) return;
  const token = ++watchlistRenderToken;
  state.watchlist = normalizeWatchlist(state.watchlist);
  $("watchlistCountLabel").textContent = `${state.watchlist.length} Total`;
  $("watchlistToggleBtn").textContent = watchlistCollapsed ? "Show more ▴" : "Show less ▾";
  $("watchlistToggleBtn").setAttribute("aria-expanded", String(!watchlistCollapsed));
  listEl.classList.toggle("hidden", watchlistCollapsed);
  if (watchlistCollapsed || state.watchlist.length === 0) {
    if (!watchlistCollapsed) {
      listEl.innerHTML = `<p class="wl-empty">No tickers yet. Add one above, or import a CSV with a <code>ticker</code> column (the Template button downloads a starter file).</p>`;
    }
    return;
  }
  // Paint every row immediately — tickers only — so the sidebar is usable
  // while quotes (and the ~10 MB SEC ticker map, uncached on first load)
  // are still downloading. Names and quotes fill in as they arrive.
  const tickers = [...state.watchlist];
  let tickerNames = {};
  const nameFor = (t) => tickerNames[t] ?? t;
  listEl.innerHTML = tickers
    .map((t, i) => watchlistRowHtml({ ticker: t, name: t, quote: UNAVAILABLE_QUOTE }, i, { loading: true }))
    .join("");
  (state.demo ? loadDemoTickerMap() : fetchTickerMap()).then((mapRes) => {
    if (token !== watchlistRenderToken || !mapRes?.ok) return;
    for (const t of tickers) {
      const name = lookupTicker(mapRes.map, t)?.name;
      if (name) tickerNames[t] = name;
    }
    listEl.querySelectorAll("[data-wl-row-index]").forEach((row) => {
      const t = row.querySelector("[data-wl-ticker]")?.dataset.wlTicker;
      const nameEl = row.querySelector(".wl-name");
      if (t && nameEl && tickerNames[t]) nameEl.textContent = tickerNames[t];
    });
  }).catch(() => {});
  await mapBatched(tickers, async (t) => {
    const res = state.demo ? await loadDemoPrices(t) : await fetchPrices(t, { useCache: !refresh });
    return { ticker: t, name: nameFor(t), quote: res?.ok && Array.isArray(res.candles) ? watchlistQuote(res.candles) : UNAVAILABLE_QUOTE };
  }, {
    concurrency: QUOTE_BATCH_SIZE,
    onSettled: (settled, index) => {
      if (token !== watchlistRenderToken) return;
      const entry = settled.status === "fulfilled"
        ? settled.value
        : { ticker: tickers[index], name: nameFor(tickers[index]), quote: UNAVAILABLE_QUOTE };
      const rowEl = listEl.querySelector(`[data-wl-row-index="${index}"]`);
      if (rowEl) rowEl.outerHTML = watchlistRowHtml(entry, index);
    },
  });
}
// ---------- Market movers (right rail, below the watchlist) ----------
// Re-ranked progressively as each ticker's prices land; clicking a row
// loads that ticker, same as the watchlist.
function moverChangeRowHtml(entry) {
  const sign = entry.changePct >= 0 ? "+" : "";
  return `<li class="mover-row"><button class="mover-ticker" data-mover-ticker="${escapeHtml(entry.ticker)}">${escapeHtml(entry.ticker)}</button><span class="mover-price">${formatMoney(entry.price)}</span><span class="mover-change ${entry.changePct >= 0 ? "up" : "down"}">${sign}${formatPct(entry.changePct)}</span></li>`;
}
function moverVolumeRowHtml(entry) {
  return `<li class="mover-row"><button class="mover-ticker" data-mover-ticker="${escapeHtml(entry.ticker)}">${escapeHtml(entry.ticker)}</button><span class="mover-price">${formatMoney(entry.price)}</span><span class="mover-change">${formatCompact(entry.volume)}</span></li>`;
}
function moverListHtml(entries, kind, complete) {
  if (!entries?.length) return `<li class="muted mover-empty">${complete ? "No data yet" : "Loading…"}</li>`;
  return entries.map((e) => (kind === "volume" ? moverVolumeRowHtml(e) : moverChangeRowHtml(e))).join("");
}
function paintMovers(rankings, complete = false) {
  const g = $("moversGainers"), l = $("moversLosers"), a = $("moversActive");
  if (!g || !l || !a) return;
  g.innerHTML = moverListHtml(rankings?.gainers, "change", complete);
  l.innerHTML = moverListHtml(rankings?.losers, "change", complete);
  a.innerHTML = moverListHtml(rankings?.mostActive, "volume", complete);
}
async function renderMovers({ refresh = false } = {}) {
  if (!$("moversGainers")) return;
  const token = ++moversRenderToken;
  paintMovers({ gainers: [], losers: [], mostActive: [] }, false);
  try {
    const rankings = await fetchMovers({
      useCache: !refresh,
      concurrency: QUOTE_BATCH_SIZE,
      fetchFn: (symbol, opts) => (state.demo ? loadDemoPrices(symbol) : fetchPrices(symbol, opts)),
      onSettled: (partial) => { if (token === moversRenderToken) paintMovers(partial, false); },
    });
    if (token === moversRenderToken) paintMovers(rankings, true);
  } catch {
    if (token === moversRenderToken) paintMovers({ gainers: [], losers: [], mostActive: [] }, true);
  }
}
function bindWatchlistControls() {
  // Delegated: rows are replaced in place as quotes land, so binding to
  // individual rows would be lost on every update.
  $("watchlistList").addEventListener("click", async (event) => {
    const tickerBtn = event.target.closest?.("[data-wl-ticker]");
    if (tickerBtn) { loadTicker(tickerBtn.dataset.wlTicker); return; }
    const removeBtn = event.target.closest?.("[data-wl-remove]");
    if (!removeBtn) return;
    const result = removeWatchlistItem(state.watchlist, removeBtn.dataset.wlRemove);
    if (!result.ok) return;
    state.watchlist = result.list;
    await saveWatchlist(state.watchlist);
    renderWatchlist();
    toast(`${removeBtn.dataset.wlRemove} removed from watchlist`);
  });
  $("watchlistAddForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const result = addWatchlistItem(state.watchlist, $("watchlistAddInput").value);
    if (!result.ok) { showBanner(result.error, "error"); return; }
    state.watchlist = result.list;
    await saveWatchlist(state.watchlist);
    $("watchlistAddInput").value = "";
    renderWatchlist();
  });
  $("watchlistImportBtn").addEventListener("click", () => $("watchlistImportFile").click());
  $("watchlistTemplateBtn").addEventListener("click", () => downloadCsv("watchlist-template.csv", WATCHLIST_CSV_TEMPLATE));
  $("watchlistRefreshBtn").addEventListener("click", () => renderWatchlist({ refresh: true }));
  $("moversRefreshBtn").addEventListener("click", () => renderMovers({ refresh: true }));
  // Mover rows are repainted wholesale on every settle, so delegate.
  document.querySelectorAll(".movers-list").forEach((list) => list.addEventListener("click", (event) => {
    const btn = event.target.closest?.("[data-mover-ticker]");
    if (!btn) return;
    $("tickerInput").value = btn.dataset.moverTicker;
    loadTicker(btn.dataset.moverTicker);
  }));
  $("watchlistToggleBtn").addEventListener("click", () => {
    watchlistCollapsed = !watchlistCollapsed;
    renderWatchlist();
  });
  $("watchlistImportFile").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const result = mergeWatchlistCsv(state.watchlist, await file.text());
    if (!result.ok) { showBanner(`Import failed: ${result.error}`, "error"); return; }
    state.watchlist = result.list;
    await saveWatchlist(state.watchlist);
    const parts = [`Imported ${result.added} new ticker${result.added === 1 ? "" : "s"}`];
    if (result.duplicates.length) parts.push(`${result.duplicates.length} already in watchlist`);
    if (result.skipped.length) parts.push(`${result.skipped.length} skipped (${result.skipped.slice(0, 3).map((s) => `row ${s.row}: ${s.reason}`).join("; ")}${result.skipped.length > 3 ? "; …" : ""})`);
    showBanner(parts.join(" · ") + ".", "success");
    renderWatchlist();
  });
}

// ---------- Agent tab ----------
let agentAbort = null;
let agentRunning = false;
let agentRequestToken = 0;
// Bounded conversation memory (src/agent/memory.js): summarized exchanges
// from settled runs on the currently loaded ticker, reset by loadTicker.
let agentHistory = [];

function setAgentControlsEnabled(enabled) {
  const question = $("agentQuestion");
  const run = $("agentRun");
  const stop = $("agentStop");
  if (question) question.disabled = !enabled;
  if (run) run.disabled = !enabled;
  if (stop) stop.classList.toggle("hidden", !agentRunning);
}

function renderAgent() {
  const output = $("agentOutput");
  if (!output) return;
  setAgentControlsEnabled(Boolean(state.ticker) && !agentRunning);
  if (!state.ticker) {
    output.innerHTML = `<p class="muted">Load a ticker to ask the agent. The model chooses read-only tools; every number in the answer comes from a tool result.</p>`;
    return;
  }
  if (agentRunning || output.dataset.agentTouched) return;
  output.dataset.agentTouched = "1";
  output.innerHTML = `<p class="muted">Ask a question above.</p>`;
}

function appendAgentStep(step) {
  const container = $("agentSteps");
  if (!container) return;
  const el = document.createElement("article");
  el.className = "agent-step";
  el.innerHTML = `<h4>Step ${step.index}: ${escapeHtml(step.tool)}${step.cached ? " <span class=\"agent-cached\">(cached)</span>" : ""}</h4>
    ${step.thought ? `<p class="thought">${escapeHtml(step.thought)}</p>` : ""}
    <pre>${escapeHtml(JSON.stringify(step.args ?? {}, null, 2))}</pre>
    ${step.error ? `<div class="error"><pre>${escapeHtml(step.error)}</pre></div>` : `<pre>${escapeHtml(JSON.stringify(step.result ?? null, null, 2))}</pre>`}`;
  container.append(el);
}

// Settle the output area once a run ends: drop the "Running…" line and
// append the outcome below the step cards. The steps stay visible next
// to the final answer instead of being replaced by it.
function settleAgentOutput(html) {
  const output = $("agentOutput");
  if (!output) return;
  $("agentRunning")?.remove();
  output.insertAdjacentHTML("beforeend", html);
}

// Pauses the agent loop until the user answers the model's clarify request.
// Resolves { answers } on submit and { cancelled: true } on Cancel or Stop;
// the loop feeds the answers back as a user message and resumes. Built with
// DOM APIs so user-supplied values never pass through innerHTML.
function askAgentClarification({ thought, clarify, signal }) {
  return new Promise((resolve) => {
    const host = $("agentClarify");
    if (!host) { resolve({ cancelled: true }); return; }
    host.innerHTML = "";
    const box = document.createElement("form");
    box.className = "agent-clarify";
    box.setAttribute("aria-label", "Agent clarification");
    const heading = document.createElement("h4");
    heading.textContent = "The agent needs your input";
    const question = document.createElement("p");
    question.className = "agent-clarify-question";
    question.textContent = clarify.question;
    if (thought) {
      const why = document.createElement("p");
      why.className = "thought";
      why.textContent = thought;
      box.append(heading, why, question);
    } else {
      box.append(heading, question);
    }
    const inputs = new Map();
    for (const field of clarify.fields) {
      const row = document.createElement("div");
      row.className = "agent-clarify-field";
      const label = document.createElement("label");
      label.textContent = field.label;
      const input = document.createElement("input");
      input.name = field.name;
      input.type = field.type === "string" ? "text" : "number";
      if (input.type === "number") input.step = "any";
      if (field.required !== false) input.required = true;
      if (field.placeholder) input.placeholder = field.placeholder;
      if (field.default !== undefined) input.value = String(field.default);
      label.htmlFor = `agent-clarify-${field.name}`;
      input.id = `agent-clarify-${field.name}`;
      row.append(label, input);
      box.append(row);
      inputs.set(field.name, { input, type: field.type ?? "number" });
    }
    const buttons = document.createElement("div");
    buttons.className = "row-gap";
    const submit = document.createElement("button");
    submit.className = "btn primary";
    submit.type = "submit";
    submit.textContent = "Answer";
    const cancel = document.createElement("button");
    cancel.className = "btn";
    cancel.type = "button";
    cancel.textContent = "Cancel";
    buttons.append(submit, cancel);
    box.append(buttons);
    host.append(box);
    const settle = (outcome) => {
      host.innerHTML = "";
      signal?.removeEventListener("abort", onAbort);
      resolve(outcome);
    };
    const onAbort = () => settle({ cancelled: true });
    signal?.addEventListener("abort", onAbort, { once: true });
    cancel.addEventListener("click", () => settle({ cancelled: true }));
    box.addEventListener("submit", (event) => {
      event.preventDefault();
      const answers = {};
      for (const [name, { input, type }] of inputs) {
        const raw = input.value.trim();
        if (raw === "") {
          if (input.required) return; // let the browser's required check speak
          continue;
        }
        answers[name] = type === "string" ? raw : Number(raw);
      }
      if (Object.keys(answers).length === 0) return;
      settle({ answers });
    });
    const first = box.querySelector("input");
    first?.focus();
  });
}

// Token usage for a settled run, from the server's stream_options frames
// (accumulated in run-live.js). A prompt within 20% of the configured
// budget gets a warning — the 32K default is the model's context ceiling.
// Empty when no model call was made; "not reported" when the server sent
// no usage frames.
function agentUsageHtml(result, budget) {
  const usage = result?.usage;
  if (!usage || !usage.calls) return "";
  if (!usage.totalTokens) {
    return `<p class="agent-usage">Model calls: ${usage.calls} · token usage not reported by the server.</p>`;
  }
  const nearBudget = Number.isFinite(budget) && budget > 0 && usage.maxPromptTokens >= 0.8 * budget;
  return `<p class="agent-usage${nearBudget ? " warning" : ""}">Tokens: ${formatNumber(usage.promptTokens)} in / ${formatNumber(usage.completionTokens)} out (${formatNumber(usage.totalTokens)} total) · ${usage.calls} model call${usage.calls === 1 ? "" : "s"}${nearBudget ? ` · prompt is approaching the ${formatNumber(budget)}-token context budget` : ""}</p>`;
}

// Suggested follow-ups under a final answer: template-based chips from the
// tools actually used (src/agent/follow-ups.js), no extra model call.
// Built with DOM APIs so chip text never passes through innerHTML; clicking
// one drops it into the question box and starts a new run.
function renderFollowUpChips(question, result) {
  const chips = suggestFollowUps({ question, steps: result.steps, ticker: state.ticker });
  if (chips.length === 0) return;
  const wrap = document.createElement("div");
  wrap.className = "agent-follow-ups";
  const label = document.createElement("p");
  label.className = "agent-follow-ups-label";
  label.textContent = "Try next:";
  wrap.append(label);
  for (const chip of chips) {
    const btn = document.createElement("button");
    btn.className = "btn agent-chip";
    btn.type = "button";
    btn.textContent = chip;
    btn.addEventListener("click", () => {
      const input = $("agentQuestion");
      if (!input) return;
      input.value = chip;
      runAgentQuestion();
    });
    wrap.append(btn);
  }
  $("agentOutput")?.append(wrap);
}

function downloadText(text, filename) {
  const blob = new Blob([text], { type: "text/markdown" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function downloadAgentTrace(trace) {
  downloadText(trace.toMarkdown(), "equity-lens-agent-trace.md");
}

// Persist a settled run (final or stopped, but with at least one step) so
// the Agent tab can show it again after a reload, then refresh history.
// Fire-and-forget: storage failure must never disturb the answer display.
function persistAgentRun(question, result, trace) {
  if (!result.steps?.length) return;
  if (result.final) trace.finalize(result.final);
  saveAgentTrace({
    question,
    ticker: state.ticker,
    stopped: result.stopped,
    final: result.final ?? null,
    steps: result.steps,
    usage: result.usage ?? null,
    markdown: trace.toMarkdown(),
  }).then(renderAgentHistory).catch(() => {});
}

// Recent traces, newest first: question, when, and why the run stopped.
// View expands the stored Markdown in place; Download uses the same text.
// All user content goes through textContent — never innerHTML.
async function renderAgentHistory() {
  const host = $("agentHistory");
  if (!host) return;
  const traces = await loadAgentTraces();
  host.innerHTML = "";
  if (traces.length === 0) {
    host.innerHTML = `<p class="muted agent-history-empty">No saved traces yet — finished agent runs appear here.</p>`;
    return;
  }
  const heading = document.createElement("h4");
  heading.className = "agent-history-title";
  heading.textContent = "Recent traces";
  host.append(heading);
  for (const entry of traces) {
    const row = document.createElement("article");
    row.className = "agent-history-entry";
    const q = document.createElement("p");
    q.className = "agent-history-question";
    q.textContent = entry.question;
    const meta = document.createElement("p");
    meta.className = "agent-history-meta";
    meta.textContent = `${new Date(entry.createdAt).toLocaleString()}${entry.ticker ? ` · ${entry.ticker}` : ""} · ${entry.stopped ?? "unknown"}`;
    const actions = document.createElement("div");
    actions.className = "row-gap";
    const viewBtn = document.createElement("button");
    viewBtn.className = "btn";
    viewBtn.type = "button";
    viewBtn.textContent = "View";
    const dlBtn = document.createElement("button");
    dlBtn.className = "btn";
    dlBtn.type = "button";
    dlBtn.textContent = "Download";
    dlBtn.addEventListener("click", () => downloadText(entry.markdown || "", `equity-lens-agent-trace-${entry.id}.md`));
    const delBtn = document.createElement("button");
    delBtn.className = "btn";
    delBtn.type = "button";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", () => deleteAgentTrace(entry.id).then(renderAgentHistory).catch(() => {}));
    const pre = document.createElement("pre");
    pre.className = "agent-history-markdown hidden";
    pre.textContent = entry.markdown || "(no trace text saved)";
    viewBtn.addEventListener("click", () => {
      pre.classList.toggle("hidden");
      viewBtn.textContent = pre.classList.contains("hidden") ? "View" : "Hide";
    });
    actions.append(viewBtn, dlBtn, delBtn);
    row.append(q, meta, actions, pre);
    host.append(row);
  }
  const clear = document.createElement("button");
  clear.className = "btn";
  clear.type = "button";
  clear.textContent = "Clear all traces";
  clear.addEventListener("click", () => clearAgentTraces().then(renderAgentHistory).catch(() => {}));
  host.append(clear);
}

// The loaded analysis as plain input for src/agent/analysis-snapshot.js.
// Called lazily when the agent runs, so DCF edits and a freshly generated
// report are seen as they stand. The Valuation tab's inputs come from the
// DOM when the tab has been rendered (the user's edits); before that, the
// seeded defaults are reported as "seeded" rather than pretending to be
// edits. The retained report is looked up by the current fact-sheet
// fingerprint, exactly as the Report tab does.
async function buildCurrentAnalysisInput() {
  const ticker = state.ticker;
  if (!ticker) return null;
  const hasValuationInputs = Boolean($("dcfFcf"));
  const dcfInputs = hasValuationInputs ? readDcfInputs() : defaultDcfInputs();
  let report = null;
  try {
    const factSheet = buildReportFactSheet();
    if (factSheet) {
      const found = await getReportEntry(ticker, factSheet.fingerprint);
      if (found?.report) {
        const sections = {};
        for (const key of PROSE_SECTIONS) {
          if (typeof found.report[key] === "string") sections[key] = found.report[key];
        }
        report = {
          verdict: found.report.verdict ?? null,
          confidence: found.report.confidence ?? null,
          sections,
          citations: found.report.citations ?? [],
          storedAt: found.storedAt ?? null,
          source: "cached",
        };
      }
    }
  } catch { /* report stays null; the snapshot reports what it has */ }
  if (state.ticker !== ticker) return null; // a newer load superseded this one
  return {
    ticker,
    name: state.company?.name ?? ticker,
    priceOnly: Boolean(state.company?.priceOnly),
    priceSource: state.priceSource,
    candles: state.candles,
    fundamentals: state.fundamentals,
    dcfInputs,
    dcfSource: hasValuationInputs ? "tab" : "seeded",
    peers: state.peersTable?.ticker === ticker ? state.peersTable : null,
    report,
  };
}

async function runAgentQuestion() {
  const question = $("agentQuestion")?.value.trim();
  if (!state.ticker || agentRunning) return;
  if (!question) {
    $("agentOutput").innerHTML = `<p class="warning">Type a question first.</p>`;
    return;
  }
  const settings = await getSettings();
  if (!settings.model) {
    $("agentOutput").innerHTML = `<p class="warning">No local model configured. Set the model name in Settings — for this project: <code>http://localhost:8000/v1/chat/completions</code>, model <code>muse-glimmer-1.5-30b</code> — and make sure the server is running.</p>
      <div class="row-gap"><button class="btn" type="button" id="agentOpenSettings">Open Settings</button><button class="btn primary" type="button" id="agentRetry">Try again</button></div>`;
    $("agentOpenSettings")?.addEventListener("click", () => chrome.runtime.openOptionsPage());
    $("agentRetry")?.addEventListener("click", () => runAgentQuestion());
    return;
  }
  const token = ++agentRequestToken;
  agentAbort?.abort();
  agentAbort = new AbortController();
  agentRunning = true;
  setAgentControlsEnabled(false);
  const output = $("agentOutput");
  output.dataset.agentTouched = "1";
  output.innerHTML = `<p class="muted" id="agentRunning">Running…</p><div class="agent-steps" id="agentSteps"></div>`;
  const trace = createTrace(question);
  let peerSets = {};
  try {
    peerSets = (await loadPeerSets()) ?? {};
  } catch { /* peer sets are best-effort; tools fail cleanly without them */ }
  const result = await runLive({
    question,
    onStep: (step) => {
      if (token !== agentRequestToken) return;
      trace.add(step);
      appendAgentStep(step);
    },
    onClarify: (request) => askAgentClarification(request),
    signal: agentAbort.signal,
    peerSets,
    demo: state.demo,
    // Questions that name no company default to the analysis loaded here.
    context: { ticker: state.ticker, name: state.company?.name },
    // Earlier exchanges on this ticker, summarized (src/agent/memory.js).
    history: agentHistory,
    // The rendered analysis itself: get_current_analysis answers from
    // this state instead of re-fetching what the tabs already computed.
    getCurrentAnalysis: () => buildCurrentAnalysisInput(),
  });
  if (token !== agentRequestToken) return;
  const clarifyHost = $("agentClarify");
  if (clarifyHost) clarifyHost.innerHTML = "";
  agentRunning = false;
  setAgentControlsEnabled(Boolean(state.ticker));
  if (agentAbort.signal.aborted) {
    settleAgentOutput(`<p class="muted">Stopped.</p>`);
    return;
  }
  persistAgentRun(question, result, trace);
  if (result.final || result.steps?.length) {
    agentHistory = addExchange(agentHistory, { question, steps: result.steps, final: result.final, stopped: result.stopped });
  }
  if (result.final) {
    settleAgentOutput(`<h3>Answer</h3>
      <p class="agent-answer">${escapeHtml(result.final)}</p>
      ${result.answerWarning ? `<p class="agent-warning">${escapeHtml(result.answerWarning)}</p>` : ""}
      ${agentUsageHtml(result, settings.maxTokens)}
      <p><button class="btn" type="button" id="agentDownloadTrace">Download trace (.md)</button></p>`);
    $("agentDownloadTrace")?.addEventListener("click", () => downloadAgentTrace(trace));
    renderFollowUpChips(question, result);
    return;
  }
  settleAgentOutput(`<h3>Agent stopped</h3>
    <p class="warning">${escapeHtml(result.error ?? "The agent stopped without an answer.")}</p>
    ${agentUsageHtml(result, settings.maxTokens)}
    <p><button class="btn" type="button" id="agentDownloadTrace">Download trace (.md)</button></p>`);
  $("agentDownloadTrace")?.addEventListener("click", () => downloadAgentTrace(trace));
}

// ---------- App wiring ----------
function setTab(name) {
  document.querySelectorAll(".tabs button").forEach((btn) => {
    const active = btn.dataset.tab === name;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  // Portfolio is not a tab: it lives below the layout and is always visible.
  // (Market news is a fixed left pane, not a tab either.)
  for (const p of ["fundamentals", "returns", "valuation", "peers", "report", "news", "agent"]) {
    $(`panel-${p}`).classList.toggle("hidden", p !== name);
  }
  if (name === "report" && state.ticker) renderReport();
  if (name === "peers" && state.ticker) renderPeers();
  if (name === "news" && state.ticker) renderNews();
  if (name === "agent") { renderAgent(); renderAgentHistory(); }
  if (name === "valuation" && state.ticker && !$("dcfOutput")) prefillValuation();
}
async function init() {
  setAnalysisVisible(false);
  state.holdings = await loadPortfolio();
  state.watchlist = await loadWatchlist();
  const settings = await getSettings();
  state.demo = Boolean(settings.demoMode);
  bindWatchlistControls();
  renderWatchlist();
  renderMovers();
  renderMarketNews();
  $("marketNewsRefreshBtn")?.addEventListener("click", () => renderMarketNews(true));
  $("demoBadge").classList.toggle("hidden", !state.demo);
  $("sourceBadge").classList.toggle("hidden", state.demo);
  $("tickerForm").addEventListener("submit", (event) => {
    event.preventDefault();
    loadTicker($("tickerInput").value);
  });
  document.querySelectorAll("[data-quick]").forEach((btn) => btn.addEventListener("click", () => {
    $("tickerInput").value = btn.dataset.quick;
    loadTicker(btn.dataset.quick);
  }));
  document.querySelectorAll(".tabs button").forEach((btn) => btn.addEventListener("click", () => setTab(btn.dataset.tab)));
  $("agentForm").addEventListener("submit", (event) => {
    event.preventDefault();
    runAgentQuestion();
  });
  $("agentStop").addEventListener("click", () => agentAbort?.abort());
  renderAgentHistory();
  $("settingsBtn").addEventListener("click", () => {
    if (typeof chrome !== "undefined" && chrome?.runtime?.openOptionsPage) chrome.runtime.openOptionsPage();
    else window.open("options.html", "_blank");
  });
  $("panel-fundamentals").innerHTML = `<div class="skeleton">Load a ticker to see fundamentals, returns, valuation, peers and your portfolio.</div>`;
  $("panel-returns").innerHTML = `<div class="skeleton">Load a ticker to see yearly and monthly returns.</div>`;
  $("panel-valuation").innerHTML = `<div class="skeleton">Load a ticker to run the adjustable DCF.</div>`;
  $("panel-peers").innerHTML = `<div class="skeleton">Load a ticker to compare curated peers.</div>`;
  $("panel-report").innerHTML = `<div class="skeleton">Load a ticker to generate a validated local-LLM research report.</div>`;
  $("panel-news").innerHTML = `<div class="skeleton">Load a ticker to see its 8-K events and company headlines.</div>`;
  refreshPortfolio();
  const params = new URLSearchParams(window.location.search);
  const fromUrl = params.get("ticker");
  let pendingQuestion = null;
  try {
    if (typeof chrome !== "undefined" && chrome?.storage?.local) {
      const stored = await chrome.storage.local.get("el:pendingScan");
      const pending = stored?.["el:pendingScan"];
      if (pending?.question) {
        pendingQuestion = pending.question;
        await chrome.storage.local.remove("el:pendingScan");
      }
    }
  } catch { /* the dashboard still works without a pending question */ }
  const tabParam = params.get("tab");
  const initialTab = pendingQuestion ? "agent" : (["fundamentals", "returns", "valuation", "peers", "report", "news", "agent"].includes(tabParam) ? tabParam : null);
  if (initialTab) setTab(initialTab);
  if (pendingQuestion && $("agentQuestion")) $("agentQuestion").value = pendingQuestion;
  if (fromUrl) { $("tickerInput").value = fromUrl; loadTicker(fromUrl); }
}
init();

