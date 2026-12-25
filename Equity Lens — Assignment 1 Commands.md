# Assignment 1 — Agent Command Sequence

Build commands C01–C25. No AI in this tier. The output is a working dashboard, a valuation calculator, a portfolio that tracks what you own, a watchlist, and market movers.

> **As built (manifest version still 1.1.0).** C01–C14 are the original build sequence. C15 (Stooq proof-of-work challenge), C16 (Yahoo Finance chart fallback), and C17 (Health `0/6` fix) were added when live testing exposed problems the unit tests could not — Stooq blocks automated clients with a challenge page or HTTP 403, and `healthScore()` was being fed the wrong data shape. A second wave landed in commit `4499be3`: C18 price-only ETFs, C19 price chart, C20 batched loading, C21 watchlist, C22 market movers, C23 CSV imports. The newest commands, C24 (shared price gate) and C25 (cache cap-check throttle), are **uncommitted** in the working tree. `node --test` passes **222 tests** across **25 test files**. The project **is a git repository** (`main`), so the `git commit` checkpoints below are history, not intentions — `4499be3` is the second-wave commit; commit C24/C25 separately. Where a command below describes behaviour the code has since grown past (e.g. "three host permissions", "QUOTE_BATCH_SIZE 5"), the correction is noted inline.

Open a fresh session and paste the bootstrap first.

---

## Bootstrap — paste first

```
You are building a Chrome extension called Equity Lens from scratch. Manifest V3, vanilla JavaScript, ES modules, no build step, no npm dependencies, no framework, no TypeScript, no chart library.

What it does: given a stock ticker, it shows company fundamentals from SEC XBRL data, return history and seasonality from daily prices, technical indicators, an adjustable discounted cash flow valuation, peer comparison, and a portfolio the user maintains by hand. Around that core: a watchlist (right rail, sparklines, CSV import) and market movers (top gainers/losers/most-active from a 45-ticker universe), plus CSV imports for the watchlist and portfolio. Tickers absent from the SEC ticker list (index ETFs such as SPYM) load price-only — prices, returns and technicals work; SEC/valuation parts are marked unavailable, and a symbol is declared invalid only after both price sources fail.

Data sources:
- Stooq daily prices: https://stooq.com/q/d/l/?s=aapl.us&i=d returns CSV with header Date,Open,High,Low,Close,Volume — but automated clients now often get a proof-of-work challenge page or an HTTP 403 instead (handled in C15).
- Yahoo Finance chart API (price fallback only, added in C16): https://query2.finance.yahoo.com/v8/finance/chart/AAPL?range=10y&interval=1d — unauthenticated daily JSON, the JavaScript equivalent of Python's yfinance.
- SEC ticker map: https://www.sec.gov/files/company_tickers.json
- SEC submissions: https://data.sec.gov/submissions/CIK0000320193.json
- SEC XBRL concept: https://data.sec.gov/api/xbrl/companyconcept/CIK0000320193/us-gaap/NetIncomeLoss.json
US tickers on Stooq are lowercase plus .us. CIKs are zero-padded to ten digits in every SEC URL.

Conventions, binding for the whole session:
1. src/lib/* must never reference chrome, window, fetch or document. Pure modules, importable by Node.
2. Zero dependencies. No npm install, ever.
3. src/sources/* is the only place that performs network calls.
4. No content script and no activeTab in this project. Five host permissions: stooq.com, www.sec.gov, data.sec.gov, query1 and query2.finance.yahoo.com (the Yahoo hosts were added with C16).
5. Tests run with `node --test test/`. No framework, no jsdom. Inject dependencies rather than mocking modules.
6. Every file you produce is complete. Never emit "... unchanged ...".
7. No module may return NaN or Infinity. Guard every division and return an unavailable result instead.
8. Missing data is never rendered as zero. It renders as unavailable, with the reason.
9. Use const and let, never var. async/await, never callbacks. Never throw from a parsing or calculation function; return a typed failure.
10. Do not add features that were not requested.
11. Every network price load goes through the shared price gate in price-source.js (max 3 concurrent, starts paced ≥200 ms apart, in-flight dedupe per symbol). Panels batch quote loads with mapBatched at QUOTE_BATCH_SIZE = 3 and repaint progressively via onSettled; cache hits bypass the gate.
12. Absent from the SEC ticker list is not a bad symbol: lookupTicker returns a price-only company (cik: null, priceOnly: true); try prices before failing a load.

There is no AI, no model, and no language model anywhere in this project. Do not add one.

Confirm with exactly: "Ready. Conventions loaded."
```

---

### C01 — Preflight: can the extension reach the data

```
Build a minimal extension that reports whether the three data endpoints are reachable from inside the extension. This runs before anything else because browser CORS decides it and a terminal cannot tell us.

Files to create: manifest.json, src/background/service-worker.js, icons/ (three placeholder PNGs you generate as valid 16, 32 and 128 pixel images)

manifest.json: manifest_version 3, name "Equity Lens", version "0.1.0" (now 1.1.0 — see C16), permissions ["storage"], host_permissions ["https://stooq.com/*", "https://www.sec.gov/*", "https://data.sec.gov/*"] (query1/query2.finance.yahoo.com added later in C16), background service_worker "src/background/service-worker.js" with type module, action with default_popup "src/ui/popup.html" (added in C14).

service-worker.js: on install and on a message of type "preflight", run three probes and log one line:
PREFLIGHT: stooq=<ok|fail> tickers=<ok|fail> concept=<ok|fail>
Probe 1: fetch https://stooq.com/q/d/l/?s=aapl.us&i=d and check the response text starts with "Date," — OR, as built, contains "/__verify", because Stooq's proof-of-work challenge page (HTTP 200 or 403) also proves reachability; price-source.js solves it when it appears (C15). Only a body with neither counts as fail.
Probe 2: fetch https://www.sec.gov/files/company_tickers.json and check the parsed result has a "0" key.
Probe 3: fetch https://data.sec.gov/api/xbrl/companyconcept/CIK0000320193/us-gaap/NetIncomeLoss.json and check the parsed object has entities and cik.
Each probe catches its own error and logs the error message beside the failure. Send the summary with chrome.runtime.sendMessage as { type: "preflight-result", stooq, tickers, concept, detail }.

Acceptance: load unpacked, open the service worker console, click reload on the extension. Exactly one PREFLIGHT line appears. Tell me the line you see before we continue.
Reply with all files complete.
```

