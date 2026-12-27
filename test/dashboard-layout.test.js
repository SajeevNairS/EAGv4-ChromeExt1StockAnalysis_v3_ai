import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const html = read("../src/ui/dashboard.html");
const js = read("../src/ui/dashboard.js");

test("report survives tab switches; only loading another stock resets it", () => {
  const renderReport = js.slice(js.indexOf("async function renderReport()"), js.indexOf("function showGenerateAgain"));
  // Re-clicking the Report tab must not wipe a streaming/finished view.
  assert.match(renderReport, /if \(reportView\?\.ticker === state\.ticker && reportView\.fingerprint === factSheet\.fingerprint\) return;/);
  assert.match(renderReport, /getReportEntry\(state\.ticker, factSheet\.fingerprint\)/);
  assert.match(renderReport, /14-day history/);
  assert.match(renderReport, /showRetainedReport\(panel, factSheet, found\)/);
  // Generate always tries the model first; on failure it falls back to the
  // latest retained report instead of showing nothing.
  const generate = js.slice(js.indexOf("async function generateReportForTicker("), js.indexOf("// ---------- Peers tab"));
  assert.match(generate, /const retained = await getReportEntry\(state\.ticker, factSheet\.fingerprint\);/);
  assert.match(generate, /Showing the latest retained report for this fact sheet instead/);
  const loadTicker = js.slice(js.indexOf("async function loadTicker("), js.indexOf("function lastCloseChange()"));
  assert.match(loadTicker, /reportAbort\?\.abort\(\)/);
  assert.match(loadTicker, /reportView = null/);
  // A second click must not abort a generation already streaming.
  assert.match(js, /reportView\?\.phase === "streaming"/);
});

test("portfolio is not a tab", () => {
  assert.equal(html.includes('data-tab="portfolio"'), false);
  assert.equal(html.includes('id="portfolioCount"'), false);
  assert.equal(js.includes("updatePortfolioCount"), false);
  const setTab = js.slice(js.indexOf("function setTab"), js.indexOf("async function init"));
  assert.equal(setTab.includes('"portfolio"'), false, "setTab must not toggle or refresh the portfolio panel");
});

test("portfolio panel sits under the tabs in the left column, always visible", () => {
  const panelIdx = html.indexOf('id="panel-portfolio"');
  assert.notEqual(panelIdx, -1);
  assert.equal(html.indexOf('id="panel-portfolio"', panelIdx + 1), -1, "exactly one portfolio panel");
  assert.ok(panelIdx > html.indexOf('class="layout"'), "inside the layout");
  assert.ok(panelIdx > html.indexOf("</main>"), "outside <main>, so tab switching never hides it");
  assert.ok(panelIdx < html.indexOf('id="watchlistSidebar"'), "left column, before the watchlist pane");
  // It still renders on page load.
  assert.match(js, /refreshPortfolio\(\)/);
});

test("watchlist pane is a fixed right rail, top bar to viewport bottom", () => {
  const css = read("../src/ui/dashboard.css");
  assert.match(css, /--topbar-h:72px/);
  assert.match(css, /\.topbar\{[^}]*height:var\(--topbar-h\)/);
  const sidebarRule = css.match(/\.watchlist-sidebar\{[^}]*\}/)?.[0] ?? "";
  assert.ok(sidebarRule.includes("position:fixed"));
  assert.ok(sidebarRule.includes("top:var(--topbar-h)"));
  assert.ok(sidebarRule.includes("bottom:1.5rem"));
  assert.ok(sidebarRule.includes("width:320px"));
  assert.ok(sidebarRule.includes("overflow-y:auto"));
  // Content reserves room for the rail so the pane never covers it.
  assert.match(css, /\.page\{[^}]*padding-right:23rem/);
  // On small screens the rail flows inline instead of pinning.
  assert.match(css, /@media \(max-width:980px\)\{[^}]*\.page\{[^}]*padding-right:1\.5rem[^}]*\}[^}]*\.watchlist-sidebar\{[^}]*position:static/);
});

