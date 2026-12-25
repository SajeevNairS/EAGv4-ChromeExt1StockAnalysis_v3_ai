import { test } from "node:test";
import assert from "node:assert/strict";
import { priceChart, priceChartPoints, nearestPricePoint, PRICE_CHART_PLOT } from "../src/lib/price-chart.js";

const candles = [
  { date: "2024-01-02", close: 100 },
  { date: "2024-02-01", close: 110 },
  { date: "2024-03-01", close: 105 },
  { date: "2024-04-01", close: 120 },
  { date: "2024-05-01", close: 115 },
  { date: "2024-06-01", close: 130 },
];

test("fewer than two candles shows no-price placeholder", () => {
  assert.match(priceChart([]), /No price history/);
  assert.match(priceChart([{ date: "2024-01-02", close: 100 }]), /No price history/);
  assert.match(priceChart(null), /No price history/);
});

test("draws both axes, gridlines, tick marks and axis titles", () => {
  const svg = priceChart(candles);
  assert.match(svg, /<svg/);
  assert.match(svg, /class="axis-line"/); // X and Y axis lines
  assert.match(svg, /class="gridline"/);
  assert.match(svg, /class="tick"/);
  assert.match(svg, />Date<\/text>/); // x-axis title
  assert.match(svg, />Close \(USD\)<\/text>/); // y-axis title
});

test("Y axis has multiple dollar tick labels spanning the range", () => {
  const svg = priceChart(candles);
  const dollarLabels = [...svg.matchAll(/class="axis-label">(\$[-\d,.]+)/g)].map((m) => m[1]);
  assert.ok(dollarLabels.length >= 4, `expected >= 4 dollar ticks, got ${dollarLabels.join(", ")}`);
  assert.ok(dollarLabels.every((l) => l.startsWith("$")));
  // Ticks must bracket the data (below the low, at/above the high).
  const values = dollarLabels.map((l) => parseFloat(l.replace(/[$,]/g, "")));
  assert.ok(Math.min(...values) < 100, "lowest tick below first close");
  assert.ok(Math.max(...values) >= 130, "highest tick at or above last close");
});

test("X axis shows multiple dates, first and last included", () => {
  const svg = priceChart(candles);
  assert.match(svg, /Jan 2, 2024/);
  assert.match(svg, /Jun 1, 2024/);
  const dateLabels = [...svg.matchAll(/class="axis-label">([A-Z][a-z]{2} \d{1,2}, \d{4})</g)];
  assert.ok(dateLabels.length >= 3, `expected >= 3 date ticks, got ${dateLabels.length}`);
});

test("unsorted input is sorted before ticking", () => {
  const svg = priceChart([...candles].reverse());
  assert.ok(svg.indexOf("Jan 2, 2024") < svg.indexOf("Jun 1, 2024"));
});

test("flat series produces no NaN/Infinity and still draws axes", () => {
  const flat = candles.map((c) => ({ ...c, close: 50 }));
  const svg = priceChart(flat);
  assert.doesNotMatch(svg, /NaN|Infinity/);
  assert.match(svg, /class="axis-line"/);
});

test("svg carries the hover crosshair, dot and plot hit-area", () => {
  const svg = priceChart(candles);
  assert.match(svg, /class="price-chart"/);
  assert.match(svg, /class="hover-line"/);
  assert.match(svg, /class="hover-dot"/);
  assert.match(svg, /class="hit-area" x="64" y="16"/); // PAD_L / PAD_T
  assert.ok(PRICE_CHART_PLOT.left === 64 && PRICE_CHART_PLOT.top === 16);
});

test("priceChartPoints returns the plotted points in viewBox coordinates", () => {
  const points = priceChartPoints(candles);
  assert.equal(points.length, candles.length);
  assert.equal(points[0].date, "2024-01-02");
  assert.equal(points[points.length - 1].date, "2024-06-01");
  assert.ok(points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
  for (let i = 1; i < points.length; i += 1) assert.ok(points[i].x > points[i - 1].x, "x increases with time");
  // Higher close plots higher up (smaller y).
  assert.ok(points.find((p) => p.close === 130).y < points.find((p) => p.close === 100).y);
  assert.equal(points.find((p) => p.date === "2024-02-01").close, 110);
  assert.deepEqual(priceChartPoints([]), []);
  assert.deepEqual(priceChartPoints([{ date: "2024-01-02", close: 100 }]), []);
});

test("priceChartPoints on a flat series shares one y, no NaN", () => {
  const points = priceChartPoints(candles.map((c) => ({ ...c, close: 50 })));
  assert.ok(points.length > 1);
  assert.ok(points.every((p) => p.y === points[0].y && Number.isFinite(p.y)));
});

test("nearestPricePoint snaps to the closest bar and clamps at the ends", () => {
  const points = priceChartPoints(candles);
  assert.equal(nearestPricePoint(points, 0).date, "2024-01-02");
  assert.equal(nearestPricePoint(points, PRICE_CHART_PLOT.width + 100).date, "2024-06-01");
  const feb = points[1];
  assert.equal(nearestPricePoint(points, feb.x + 1).date, "2024-02-01");
  assert.equal(nearestPricePoint(points, (points[0].x + feb.x) / 2).date, "2024-01-02"); // tie keeps the earlier bar
  assert.equal(nearestPricePoint([], 100), null);
  assert.equal(nearestPricePoint(points, NaN), null);
  assert.equal(nearestPricePoint(null, 100), null);
});

test("non-finite closes are dropped, not plotted as zero", () => {
  const svg = priceChart([...candles, { date: "2024-07-01", close: null }, { date: "2024-08-01", close: NaN }]);
  assert.doesNotMatch(svg, /Jul 1, 2024|Aug 1, 2024/);
  assert.match(svg, /Jun 1, 2024/);
});