◆ **Stop and report the PREFLIGHT line.** If all three are ok, continue. If `concept` fails but `tickers` succeeds, we adapt the fundamentals path. If `stooq` fails, stop and tell me.

### C02 — Price source and CSV parsing

```
Build the price data layer.

Files: src/lib/csv.js, src/sources/cache.js, src/sources/price-source.js, test/csv.test.js

src/lib/csv.js exports parseStooqCsv(text) -> { ok: true, candles } or { ok: false, reason }.
Candle shape: { date: "YYYY-MM-DD", open, high, low, close, volume } with numbers parsed as floats.
Reasons: "empty" for blank input, "bad_header" when the first line is not the expected header, "no_rows" when there are no data rows. Skip any row with a non-numeric close rather than failing the whole parse. Sort ascending by date.

src/sources/cache.js exports getCached(key), setCached(key, value, ttlMs), clearCache(), cacheStats(). Backed by chrome.storage.local. Store { value, expiresAt }. getCached returns null when missing or expired and deletes the expired entry.

src/sources/price-source.js exports fetchPrices(symbol, { useCache = true, fetchFn, storage, sleep } = {}) -> { ok: true, candles, from_cache, source: "stooq" | "yahoo" } or { ok: false, reason, detail }.
Lowercase the symbol and append ".us" when the symbol has no dot in it. Cache key "el:px:" + uppercase symbol with 6 hour TTL. On a network or parse failure return the reason and the error detail. As built, this command grew into the resilience chain in C15/C16: Stooq with one transient retry plus up to two proof-of-work challenge rounds, then the Yahoo chart fallback (cached separately under "el:yx:"), with the combined failure naming both sources.

test/csv.test.js: at least 14 assertions covering a valid three-row CSV, the header being validated, an empty string, a wrong header, a header with no rows, a row with a non-numeric close being skipped, dates sorted ascending, and numeric types being numbers not strings.

Acceptance: `node --test test/csv.test.js` passes.
Reply with all four complete files.
```

### C03 — SEC sources

```
Build the SEC data layer: ticker map, submissions, and one XBRL concept.

Files: src/sources/sec-source.js and test/sec-source.test.js

Exports:
- fetchTickerMap() -> { ok: true, map } where map is an object keyed by uppercase ticker with { cik, name }. Source https://www.sec.gov/files/company_tickers.json which is an object of objects each with cik_str, ticker, title. Zero-pad cik to 10 digits as a string. Cache "el:tickmap" for 24 hours.
- fetchSubmissions(cik) -> { ok: true, data } where data is { name, sic, sicDescription, fiscalYearEnd, filings } and filings is an array of { accessionNumber, filingDate, form, primaryDocument, items } from the recent arrays, zipped index-wise. Cache "el:sub:" + cik for 12 hours.
- fetchConcept(cik, tag) -> { ok: true, entries } where entries are the USD unit entries from the concept response, each { start, end, val, fy, fp, form, filed, accn }. Cache "el:con:" + cik + ":" + tag for 24 hours. A 404 returns { ok: true, entries: [] } because a missing tag is normal, not an error.
Every function returns { ok: false, reason, detail } on network failure. Never throw.

All requests send the header "User-Agent" set to "EquityLens/0.1 (educational project)" — SEC requires an identifying user agent and rejects requests without one.

test/sec-source.test.js uses injected fetch behaviour through a fake global passed in as a dependency, covering: a successful ticker map with zero-padded CIK, a 404 concept returning empty entries, a network error returning ok false with the reason, and the cache being hit on a second call.

Acceptance: `node --test test/sec-source.test.js` passes.
Reply with both complete files.
```

◆ **Checkpoint** — `git commit -m "feat: data sources"`.

### C04 — The XBRL tag fallback chain

```
Build the fundamentals fetch layer with the tag fallback chain. This is the most important module in the project.

Files: src/sources/fundamentals.js, src/lib/series.js, test/series.test.js, test/fundamentals.test.js

src/lib/series.js exports:
- annualEntries(entries) -> entries filtered to annual periods, meaning fp is "FY" or the period spans roughly a year, deduplicated by fy taking the entry with the later filed date, sorted by fy ascending.
- latestFor(entries, fy) -> the entry for that fiscal year or null.
- rangeFor(entries, fromFy, toFy) -> entries within the range inclusive.

src/sources/fundamentals.js exports METRIC_TAGS exactly as specified:
revenue: ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet"]
net_income: ["NetIncomeLoss"]
operating_income: ["OperatingIncomeLoss"]
eps_diluted: ["EarningsPerShareDiluted", "EarningsPerShareBasicAndDiluted"]
operating_cash_flow: ["NetCashProvidedByUsedInOperatingActivities"]
capex: ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"]
cash: ["CashAndCashEquivalentsAtCarryingValue"]
debt: ["LongTermDebtNoncurrent", "LongTermDebt"]
equity: ["StockholdersEquity"]
shares: ["WeightedAverageNumberOfDilutedSharesOutstanding", "CommonStockSharesOutstanding"]

And export fetchMetric(cik, metricKey, deps) -> { metric, available, tag, series, tried } where series is the annual entries, tag is which tag supplied data, and tried is every tag attempted.

Rule that must be implemented exactly: iterate the chain in order; a tag counts as a hit only when its annual entries are non-empty. The first hit wins and the loop stops. If none hit, available is false, series is empty and tried lists every tag. Never fall back to a partial or zero value. A failed fetch for one tag counts as a miss — try the next tag.

And export assembleFundamentals(cik, deps) -> { ok: true, metrics, latestFy } fetching fetchMetric for all ten metrics in parallel (latestFy is the max fiscal year across available series, or null).

test/series.test.js: at least 10 assertions including a duplicate fiscal year resolving to the later filed date, a quarterly entry being excluded, and sorting.

test/fundamentals.test.js: at least 16 assertions using fake concept responses, including the first tag hit winning, the second tag winning when the first returns empty, all tags missing producing available false with a full tried list, and no zero values ever appearing for a missing metric.

Acceptance: both test files pass.
Reply with all four complete files.
```