test("market movers live in the rail under the watchlist", () => {
  const sidebarIdx = html.indexOf('id="watchlistSidebar"');
  const moversIdx = html.indexOf('id="moversGainers"');
  assert.ok(sidebarIdx !== -1 && moversIdx > sidebarIdx, "movers inside the watchlist pane");
  assert.ok(html.indexOf('id="moversLosers"') > moversIdx);
  assert.ok(html.indexOf('id="moversActive"') > html.indexOf('id="moversLosers"'));
  assert.ok(html.indexOf('id="moversRefreshBtn"') > sidebarIdx);
  // Loaded on startup and refreshed without the price cache.
  assert.match(js, /renderMovers\(\);/);
  assert.match(js, /renderMovers\(\{ refresh: true \}\)/);
  assert.match(js, /async function renderMovers/);
});


test("news is an always-visible left pane, not a tab", () => {
  // No tab button and no tab panel: the pane is always visible instead.
  assert.equal(html.includes('data-tab="news"'), false);
  assert.equal(html.includes('<section id="panel-news"'), false);
  const paneIdx = html.indexOf('id="newsPane"');
  assert.notEqual(paneIdx, -1, "left news pane exists");
  assert.ok(html.indexOf('id="panel-news"', paneIdx) > paneIdx, "render target lives inside the pane");
  assert.ok(paneIdx < html.indexOf('id="panel-portfolio"'), "left pane precedes the main column");
  assert.ok(paneIdx < html.indexOf('id="watchlistSidebar"'), "left pane precedes the watchlist rail");
  // Fixed like the right rail: top bar to viewport bottom, own scroll.
  const css = read("../src/ui/dashboard.css");
  // The media-query rule precedes the main one in the file; pick the fixed one.
  const paneRule = [...css.matchAll(/\.news-pane\{[^}]*\}/g)].map((m) => m[0]).find((r) => r.includes("position:fixed")) ?? "";
  assert.ok(paneRule.includes("position:fixed"));
  assert.ok(paneRule.includes("top:var(--topbar-h)"));
  assert.ok(paneRule.includes("left:1.5rem"));
  assert.ok(paneRule.includes("bottom:1.5rem"));
  assert.ok(paneRule.includes("width:320px"));
  assert.ok(paneRule.includes("overflow-y:auto"));
  // Content reserves room for the pane so it never covers it.
  assert.match(css, /\.page\{[^}]*padding-left:23rem/);
  // On small screens the pane flows inline instead of pinning.
  assert.match(css, /@media \(max-width:980px\)\{[^}]*\.page\{[^}]*padding-left:1\.5rem[^}]*\}[\s\S]*?\.news-pane\{[^}]*position:static/);
  // Loads with the ticker (not on tab click); a failed load resets the pane.
  const setTab = js.slice(js.indexOf("function setTab"), js.indexOf("async function init"));
  assert.equal(setTab.includes('"news"'), false, "setTab must not toggle or refresh the news pane");
  const loadTicker = js.slice(js.indexOf("async function loadTicker("), js.indexOf("function lastCloseChange()"));
  assert.match(loadTicker, /state\.newsLoadedFor = null;/);
  assert.match(loadTicker, /resetNewsPane\(\);/);
  assert.match(loadTicker, /void renderNews\(\);/);
  assert.match(js, /async function renderNews\(\)/);
  assert.match(js, /fetchEightKEvents\(ticker\)/);
  assert.match(js, /fetchNews\(ticker, \{ companyName: state\.company\.name/);
  assert.match(js, /function resetNewsPane\(\)/);
});

test("tab bar and panels are hidden until a ticker loads", () => {
  assert.match(html, /<nav id="tabsNav" class="tabs hidden"/);
  assert.match(html, /<main id="mainPanels" class="hidden">/);
  // Shown as soon as a load is attempted, hidden again on failure / startup.
  assert.match(js, /function setAnalysisVisible\(visible\)/);
  assert.match(js, /state\.ticker = ticker; state\.peersLoadedFor = null;/);
  // Loading a ticker shows the tabs — and resets the Report tab (above).
  assert.match(js, /reportView = null;\s*\n\s*setAnalysisVisible\(true\);/);
  assert.equal((js.match(/setAnalysisVisible\(false\)/g) ?? []).length, 2, "init + load failure");
});
