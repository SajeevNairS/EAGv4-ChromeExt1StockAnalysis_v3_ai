// src/lib/price-chart.js — price-history line chart as an inline SVG string.
// Pure (no DOM) so the axes are unit-testable. The source data is daily bars
// (Stooq i=d / Yahoo interval=1d), so the x axis shows dates — there are no
// intraday timestamps in the data to display.
import { formatDate, formatMoney } from "./format.js";

const W = 760, H = 260, PAD_L = 64, PAD_R = 16, PAD_T = 16, PAD_B = 46;
const Y_TICKS = 5;
const X_TICKS = 6;

// Plot area in viewBox coordinates — the dashboard uses this to map a
// pointer position (client px) back onto the chart and to confine the
// hover hit-area to the plot itself.
export const PRICE_CHART_PLOT = {
  width: W, height: H,
  left: PAD_L, top: PAD_T, right: W - PAD_R, bottom: PAD_T + (H - PAD_T - PAD_B),
};

// Round a raw step to a human-friendly 1 / 2 / 2.5 / 5 / 10 × 10ⁿ.
function niceStep(raw) {
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const magnitude = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / magnitude;
  const step = norm <= 1 ? 1 : norm <= 1.5 ? 1.5 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return step * magnitude;
}

function computeChart(candles) {
  const sorted = [...(Array.isArray(candles) ? candles : [])]
    .filter((c) => c && typeof c.date === "string" && Number.isFinite(c.close))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  if (sorted.length < 2) return null;

  const step = Math.max(1, Math.floor(sorted.length / 140));
  const pts = sorted.filter((_, i) => i % step === 0);
  if (pts.length < 2) pts.push(sorted[sorted.length - 1]);

  // Pad the y range a little so the line never touches the axis lines;
  // a flat series still gets a non-degenerate range.
  let min = Math.min(...pts.map((c) => c.close)) * 0.995;
  let max = Math.max(...pts.map((c) => c.close)) * 1.005;
  if (!(max > min)) { min -= 1; max += 1; }
  const decimals = max - min >= 100 ? 0 : 2;

  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;
  const x = (i) => PAD_L + (i / Math.max(1, pts.length - 1)) * plotW;
  const y = (v) => PAD_T + (1 - (v - min) / (max - min)) * plotH;
  const baseY = PAD_T + plotH;
  return { sorted, pts, min, max, decimals, plotW, plotH, x, y, baseY };
}

export function priceChart(candles) {
  const chart = computeChart(candles);
  if (!chart) return `<p class="muted">No price history.</p>`;
  const { sorted, pts, min, max, decimals, plotW, plotH, x, y, baseY } = chart;

  const path = pts.map((c, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(c.close).toFixed(1)}`).join(" ");
  const area = `${path} L${x(pts.length - 1).toFixed(1)},${baseY} L${x(0).toFixed(1)},${baseY} Z`;

  // Y ticks: nice, round dollar values spanning the plot, plus a top tick
  // at or above max so the highest label is inside the frame.
  const tickStep = niceStep((max - min) / (Y_TICKS - 1));
  const yTicks = [];
  // Start at floor(min/step) so a tick sits at or below the data low,
  // not exactly on it.
  for (let v = Math.floor(min / tickStep) * tickStep; v <= max + 1e-9; v += tickStep) yTicks.push(v);
  if (yTicks.length === 0) yTicks.push(min, max);
  const yAxis = yTicks.map((v) => `
    <line class="gridline" x1="${PAD_L}" x2="${W - PAD_R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" />
    <line class="tick" x1="${PAD_L - 5}" x2="${PAD_L}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" />
    <text x="${PAD_L - 8}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" class="axis-label">${formatMoney(v, decimals)}</text>`).join("");

  // X ticks: up to X_TICKS evenly spaced dates, first/last anchored so
  // neither label runs off the edge of the viewBox.
  const xIndices = [];
  for (let k = 0; k < X_TICKS; k += 1) {
    const idx = Math.round((k * (pts.length - 1)) / (X_TICKS - 1));
    if (xIndices[xIndices.length - 1] !== idx) xIndices.push(idx);
  }
  const xAxis = xIndices.map((idx) => {
    const anchor = idx === 0 ? "start" : idx === pts.length - 1 ? "end" : "middle";
    return `
    <line class="gridline" x1="${x(idx).toFixed(1)}" x2="${x(idx).toFixed(1)}" y1="${PAD_T}" y2="${baseY}" />
    <line class="tick" x1="${x(idx).toFixed(1)}" x2="${x(idx).toFixed(1)}" y1="${baseY}" y2="${baseY + 5}" />
    <text x="${x(idx).toFixed(1)}" y="${baseY + 20}" text-anchor="${anchor}" class="axis-label">${formatDate(pts[idx].date)}</text>`;
  }).join("");

  const last = pts[pts.length - 1];
  return `<svg class="price-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Price history, ${formatDate(sorted[0].date)} to ${formatDate(sorted[sorted.length - 1].date)}">
    ${yAxis}${xAxis}
    <line class="axis-line" x1="${PAD_L}" x2="${W - PAD_R}" y1="${baseY}" y2="${baseY}" />
    <line class="axis-line" x1="${PAD_L}" x2="${PAD_L}" y1="${PAD_T}" y2="${baseY}" />
    <path d="${area}" fill="rgba(13,148,136,.12)" />
    <path d="${path}" fill="none" stroke="#0d9488" stroke-width="2.5" />
    <circle cx="${x(pts.length - 1).toFixed(1)}" cy="${y(last.close).toFixed(1)}" r="4" fill="#0d9488" stroke="#fff" stroke-width="2">
      <title>${formatDate(last.date)} — ${formatMoney(last.close)}</title>
    </circle>
    <text x="14" y="${PAD_T + plotH / 2}" text-anchor="middle" class="axis-title" transform="rotate(-90 14 ${PAD_T + plotH / 2})">Close (USD)</text>
    <text x="${PAD_L + plotW / 2}" y="${H - 6}" text-anchor="middle" class="axis-title">Date</text>
    <line class="hover-line" x1="${PAD_L}" x2="${PAD_L}" y1="${PAD_T}" y2="${baseY}" opacity="0" />
    <circle class="hover-dot" cx="${PAD_L}" cy="${PAD_T}" r="4.5" opacity="0" />
    <rect class="hit-area" x="${PAD_L}" y="${PAD_T}" width="${plotW}" height="${plotH}" />
  </svg>`;
}

// The plotted points in viewBox coordinates — the same downsampled series
// the SVG draws. The dashboard uses these to snap a pointer position to
// the nearest bar for the hover readout. Empty when there is no chart.
export function priceChartPoints(candles) {
  const chart = computeChart(candles);
  if (!chart) return [];
  return chart.pts.map((candle, i) => ({
    x: chart.x(i), y: chart.y(candle.close),
    date: candle.date, close: candle.close,
    open: candle.open, high: candle.high, low: candle.low, volume: candle.volume,
  }));
}

// Nearest plotted point to a viewBox x coordinate (clamped to the ends).
// Points are x-sorted, so a linear scan over ~140 points is cheap.
export function nearestPricePoint(points, svgX) {
  if (!Array.isArray(points) || points.length === 0 || !Number.isFinite(svgX)) return null;
  let best = points[0];
  let bestDist = Math.abs(best.x - svgX);
  for (let i = 1; i < points.length; i += 1) {
    const dist = Math.abs(points[i].x - svgX);
    if (dist < bestDist) { best = points[i]; bestDist = dist; }
  }
  return best;
}