### C05 — Derived metrics

```
Build the derived metrics layer.

Files: src/lib/metrics.js and test/metrics.test.js

Exports computeMetrics(fundamentals) -> { metrics, latestFy } where metrics is an object keyed by metric name, each { value, available, reason }.
Compute: revenue_growth_yoy, revenue_cagr_3y, net_margin, operating_margin, operating_margin_change_pp, eps_diluted, eps_growth_yoy, free_cash_flow, fcf_margin, net_debt, debt_to_equity, and the raw series needed for charts (revenue_series, net_income_series, operating_margin_series, eps_series) as arrays of { fy, value }.
Growth is current versus prior year as a percent. CAGR over three years is (latest/threeYearsAgo)^(1/3) - 1 as a percent, requiring both values positive. Empty or zero denominators produce available false with a reason naming the missing input, never Infinity.
Also export healthScore(input) returning { score, total, label, criteria } with exactly the six criteria and thresholds from the spec: positive revenue growth, positive net margin, operating margin above 10 percent, positive free cash flow, debt to equity below 1, net margin improving. Label healthy at 5 or 6, mixed at 3 or 4, weak below 3. Each criterion carries { name, passed, threshold, actual }, with actual null (not 0) when the underlying metric is unavailable. As built (C17), healthScore lives here in metrics.js (re-exported from valuation.js), accepts computeMetrics() output, a bare computed dict, or raw SEC fundamentals — the raw shape is detected and run through computeMetrics() first, so feeding it raw fundamentals cannot produce a bogus 0/6.

test/metrics.test.js: at least 18 assertions including a normal set of figures, a zero prior-year revenue producing unavailable rather than Infinity, a negative free cash flow case, a health score of 6 for a strong company, a score of 2 for a weak one, and every criterion appearing with its threshold.

Acceptance: `node --test test/metrics.test.js` passes.
Reply with both complete files.
```

### C06 — Returns analytics

```
Build return calculations: daily, yearly, and the month-by-year matrix.

Files: src/lib/returns.js and test/returns.test.js

Exports:
- dailyReturns(candles) -> [{ date, pct }] close-to-close percent change, skipping the first candle.
- yearlyReturns(candles) -> [{ year, pct, firstDate, lastDate, firstClose, lastClose }] computed from the first and last close within each calendar year. (Takes candles, not daily returns.)
- monthlyMatrix(candles) -> { years: [2021, 2022], months: [1..12], cells: { "2021-1": pct | null } } using null for a month with no data AND for single-candle months (first == last would fake 0%). The heatmap consumes this directly.
- topMoves(returns, n) -> the n largest absolute moves, each { date, pct }.
Guard every division; a zero previous close produces a skipped entry rather than Infinity.

test/returns.test.js: at least 16 assertions including a simple three-day series with known percentages, a year boundary being respected, a missing month producing null rather than 0, topMoves ordering by absolute value with a negative beating a smaller positive, and a zero close being skipped.

Acceptance: `node --test test/returns.test.js` passes.
Reply with both complete files.
```

### C07 — Seasonality and cyclical analysis

```
Build seasonality analytics from price data only.

Files: src/lib/seasonality.js and test/seasonality.test.js

Exports:
- monthAverages(matrix) -> [{ month, meanPct, years, best, worst }] mean return per calendar month, only counting non-null cells, reporting how many years contributed.
- quarterAverages(returns) -> [{ quarter, meanPct, observations }] mean return per quarter from daily returns grouped by quarter.
- quarterlyRanking(returns) -> the same array sorted by meanPct descending with rank assigned.
- seasonalityNote(monthAverages) -> a plain sentence naming the strongest and weakest month and the number of years used, or a sentence stating there is not enough history when fewer than three years contribute.
Guard empty inputs. Never claim a pattern from fewer than three observations — the note function must say so explicitly.

test/seasonality.test.js: at least 14 assertions including a known two-year matrix, null cells being excluded from the mean, the year count being correct, the note naming the strongest month, and the insufficient-history message.

Acceptance: `node --test test/seasonality.test.js` passes.
Reply with both complete files.
```

### C08 — Technical indicators

```
Build technical calculations.

Files: src/lib/technicals.js and test/technicals.test.js

Exports:
- rsi(candles, period = 14) -> { available, value, series } using Wilder smoothing. Requires at least period + 1 candles; otherwise available false with a reason.
- movingAverage(candles, window) -> { available, value, above } for the latest simple moving average and whether the last close is above it.
- movingAverages(candles) -> { ma50, ma200 } using the function above.
- rangePosition(candles) -> { available, high, low, positionPct, weeks } using the last 252 candles for a 52-week range, reporting where the last close sits between low and high as a percent.
- momentumSummary(candles) -> { rsi, ma50, ma200, range, label, reasons } where label is one of "strong", "constructive", "neutral", "weak", "oversold" chosen by explicit thresholds, and reasons is an array of short strings naming each threshold that fired.
Guard a flat series where high equals low, producing available false rather than dividing by zero.

test/technicals.test.js: at least 18 assertions including a rising series producing RSI above 70, a falling series below 30, an insufficient series returning unavailable, a flat series not dividing by zero, price above the 50 day average, and the momentum label matching the thresholds.

Acceptance: `node --test test/technicals.test.js` passes.
Reply with both complete files.
```

◆ **Checkpoint** — `git commit -m "feat: returns, seasonality, technicals"`.

### C09 — The DCF model

```
Build the discounted cash flow model. Pure arithmetic, no data fetching.

Files: src/lib/dcf.js and test/dcf.test.js

Export runDCF(input) where input is { fcfBase, shares, netDebt, growthYears1to5, growthYears6to10, terminalGrowth, discountRate }.
Model: years 1 to 5 grow at growthYears1to5 as a decimal. Years 6 to 10 fade linearly from growthYears1to5 to growthYears6to10. Terminal value at year 11 by Gordon growth using terminalGrowth. Discount every year's cash flow and the terminal value at discountRate. Enterprise value is their sum. Equity value is enterprise value minus netDebt. Fair value per share divides by shares.
Return { ok: true, fairValue, enterpriseValue, equityValue, terminalValue, pvExplicit, pvTerminal, warnings, schedule } or { ok: false, reason } (schedule lists each year's growth/FCF/PV).
Reasons that must be refused rather than computed: "discount_rate_must_exceed_terminal_growth" when discountRate <= terminalGrowth, "shares_must_be_positive", "invalid_input" for any non-finite number. A negative or zero fcfBase produces a warning string but still computes.
Also export scenarioInputs(base, scenario) for "bear", "base", "bull" adjusting both growth inputs and terminalGrowth by the growth delta and the discount rate by its own delta, with the constants declared at the top of the module and exported as SCENARIO_ADJUSTMENTS (bear: -0.03 / +0.02, bull: +0.03 / -0.02) so a test can assert them.
Also export marginOfSafety(fairValue, price) -> { pct, available, label } where a positive pct means the price is below fair value, label "undervalued" above 20 percent, "fair" between -10 and 20, "overvalued" below -10.
Also export sensitivityMatrix(base, discountRates, growthRates) -> a two dimensional array (rows = discountRates, columns = growthRates) of { discountRate, growthRate, fairValue }, with null for cells that would be invalid.

test/dcf.test.js: at least 20 assertions including a hand-checked simple case with growth equal to terminal growth reducing to a single-stage model, the discount rate equal to terminal growth being refused with the exact reason, zero shares refused, a 5x5 matrix producing 25 cells, bear producing a lower fair value than bull, and margin of safety labels at the boundaries.

Acceptance: `node --test test/dcf.test.js` passes.
Reply with both complete files.
```

### C10 — Valuation label and peer comparison

```
Build the growth-versus-valuation classifier and peer comparison.

Files: src/lib/valuation.js, src/lib/peers.js, data/peers.json, test/valuation.test.js, test/peers.test.js

src/lib/valuation.js exports growthVsValuation({ priceCagr, epsCagr, revenueCagr }) -> { label, rule, available, reason }.
Labels: "undervalued", "fairly_valued", "overvalued", "catching_up". Decide by comparing price CAGR to earnings CAGR: price growth exceeding earnings growth by more than 10 percentage points is overvalued; earnings growth exceeding price growth by more than 10 points is catching_up; within 10 points either way is fairly_valued when both are positive; when price growth is negative while earnings grow, label undervalued. The rule string must state the two numbers and the threshold that produced the label, for example "price CAGR 24.1% exceeds EPS CAGR 9.3% by 14.8 points, above the 10 point threshold".
Return available false with a reason when either CAGR is unavailable.

src/lib/peers.js exports comparePeers(target, peerRows) -> { rows, available } where each row is { ticker, name, revenueGrowth, netMargin, operatingMargin, pe, peAvailable, isTarget } and missing values are null with the row still present.
src/lib/peers.js also exports relativePosition(target, rows, metricKey) returning "above median", "below median" or "at median" for one metric.

data/peers.json: curated peer sets for at least six well known tickers, for example {"AAPL": ["MSFT","GOOGL","AMZN"]}. Include a comment in the README that these are curated by hand, not discovered, and why.

test/valuation.test.js and test/peers.test.js: at least 18 assertions combined, including each of the four labels, the rule string containing both numbers, an unavailable CAGR, a peer row with a missing metric remaining in the output as null, and the median comparison.

Acceptance: both test files pass.
Reply with all five complete files.
```

### C11 — Portfolio

```
Build portfolio holdings and profit and loss.

Files: src/lib/portfolio.js, src/sources/portfolio-store.js, test/portfolio.test.js

src/lib/portfolio.js, all pure and returning new arrays rather than mutating:
- addHolding(holdings, { ticker, shares, costBasis }) -> { ok, holdings, error }. Reject a non-positive or non-finite shares or costBasis, reject an empty ticker, reject a duplicate ticker with the error "That ticker is already in your portfolio. Edit the existing holding instead."
- updateHolding(holdings, ticker, patch)
- removeHolding(holdings, ticker)
- holdingValue(holding, latestPrice) -> { marketValue, costValue, gain, gainPct, available } returning available false with a reason when latestPrice is missing or not a positive number.
- portfolioTotals(holdings, priceMap) -> { marketValue, costValue, gain, gainPct, missing: [tickers], rows } where holdings without a price are listed in missing and excluded from the totals, never counted as zero.

src/sources/portfolio-store.js: loadPortfolio(), savePortfolio(holdings) using chrome.storage.local under key "el:portfolio". Never sends holdings anywhere.

test/portfolio.test.js: at least 16 assertions including adding a valid holding, rejecting zero shares, rejecting a duplicate, updating shares, removing, a holding with no price being reported in missing, totals excluding the missing holding, and a gain percentage being correct.

Acceptance: `node --test test/portfolio.test.js` passes.
Reply with all three complete files.
```

### C12 — Dashboard UI, part one: fundamentals and returns

```
Build the dashboard shell with the Fundamentals and Returns tabs.

Files: src/ui/dashboard.html, src/ui/dashboard.css, src/ui/dashboard.js, src/sources/demo.js, data/fixtures/prices-AAPL.json, data/fixtures/prices-SPY.json, data/fixtures/facts-AAPL.json

Layout: a header with a ticker input and a Load button, a demo-mode badge, and a tab bar with Fundamentals, Returns, Valuation, Peers, Portfolio. Only the first two tabs are implemented in this command; the others render "Not implemented yet".

Fundamentals tab: a metric card grid showing revenue growth, net margin, operating margin, EPS, free cash flow, net debt and debt to equity. Each card shows the value, the fiscal year, or the text "Unavailable" with the tried tags in a title attribute when the metric is missing. Below it, a line chart of revenue and net income by fiscal year, drawn with inline SVG. Below that, the health score as a list of the six criteria with pass or fail and the actual value beside each threshold.

Returns tab: a yearly returns bar chart in SVG, colour coded positive green and negative red, and the monthly heatmap as a grid of year rows by twelve month columns, with null months rendered as an empty cell with a dash, not as zero. A legend states that grey means no data.

Requirement: every number goes through a formatter from src/lib/format.js. Create that module too with formatPct, formatMoney, formatDate, formatCompact. No NaN, Infinity, undefined or null may ever reach the DOM — a helper must convert those to a dash.

src/sources/demo.js: isDemoMode() reading the setting, and fixture loaders that return the same shapes the real sources return.

data/fixtures: AAPL daily prices for at least three years, SPY prices for the same window, and a small set of Apple XBRL concept responses covering the ten metrics. As built these are locally generated SAMPLE fixtures (each file header says so) — the live Stooq fetch was bot-blocked in the build sandbox, so realistic sample figures were generated instead of real extracts. Demo ships AAPL fundamentals and AAPL/SPY prices only; other tickers report no_demo_data.

Acceptance: manual. Load AAPL with the network available, both tabs render real data. Toggle demo mode, both tabs still render from fixtures.
Reply with all files complete.
```

### C13 — Dashboard UI, part two: valuation, peers, portfolio

```
Build the remaining three tabs.

Files to modify: src/ui/dashboard.js, src/ui/dashboard.html, src/ui/dashboard.css

Valuation tab: inputs for growth years 1 to 5, growth years 6 to 10, terminal growth, and discount rate, defaulting to sensible values, plus a shares and net debt field prefilled from fundamentals where available. A Run valuation button. Outputs: fair value per share, market price, and margin of safety with its label. A scenario table showing bear, base and bull fair values side by side. A 5x5 sensitivity matrix table of fair value across discount rate rows and growth rate columns, with the base cell highlighted. A warning line when free cash flow is negative or the discount rate is not above terminal growth — the latter must disable the button rather than compute.

Peers tab: a table from data/peers.json for the current ticker, columns revenue growth, net margin, operating margin, price to earnings, with the target row marked. Missing values render as a dash. A line under the table stating that the peer set is curated by hand rather than discovered.

Portfolio tab: a form to add a holding with ticker, shares and cost basis, a table of holdings with market value, cost, gain and gain percent, totals beneath, and a visible list of holdings whose price could not be fetched. Edit and remove actions per row.

Acceptance: manual. A valuation runs and produces a fair value in a plausible range for a known company. Changing the discount rate changes the matrix. Adding and removing a holding updates totals. A holding with a bogus ticker appears in the missing list rather than breaking the totals.
Reply with the changed files complete.
```

◆ **Checkpoint** — `git commit -m "feat: dashboard"`.

### C14 — Popup, options, documentation

```
Finish the extension surface and document it.

Files: src/ui/popup.html/js/css, src/ui/options.html/js, README.md (as built, the docs/ folder was not created — architecture/calculations/demo notes live in this file and the spec instead).

Popup (as built): a doorway that fetches no data — a ticker form, quick-pick tickers, a button "Open dashboard" that opens src/ui/dashboard.html in a tab with the ticker prefilled via a query parameter, a Settings shortcut, a Demo badge, and one line with the holding count and benchmark symbol. Compact, readable at 360px wide.

Options: benchmark symbol input defaulting to SPY (saved with the demo toggle to chrome.storage.sync under el:settings), a demo mode toggle, and cache controls showing the current entry count plus a clear cache button.

Calculations reference (spec §5): return percentages, CAGR, margins, free cash flow, net debt, RSI with Wilder smoothing, the two-stage DCF with its fade rule (years 6–10 fade from growthYears1to5 to growthYears6to10) and Gordon terminal value, margin of safety, the valuation label thresholds, and the six health criteria with their thresholds.

Architecture notes (spec §4 and §11): the module groups, the rule that src/lib is pure and src/sources owns the network, why per-concept XBRL requests were chosen over the all-facts endpoint, the tag fallback chain with its rule that a missing metric is never zero, the Stooq challenge handling, and the Yahoo chart fallback.

Demo script: a five minute walkthrough — load a ticker, show fundamentals, show the heatmap with a null month visible, run a DCF and change the discount rate, show a holding with a missing price, toggle demo mode.

README.md: what it does, how to load unpacked, the data sources with links, the curated peer-set limitation, and the note that this tier contains no AI.

Acceptance: every formula in calculations.md matches the code. Verify by reading the modules, not from memory.
Reply with all files complete.
```

◆ **Final checkpoint (as built)** — the acceptance checklist in the spec is checked except the live NVDA retest: reload the unpacked extension, run a live (non-Demo) NVDA analysis, and confirm Health reflects real SEC figures and prices load directly or with the Yahoo fallback banner. The project is a git repository (`main`); the second-wave features (C18–C23) landed as commit `4499be3` and the throttling work (C24–C25) is uncommitted — see spec §10. Bump the manifest version before tagging a release.

---

### C15 — Stooq proof-of-work challenge

Stooq now blocks automated clients: instead of CSV it serves a proof-of-work page (sometimes with HTTP 403, sometimes 200) telling the browser to find `n` such that `SHA-256(c + n)` starts with `difficulty` hex zeros, POST `c` and `n` to `https://stooq.com/__verify`, and take the resulting 7-day `auth` cookie. Treating every 403 as a permanent block misreports a solvable challenge.

Files: src/sources/stooq-verify.js, src/sources/price-source.js, src/background/service-worker.js, test/stooq-verify.test.js, test/price-source.test.js

src/sources/stooq-verify.js exports:
- parseChallenge(html) -> { c, difficulty } or null (extract `const c="..."` and `d=<int>`; difficulty must be 1–8).
- solveChallenge(challenge, hashFn = SHA-256 via crypto.subtle) -> the first nonce whose hex digest starts with `difficulty` zeros, or null for a malformed challenge.
- verifyWithStooq(challenge, nonce, fetchFn) -> POSTs `c`/`n` to /__verify with `credentials: "include"`; true only when the response is ok.

price-source.js: inspect the response BODY for a challenge regardless of HTTP status before reporting `stooq_blocked`. Retry transient failures (network errors, 429, 5xx) once after 1s; never retry a 403 blindly. On a challenge, solve it, verify, and refetch with `credentials: "include"` — up to two challenge rounds total. Exhausting the rounds returns `{ ok: false, reason: "challenge_failed" }`; a 403 with no solvable challenge returns `stooq_blocked`.

service-worker.js preflight: Stooq counts as ok when the body starts with "Date," OR contains "/__verify".

test/stooq-verify.test.js: parse rejects CSV/empty/null/zero-difficulty; solve returns a nonce whose hash has the required zero prefix and the first nonce for a fake hash. test/price-source.test.js: a 403 challenge is solved and refetched; a 403 without a challenge is `stooq_blocked`; a 500 retries then falls back (C16); a network error falls back (C16).

Acceptance: `node --test test/stooq-verify.test.js test/price-source.test.js` passes, and loading a ticker in Chrome either returns CSV directly or completes the challenge.

### C16 — Yahoo Finance chart fallback for prices

When Stooq fails (block, failed challenge, outage), prices must still load. Python's `yfinance` cannot run in an MV3 extension, but its underlying public chart endpoint works unauthenticated in the browser.

Files: src/lib/yahoo-chart.js, src/sources/price-source.js, manifest.json, src/ui/dashboard.js, README.md, test/yahoo-chart.test.js, test/price-source.test.js

src/lib/yahoo-chart.js exports parseYahooChart(json) -> { ok: true, candles } or { ok: false, reason, detail } — pure, never throws, same candle shape as parseStooqCsv. Rules: `chart.error` -> `chart_error`; missing `chart.result[0]` or quote arrays -> `invalid_payload`; convert epoch timestamps in `meta.exchangeTimezoneName` (default America/New_York); skip bars with any non-finite OHLCV (Yahoo emits nulls for the in-progress day); use unadjusted `close`, not `adjclose`; sort ascending; zero good candles -> `no_rows`.

price-source.js: on any Stooq failure, try `https://query2.finance.yahoo.com/v8/finance/chart/<SYM>?range=10y&interval=1d` then query1, with `credentials: "omit"`. Yahoo successes are cached separately under `el:yx:<SYM>` (6h) and returned with `source: "yahoo"`. A combined failure keeps the Stooq reason and appends the Yahoo reason to `detail`. manifest.json: add `https://query1.finance.yahoo.com/*` and `https://query2.finance.yahoo.com/*` host permissions and bump the version to 1.1.0. dashboard.js: header shows `SEC EDGAR · Yahoo Finance prices (fallback)`, a banner reads "prices via Yahoo Finance fallback (Stooq was unavailable)", and the Returns empty state names both sources. Do NOT fetch Yahoo's logged-in portfolio or news endpoints — they require a session; holdings stay hand-entered.

test/yahoo-chart.test.js: timezone conversion, null-bar skipping, adjclose ignored, chart_error/invalid_payload/no_rows. test/price-source.test.js: Yahoo fallback on Stooq failure, query2 -> query1 order, `el:yx:` cache, combined failure detail.

Acceptance: `node --test` passes; live NVDA returns 10y daily candles via Yahoo when Stooq is blocked; the extension must be reloaded in Chrome after the host-permission change. (Test count at the time was 154; it is 222 now — see header.)

### C17 — Health score `0/6` fix

Symptom: Health showed `0/6` with every criterion's `actual: null` for a healthy live ticker, while the fundamentals cards showed real SEC figures. Cause: `healthScore()` reads computed keys (`revenue_growth_yoy`, `net_margin`, …) but was called with raw SEC fundamentals, whose entries only contain series — every lookup missed.

Files: src/lib/metrics.js, src/ui/dashboard.js, test/metrics.test.js

Fix, two layers: (1) the dashboard passes `state.computed` — the `computeMetrics()` result — to `healthScore()`; (2) `healthScore()` detects raw fundamentals (a `metrics` dict with series entries and no computed keys) and runs them through `computeMetrics()` first, so no caller can reintroduce the bug. Unavailable inputs still show `actual: null` and fail their criterion — never fabricate a pass.

test/metrics.test.js: a raw-fundamentals input scores the same as the equivalent computed input; a strong company scores 6/6 and a weak one 2/6 from both input shapes.

Acceptance: `node --test test/metrics.test.js` passes, and a live NVDA analysis shows a Health score reflecting actual SEC figures.

---

### C18 — Price-only ETFs (absent from the SEC ticker list)

Symptom: loading SPYM (or any index ETF) failed outright, because `resolveCompany` treated "not in `company_tickers.json`" as an invalid symbol. ETFs have no per-ticker CIK or XBRL, but they do trade — prices, returns and technicals are all price-derived.

Files: src/sources/sec-source.js, src/ui/dashboard.js, test/sec-source.test.js

- Export `lookupTicker(map, ticker)`: found → `{ ticker, ...found, priceOnly: false }`; non-empty symbol absent from the map → `{ ticker, cik: null, name: ticker, priceOnly: true }`; empty/blank → null.
- `loadTicker` fetches prices and fundamentals in parallel and only fails when **both** are missing. A price-only load renders the header, Returns, technicals and the price chart; Fundamentals explains there is no CIK, and Valuation explains a DCF cannot be seeded from an ETF. The price-only error ("could not be confirmed as a traded ETF/stock") fires only when both Stooq and Yahoo fail.
- `fetchCompanyRow` (peers) uses `lookupTicker` the same way: a price-only peer is a valid row with null fundamentals if its prices loaded.

test/sec-source.test.js: found ticker returns `priceOnly: false` with CIK; absent symbol returns `cik: null, priceOnly: true`; blank returns null.

Acceptance: `node --test test/sec-source.test.js` passes; SPYM loads prices/returns/technicals with a "Price-only load" banner; a bogus symbol errors only after both price sources fail.

### C19 — Pure SVG price chart with hover

Files: src/lib/price-chart.js, src/ui/dashboard.js, test/price-chart.test.js

- `priceChart(candles)` → labelled inline-SVG chart: date (X) and dollar (Y) axes with gridlines, no chart library. `priceChartPoints(candles)` exposes the plotted geometry; `nearestPricePoint(points, x)` snaps an X position to the nearest daily bar. `PRICE_CHART_PLOT` carries the plot dimensions the hover code needs.
- The dashboard binds pointer events on the `.hit-area` overlay: a tooltip shows date, close, open/high/low and volume of the nearest bar; hover line/dot follow. Used in the Returns tab and the price-only Fundamentals view.

test/price-chart.test.js: axis labels present, points sorted ascending, nearest-point snapping, null/incomplete bars skipped, empty series handled.

Acceptance: `node --test test/price-chart.test.js` passes; hovering the Returns chart shows a tooltip with the correct date and close.

### C20 — Batched, progressively-rendered loading

Files: src/lib/batch.js, src/ui/dashboard.js, test/batch.test.js

- `mapBatched(items, fn, { concurrency, onSettled })`: at most `concurrency` calls in flight; results returned in **input order**; a rejected item becomes a rejected entry in the results array and never aborts the batch; `onSettled(settled, index)` fires as each item settles.
- Portfolio, watchlist and movers use `QUOTE_BATCH_SIZE = 3` (first wave used 5). The portfolio shell paints first, then repaints as each price lands; a render token discards stale paints. The tab bar/panels are hidden until a ticker loads; portfolio is always visible below the layout.

test/batch.test.js: concurrency bound respected, order preserved, per-item failures isolated, onSettled fires per item.

Acceptance: `node --test test/batch.test.js` passes; a cold dashboard paints the portfolio/watchlist immediately and fills quotes progressively instead of going blank.

### C21 — Watchlist (right rail)

Files: src/lib/watchlist.js, src/sources/watchlist-store.js, src/ui/dashboard.{html,js,css}, test/watchlist.test.js, test/watchlist-store.test.js, test/dashboard-layout.test.js

- Pure helpers: `addWatchlistItem` / `removeWatchlistItem` (validate, return new arrays), `normalizeWatchlist` (uppercase, dedupe), `watchlistQuote(candles)` → last close, change and changePct vs previous close, plus the 7 most recent closes as `sparkCloses`; `sparklineSvg` renders them as a pure SVG polyline. Day change is latest close vs previous close — daily bars only, no intraday quotes.
- `watchlist-store.js`: `loadWatchlist` / `saveWatchlist` under `el:watchlist` in `chrome.storage.local`.
- UI: fixed full-height right rail with add form, import/template/refresh buttons, collapsible list; rows paint immediately in a loading state, names resolve best-effort from the ticker map, quotes fill row-by-row via `mapBatched` with a render token. Clicking a ticker loads it; Refresh passes `useCache: false`.

Acceptance: `node --test test/watchlist.test.js test/watchlist-store.test.js test/dashboard-layout.test.js` passes; adding/removing persists across reloads and quotes show sparkline + day change.

### C22 — Market movers

Files: src/lib/movers.js, src/sources/movers-source.js, src/ui/dashboard.{html,js,css}, test/movers.test.js, test/movers-source.test.js

- `MOVERS_UNIVERSE`: frozen list of 45 liquid US stocks and broad ETFs. `moverFromCandles(ticker, candles)` → `{ ticker, date, price, prevClose, changePct, volume }` from the last two closes, or null when the series cannot support a change. `rankMovers(entries, count = 5)` → `{ gainers, losers, mostActive }` (gainers descending, losers ascending, most-active by latest volume; ties by ticker; bad entries ignored).
- `fetchMovers({ useCache, concurrency, onSettled, fetchFn })` loads the universe with `mapBatched`, re-ranks the entries collected so far on every settle, and returns the final ranking. The dashboard passes `concurrency: QUOTE_BATCH_SIZE` (3) and repaints the three lists progressively; clicking a mover loads that ticker. Refresh passes `useCache: false`.

Acceptance: `node --test test/movers.test.js test/movers-source.test.js` passes; the right rail shows top-5 gainers/losers/most-active that fill in as prices land.

### C23 — CSV imports (watchlist + portfolio)

Files: src/lib/csv-table.js, src/lib/portfolio-csv.js, src/lib/watchlist.js (mergeWatchlistCsv), src/ui/dashboard.js, test/csv-table.test.js, test/portfolio-csv.test.js, test/watchlist.test.js

- `csv-table.js`: generic header-aware parser — header row maps columns to row objects; quoted fields and CRLF handled; missing/duplicate headers are typed failures; never throws.
- `importPortfolioCsv(holdings, text)` expects `ticker,shares,cost_basis`, merges into existing holdings (known tickers updated), returns `{ added, updated, skipped: [{ row, reason }] }`. `PORTFOLIO_CSV_TEMPLATE` is the downloadable starter.
- `mergeWatchlistCsv(list, text)` imports a `ticker` column, returning `{ added, duplicates, skipped }`. Both imports persist via their stores and report counts in a banner; bad rows are skipped, never fatal.

Acceptance: `node --test test/csv-table.test.js test/portfolio-csv.test.js test/watchlist.test.js` passes; importing a mixed CSV adds/updates the good rows and reports the bad ones by row number.

### C24 — Shared price gate (throttling) — uncommitted

Symptom: on a cold start the watchlist, portfolio and movers each fired their own batch at once — up to 15 concurrent price loads — and Stooq answered with proof-of-work challenges while Yahoo answered with 429s.

Files: src/sources/price-source.js, src/ui/dashboard.js, test/price-source.test.js

- All **network** loads in `fetchPrices` pass through one gate (`withPriceSlot`): `PRICE_FETCH_CONCURRENCY = 3` active at most, `PRICE_FETCH_MIN_INTERVAL_MS = 200` between load starts, FIFO waiters. Cache hits never touch the gate.
- In-flight dedupe: a map keyed by `SYMBOL|cached|fresh` joins concurrent callers for the same symbol (only when `fetchFn` and `storage` are identical). Sequential calls re-check the cache as before.
- `QUOTE_BATCH_SIZE` lowered from 5 to 3 in `dashboard.js` to match the gate.

test/price-source.test.js: concurrent loads of the same symbol share one network fetch; 8 concurrent symbols never exceed 3 active loads.

Acceptance: `node --test test/price-source.test.js` passes; a cold dashboard start no longer bursts 15 concurrent price loads.

### C25 — Cache cap-check throttle — uncommitted

Symptom: `setCached` ran `enforceCap` — a full scan of every `el:` entry, including 10y candle arrays — on every write, so a cold watchlist/portfolio load did dozens of full scans.

Files: src/sources/cache.js, test/cache.test.js

- `setCached` increments `writesSinceCapCheck` and runs `enforceCap` at most every 25 writes, then resets the counter. Quota-error handling (drop `el:px:` entries, retry once) is unchanged.

test/cache.test.js: the cap check runs only periodically (first 24 writes skip it; the 25th triggers it).

Acceptance: `node --test test/cache.test.js` passes; `node --test` passes overall (222 tests).

---

## If something goes wrong

**Tests fail** —

```
The test failed with this output:

<paste output>

Fix only the code needed to make this specific test pass. Do not change the test unless it contradicts the spec — if it does, quote the spec line first. Reply with the corrected file only.
```

**The agent adds a chart library or a dependency**

```
This project has zero dependencies. Remove the library and draw the chart with inline SVG. Reply with the corrected file only.
```

**Metrics come back unavailable for a common company**

That is the tag chain doing its job, but check whether a tag is missing from the chain. Inspect the concept response for the company to see which tag it actually uses, then add that tag to the end of the relevant chain in METRIC_TAGS. Do not remove the existing tags — other companies need them.

**The agent adds a content script or activeTab**

```
This project must not contain a content script or request activeTab. Remove it and reply with the corrected manifest only.
```

**Prices fail with `stooq_blocked` and the Yahoo fallback also fails**

Check the banner detail first — it names both the Stooq reason and the Yahoo reason. Then: (1) confirm the extension was reloaded after the host-permission change (version 1.1.0); (2) open https://stooq.com once in the same Chrome profile to complete browser verification, then retry; (3) if Yahoo is rate-limited, retry later — `query2` then `query1` are tried automatically. Demo mode needs no network and is the fallback while diagnosing.

**Health shows 0/6 with `actual: null`**

That is the C17 bug: something called `healthScore()` with raw SEC fundamentals instead of the `computeMetrics()` result. Pass `state.computed`, or rely on `healthScore()`'s raw-input detection — never score the raw shape directly.

**An ETF (SPYM) shows no fundamentals or DCF**

That is expected, not a bug (C18): ETFs have no per-ticker CIK in the SEC ticker list, so `lookupTicker` returns a price-only company. Prices, returns and technicals should work; Fundamentals and Valuation explain the absence. Only if both Stooq and Yahoo fail should the load error.

**Cold dashboard start is slow or hits 429s**

All network price loads share the price gate (C24): max 3 concurrent, ≥200 ms pacing. A slow first paint is the gate doing its job — quotes fill progressively. Do not raise `QUOTE_BATCH_SIZE` above the gate's 3 without re-testing; the panels race each other again. Refresh buttons bypass the cache; ordinary reloads use cached prices.
