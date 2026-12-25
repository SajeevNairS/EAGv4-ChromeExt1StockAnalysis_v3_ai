# Assignment 1 — Equity Lens, the Analytics Engine

Standalone package for the first iteration. No AI anywhere in this tier. It contains the data contracts, module boundaries, calculation rules, and the build commands (C01–C25).

> **As built (manifest version still 1.1.0).** The original fourteen commands were built first, then three hardening follow-ups (C15 Stooq proof-of-work challenge solving, C16 Yahoo Finance chart fallback, C17 the Health `0/6` fix), then a second wave landed in commit `4499be3`: **price-only ETFs** (C18), a pure SVG **price chart with hover** (C19), **batched, progressively-rendered loading** (C20), a **watchlist** with sparklines and CSV import (C21), **market movers** (C22), and **CSV imports** for the watchlist and portfolio (C23). The newest work — a **shared price-request gate** throttling every network price load (C24) plus a **cache cap-check throttle** (C25) — is still **uncommitted** in the working tree (`git status` shows modified `src/sources/{cache,price-source}.js`, `src/ui/dashboard.js`, `README.md`, `test/price-source.test.js` and untracked `test/cache.test.js`). This spec has been reconciled against the code as it stands — where the original text and the code disagree, the code wins and the correction is noted inline. `node --test` passes **222 tests** across **25 test files**. The project **is a git repository** (see §10). The new features landed without a manifest version bump — bump `manifest.json` before packaging a release.

---

## 1. What this tier is for

A stock research dashboard that runs entirely on deterministic code. Type a ticker, get its fundamentals, its return history, its technical position, a discounted cash flow valuation you can adjust by hand, and a portfolio that tracks what you own. Around that core sit a persistent **watchlist** (right rail, with 7-day sparklines and day-change quotes), **market movers** (top gainers, losers and most-active names from a 45-ticker universe), and **CSV imports** for both the watchlist and the portfolio. Tickers with no SEC filing record — index ETFs such as SPYM — still load: prices, returns and technicals work, and only the SEC/valuation parts are marked unavailable.

The teaching point is that a browser extension can do substantial real work with no model at all: fetch two public data sources, cache them, align dates correctly, compute, and render. Everything later tiers display or describe is produced here.

**Hard scope line:** no LLM, no content script, no third-party page reading. This tier cannot be broken by a website redesign because it never touches a website.

---

## 2. Data sources

The SEC endpoints were verified responding before this spec was written; the price sources were hardened afterwards (see §11).

| Source | Endpoint | Gives |
|---|---|---|
| Stooq daily prices (primary) | `https://stooq.com/q/d/l/?s=aapl.us&i=d` | CSV: `Date,Open,High,Low,Close,Volume`, full history, no key. Automated clients now often get a proof-of-work challenge page instead of CSV — see §11.1 |
| Yahoo Finance chart (fallback only) | `https://query2.finance.yahoo.com/v8/finance/chart/AAPL?range=10y&interval=1d` (`query1` tried second) | JSON daily candles, last 10 years, no key, no login. The JavaScript equivalent of Python's `yfinance`, which cannot run in an MV3 extension. Daily data only (last close), not intraday real-time pricing |
| SEC ticker map | `https://www.sec.gov/files/company_tickers.json` | ticker → CIK and company name |
| SEC submissions | `https://data.sec.gov/submissions/CIK0000320193.json` | filings list, SIC code and industry description |
| SEC XBRL concept | `https://data.sec.gov/api/xbrl/companyconcept/CIK0000320193/us-gaap/NetIncomeLoss.json` | one financial metric, full annual series |

US tickers on Stooq are lowercase plus `.us`. Yahoo symbols are uppercase. CIKs are zero-padded to ten digits in every SEC URL. The price chain is: Stooq (with up to two challenge rounds) → Yahoo `query2` → Yahoo `query1`; the dashboard labels which source served the prices (`source: "stooq" | "yahoo"`).

**Use the per-concept endpoint, not `companyfacts`.** The all-facts endpoint for a large filer is many megabytes, and parsing that inside a service worker to extract eight numbers is wasteful and slow. Eight small concept requests, cached for a day, is the better trade. Say this in the write-up; it is a real engineering decision.

---

## 3. The one hard risk: XBRL tag variance

Companies do not agree on tag names. Revenue is reported as `Revenues` by some filers, `RevenueFromContractWithCustomerExcludingAssessedTax` by many, and `SalesRevenueNet` by others. A naive lookup returns nothing for a large share of tickers, and the failure looks like a data outage rather than a bug.

Every metric is therefore fetched through an **ordered fallback chain**:

```js
export const METRIC_TAGS = {
  revenue: ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet"],
  net_income: ["NetIncomeLoss"],
  operating_income: ["OperatingIncomeLoss"],
  eps_diluted: ["EarningsPerShareDiluted", "EarningsPerShareBasicAndDiluted"],
  operating_cash_flow: ["NetCashProvidedByUsedInOperatingActivities"],
  capex: ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"],
  cash: ["CashAndCashEquivalentsAtCarryingValue"],
  debt: ["LongTermDebtNoncurrent", "LongTermDebt"],
  equity: ["StockholdersEquity"],
  shares: ["WeightedAverageNumberOfDilutedSharesOutstanding", "CommonStockSharesOutstanding"]
};
```

Rules that follow from this (as implemented in `src/sources/fundamentals.js`):

1. The first tag whose **annual** entries are non-empty wins, not the first tag with any data. Companies switch tags mid-history. A failed request for one tag counts as a miss and the chain continues.
2. The metric result records which tag supplied it and every tag attempted: `{ metric, available, tag, series, tried }`.
3. If every tag misses, the metric is `{ available: false, tag: null, series: [], tried: [...] }`. It renders as unavailable with the tags listed. **Never zero, never silently blank.**
4. Annual periods only: `fp` is `FY`, or the period spans roughly a year (300–400 days, covering 52/53-week fiscal years). Entries are deduplicated by fiscal year, preferring the later `filed` date. If a company reports on a non-calendar fiscal year, keep its own `fy` labels rather than forcing calendar years.

`assembleFundamentals(cik, deps)` fetches all ten metrics in parallel and returns `{ ok: true, metrics, latestFy }` (`latestFy` is the max fiscal year across available series, or `null`).

This deserved its own command and its own tests. It is the most likely place to lose a day.

---

## 4. File structure

```
(working directory root — git repo, .gitignore present; docs/ holds demo-script.md)
├── manifest.json, README.md, icons/  (16/32/128 PNGs)
├── data/
│   ├── fixtures/{prices-AAPL.json, prices-SPY.json, facts-AAPL.json, tickers.json}
│   └── peers.json                  curated peer sets per ticker (9 keys: AAPL, MSFT, GOOGL, AMZN, NVDA, JPM, XOM, SPY, SPYM — plus a _comment)
├── demo/                           video build scripts (build_video.py, build_short_video.py,
│                                   generate_voiceover.py — edge-tts + ffmpeg); generated
│                                   MP3/MP4/PNG artifacts are untracked
├── src/
│   ├── background/service-worker.js  preflight probes only
│   ├── lib/                          pure, Node-importable
│   │   ├── csv.js                  parseStooqCsv
│   │   ├── csv-table.js           generic header-aware CSV → row objects (watchlist + portfolio imports)
│   │   ├── yahoo-chart.js          parseYahooChart — same candle shape as Stooq
│   │   ├── series.js              annual series extraction from XBRL entries
│   │   ├── metrics.js             derived metrics + healthScore
│   │   ├── returns.js             dailyReturns, yearlyReturns, monthlyMatrix
│   │   ├── seasonality.js         month averages, quarterly ranking
│   │   ├── technicals.js          RSI, moving averages, 52-week range
│   │   ├── dcf.js                 two-stage DCF, scenarios, sensitivity
│   │   ├── valuation.js           growth-vs-valuation label, healthScore re-export
│   │   ├── peers.js               peer comparison maths
│   │   ├── portfolio.js           holdings, cost basis, profit and loss
│   │   ├── portfolio-csv.js       importPortfolioCsv + PORTFOLIO_CSV_TEMPLATE
│   │   ├── watchlist.js           list helpers, watchlistQuote, sparklineSvg, mergeWatchlistCsv
│   │   ├── movers.js              MOVERS_UNIVERSE (45), moverFromCandles, rankMovers
│   │   ├── price-chart.js         pure SVG price chart (labelled axes) + hover geometry
│   │   ├── batch.js               mapBatched — bounded-concurrency, order-preserving, per-item failures isolated
│   │   └── format.js              formatPct, formatMoney, formatCompact, formatDate, …
│   ├── sources/                     the only network callers
│   │   ├── price-source.js        fetchPrices — Stooq primary, Yahoo fallback, shared price gate (C24)
│   │   ├── stooq-verify.js        proof-of-work challenge: parse/solve/verify
│   │   ├── sec-source.js          fetchTickerMap, fetchSubmissions, fetchConcept, lookupTicker
│   │   ├── fundamentals.js        tag-chain fetch and assemble
│   │   ├── cache.js               getCached, setCached, ttl keys, 500-entry cap (check throttled, C25)
│   │   ├── demo.js                fixture mode + settings (chrome.storage.sync)
│   │   ├── portfolio-store.js     el:portfolio in chrome.storage.local
│   │   ├── watchlist-store.js     el:watchlist in chrome.storage.local
│   │   └── movers-source.js       fetchMovers — batched universe fetch + progressive re-ranking
│   └── ui/
│       ├── dashboard.html/js/css  the full-page app: 4 analysis tabs + always-visible portfolio,
│       │                           right rail = watchlist + market movers
│       ├── popup.html/js/css      ticker entry + open dashboard (no data fetching)
│       └── options.html/js        benchmark, demo mode, clear cache
└── test/                          25 files, 222 tests (node --test reports suites: 0)
```

### Module rules, binding

1. `src/lib/*` never references `chrome`, `window`, `fetch`, `document`. Pure, importable by Node. (This includes `yahoo-chart.js`, which only parses JSON — the fetch lives in `price-source.js`.)
2. Zero dependencies. No npm install, ever.
3. Only `src/sources/*` performs network calls.
4. No content script. No `activeTab`. **Five** host permissions (Stooq, `www.sec.gov`, `data.sec.gov`, `query1`/`query2.finance.yahoo.com`) — the two Yahoo hosts were added with the fallback in C16. Permissions: `storage` only.
5. Tests run with `node --test` (or `node --test test/*.test.js`). No framework, no jsdom. Inject dependencies (fake `fetchFn`/`storage`) rather than mocking modules.
6. Every calculation module takes plain data in and returns plain data out, so it is testable without a browser.
7. **All price loads go through one budget.** `fetchPrices` network loads (Stooq → Yahoo) pass through the shared price gate in `price-source.js` — max 3 concurrent, starts paced ≥200 ms apart, in-flight dedupe per symbol. UI panels batch their quote loads with `mapBatched` at `QUOTE_BATCH_SIZE = 3` in `dashboard.js` to match. Cache hits bypass the gate entirely. See §5 (Batched loading) and C24.
8. **Absent from the SEC ticker list ≠ bad symbol.** `lookupTicker` returns a price-only company (`cik: null, priceOnly: true`) for symbols the SEC list does not cover; the dashboard tries prices before declaring a symbol invalid. See C18.

---

## 5. Calculation contracts

### Fundamentals

`buildAnnualSeries(conceptJson)` returns entries sorted by fiscal year, deduplicated by preferring the later `filed` date for the same period, keeping `{ fy, end, val, form, tag }`.

`computeMetrics(fundamentals)` accepts the `assembleFundamentals()` result (or a bare `{ metricKey: [...] }` series map) and returns `{ metrics, series, latestFy, latestEntries }`. `series` holds chart-ready `{ fy, value }` arrays (`revenue_series`, `net_income_series`, `eps_series`, `operating_margin_series`).

`metrics` covers: revenue growth year over year and three-year CAGR; net margin, operating margin, and their year-over-year changes in percentage points; diluted EPS, EPS growth, and EPS three-year CAGR; free cash flow (operating cash flow minus capex) and FCF margin; net debt (debt minus cash) and debt to equity; plus `revenue_latest`, `net_income_latest`, `shares_latest`, and `latest_fy`.

Each output carries `{ value, available, reason }` so a missing input propagates as unavailable rather than NaN. **No module may ever return NaN or Infinity.** Guard every division. (The earlier `assembleFundamentals(rawByMetric)` wording was superseded — assembly lives in the sources layer, not the lib.)

### Returns

`dailyReturns(candles)` — close-to-close percent change, skipping the first candle. Zero previous close → entry skipped, never Infinity.
`yearlyReturns(candles)` — percent change per calendar year, computed from the first and last close of each year. (Takes candles, not daily returns.)
`monthlyMatrix(candles)` — a year × month grid of percent returns, with null for months with no data **and for single-candle months** (first == last would fake 0%), which is what the heatmap consumes.
`topMoves(returns, n)` — largest absolute daily moves.
`sortCandles(candles)` and `priceReturn(candles, tradingDays)` — shared helpers (the latter powers the benchmark comparison).

### Seasonality

`monthAverages(monthlyMatrix)` — mean return per calendar month across all years, plus the count of years contributing.
`quarterlyRanking(returns)` — mean return per quarter, sorted, with the number of observations. Label this as seasonality from prices, not business-cycle detection.

### Technicals

`rsi(candles, period)` — standard Wilder RSI, period 14, returning `{ value, series }`. Needs at least period plus one candles or returns unavailable.
`movingAverage(candles, window)` — 50 and 200 day simple moving averages, plus whether price is above each.
`rangePosition(candles)` — 52-week high, low, and where the current price sits between them as a percentage.
`momentumSummary(candles)` — combines the above into a small labelled summary. Labels are strings chosen by explicit thresholds, each threshold printed.

### DCF

`runDCF(input)` where input is:

```js
{ fcfBase, shares, netDebt, growthYears1to5, growthYears6to10, terminalGrowth,
  discountRate, scenario }
```

Two-stage model: years 1 to 5 grow at `growthYears1to5`, years 6 to 10 fade **linearly from `growthYears1to5` to `growthYears6to10`** (not to terminal growth), terminal value by Gordon growth at `terminalGrowth` using year 11 cash flow. Discount every year at `discountRate`. Enterprise value is the sum; equity value is enterprise value minus net debt; fair value per share is equity value divided by shares.

Returns `{ ok: true, fairValue, enterpriseValue, equityValue, terminalValue, pvExplicit, pvTerminal, warnings, schedule }` — `warnings` flags negative or zero base FCF; `schedule` lists each year's growth/FCF/PV. Invalid inputs return `{ ok: false, reason }` (plus `detail` for non-finite fields).

`scenarioInputs(base, scenario)` produces bear, base and bull variants by adjusting **both** growth inputs and `terminalGrowth` by the same growth delta, and the discount rate by its own delta. The adjustments are named constants (`SCENARIO_ADJUSTMENTS`: bear −3pp growth / +2pp discount, bull +3pp / −2pp), not magic numbers.

`marginOfSafety(fairValue, price)` returns `{ pct, available, label }` — the percentage discount of price to fair value, sign meaningful: positive means the price is below fair value. Labels: `undervalued` above 20, `fair` between −10 and 20, `overvalued` below −10.

`sensitivityMatrix(base, discountRates, growthRates)` returns a 2D array (rows = discount rates, columns = growth rates) of `{ discountRate, growthRate, fairValue }`, with **null** for cells that would be invalid (e.g. discount ≤ terminal growth). It also carries `.discountRates` / `.growthRates` on the array.

Guard rails: a discount rate less than or equal to terminal growth is an invalid input and must return `{ ok: false, reason: "discount_rate_must_exceed_terminal_growth" }` rather than producing infinity. Shares of zero or less is invalid. Negative free cash flow is allowed but the output must flag it, because a DCF on negative cash flow is close to meaningless and the UI should say so.

### Valuation label and health score

`growthVsValuation({ priceCagr, epsCagr, revenueCagr })` returns one of `undervalued`, `fairly_valued`, `overvalued`, `catching_up`, plus the rule string that produced it, for example "price CAGR 24% exceeds EPS CAGR 9% by more than 10 points". The rule must be displayed next to the label. A label without its rule is an assertion, not an analysis. CAGRs are percent numbers (24.1 means 24.1%). `revenueCagr` is accepted and echoed but the decision uses price vs EPS only; unavailable price/EPS CAGR returns `{ available: false, label: "unavailable", rule: "", reason: "price_cagr_or_eps_cagr_unavailable" }`.

`healthScore` lives in `src/lib/metrics.js` (re-exported from `valuation.js`). It accepts `computeMetrics()` output, a bare computed-metrics dict, **or raw SEC fundamentals** — the raw form is detected (series entries with no computed keys) and run through `computeMetrics()` first, so a caller that passes the raw shape cannot get a bogus `0/6`. The dashboard passes `state.computed` (the `computeMetrics` result). It scores six criteria, each pass or fail against a stated threshold: positive revenue growth, positive net margin, operating margin above 10 percent, positive free cash flow, debt to equity below 1, and net margin improving year over year. Returns `{ score, total, label, criteria: [{ name, passed, threshold, actual }] }`, where `actual` is `null` (not 0) when the underlying metric is unavailable. Label is `healthy` at 5 or 6, `mixed` at 3 or 4, `weak` below. Every criterion and its actual value is shown in the UI. (See C17 for the `0/6` bug this hardening fixed.)

### Peers

`data/peers.json` holds curated peer sets, for example `{ "AAPL": ["MSFT","GOOGL","AMZN"] }`. Peer discovery by industry classification is not attempted — the SEC does not offer a cheap "all companies in this SIC code" query, and scanning the full submissions corpus is not a course project. State this limitation in the docs rather than implying the peer set is discovered.

`comparePeers(target, peerRows)` returns `{ rows, available }` — a table of revenue growth, net margin, operating margin and price-to-earnings where computable, with the target marked (`isTarget`). Each row is `{ ticker, name, revenueGrowth, netMargin, operatingMargin, pe, peAvailable, isTarget }`; missing metrics are `null`, the row is still present, and a duplicate of the target ticker in the peer list is dropped. `median(values)` and `relativePosition(target, rows, metricKey)` (returns `"above median"` / `"below median"` / `"at median"` / `"unavailable"`) complete the module. P/E is computed in the dashboard as latest price ÷ latest diluted EPS.

### Portfolio

`src/lib/portfolio.js` is pure:

- `addHolding(holdings, { ticker, shares, costBasis })` → `{ ok, holdings, error }` — validates shares and cost basis are positive finite numbers, rejects a duplicate ticker with the exact message `"That ticker is already in your portfolio. Edit the existing holding instead."`, returns a **new** array.
- `updateHolding(holdings, ticker, patch)` and `removeHolding(holdings, ticker)` → `{ ok, holdings, error }`; unknown ticker returns `ok: false` with `"Holding not found."`.
- `holdingValue(holding, latestPrice)` returns `{ marketValue, costValue, gain, gainPct, available, reason }` (`reason: "no_price"` when unavailable).
- `portfolioTotals(holdings, priceMap)` returns totals plus a per-holding breakdown (`rows`, each carrying `price` and the `holdingValue` fields) and reports which holdings had no price (`missing`) rather than silently dropping them. Unpriced holdings are excluded from totals; when nothing is priced, totals are zero with `available: false`. The result also carries `pricedCount`.

Storage lives in `src/sources/portfolio-store.js` under key `el:portfolio`, using `chrome.storage.local`. Settings (benchmark, demo mode) live under `el:settings` in `chrome.storage.sync` via `src/sources/demo.js`. Holdings never leave the machine and are never sent anywhere in this tier.

### Price-only symbols (ETFs)

The SEC company-tickers list covers registrants with filings; index ETFs such as SPYM have no per-ticker CIK or XBRL. `lookupTicker(map, ticker)` in `sec-source.js` therefore returns, for a non-empty symbol absent from the map, `{ ticker, cik: null, name: ticker, priceOnly: true }` (found tickers get `priceOnly: false`). The dashboard loads prices and fundamentals in parallel and only fails the whole load when **both** are gone: a price-only ticker renders the header, Returns, technicals and the price chart, with the Fundamentals tab explaining why SEC/valuation data is absent and the Valuation tab explaining why a DCF cannot be seeded. Only when both price sources fail for a price-only symbol does the error say the symbol could not be confirmed as traded. Peers use the same rule: a price-only peer (e.g. QQQ in SPY's set) is a valid row with null fundamentals if its prices loaded.

### Batched loading and the shared price gate

`mapBatched(items, fn, { concurrency, onSettled })` (`src/lib/batch.js`) runs `fn` over an array with at most `concurrency` calls in flight, returns results **in input order**, isolates per-item failures (a rejected item becomes a rejected entry in the results array, never aborting the batch), and calls `onSettled(settled, index)` as each item settles so the UI can repaint progressively instead of waiting for the slowest fetch. The dashboard uses `QUOTE_BATCH_SIZE = 3` for portfolio, watchlist and movers loads; `fetchMovers` defaults to 5 but the dashboard passes 3.

On top of that, every **network** price load passes through one shared gate in `price-source.js` (`withPriceSlot`): `PRICE_FETCH_CONCURRENCY = 3` active loads at most, `PRICE_FETCH_MIN_INTERVAL_MS = 200` between load starts, and an in-flight map keyed by `SYMBOL|cached|fresh` so two panels requesting the same symbol at once share one download (only identical `fetchFn`/`storage` callers join). Cache hits never touch the gate. Without this, a cold start fired up to 15 concurrent price loads, which Stooq answered with proof-of-work challenges and Yahoo with 429s. Concurrent challenge responses share one verification, and `solveChallenge` caps attempts at `2^(4·difficulty + 3)` (8× expected work) so an absurd difficulty falls through to the Yahoo fallback instead of stalling the page.

### Watchlist

`src/lib/watchlist.js` (pure) + `src/sources/watchlist-store.js` (`el:watchlist` in `chrome.storage.local`). The list is an array of uppercase tickers, deduped and normalised on load. `watchlistQuote(candles)` takes the last two closes and returns `{ available, last, change, changePct, sparkCloses }` — the 7 most recent closes, for a pure-SVG `sparklineSvg`. Day change is latest close vs previous close (daily bars only; no intraday quotes). `addWatchlistItem` / `removeWatchlistItem` validate and return new arrays; `mergeWatchlistCsv(list, text)` imports a `ticker` column via the generic CSV-table parser, returning `{ added, duplicates, skipped }` with per-row reasons. The dashboard paints every row immediately in a loading state, resolves display names best-effort from the (cached) ticker map, then fills quotes row-by-row through `mapBatched` — a `watchlistRenderToken` discards stale paints. The right rail is collapsible ("Show less/more"), clicking a ticker loads it, and Refresh bypasses the price cache (`useCache: false`).

### Market movers

`src/lib/movers.js` (pure) + `src/sources/movers-source.js`. `MOVERS_UNIVERSE` is a frozen list of 45 liquid US stocks and broad ETFs. `moverFromCandles(ticker, candles)` returns `{ ticker, date, price, prevClose, changePct, volume }` from the last two closes, or null when the series cannot support a change. `rankMovers(entries, count = 5)` returns `{ gainers, losers, mostActive }` — gainers (`changePct > 0`, descending), losers (`changePct < 0`, ascending), most-active by latest volume (descending), ties broken by ticker. `fetchMovers({ useCache, concurrency, onSettled, fetchFn })` loads the universe with `mapBatched`, re-ranks the entries collected so far on every settle, and returns the final ranking. The dashboard repaints the three lists progressively; clicking a mover loads that ticker. Refresh bypasses the price cache.

### Price chart

`src/lib/price-chart.js` (pure): `priceChart(candles)` renders a labelled inline-SVG chart with date (X) and dollar (Y) axes and gridlines; `priceChartPoints` exposes the plotted geometry and `nearestPricePoint(points, x)` snaps a pointer position to the nearest daily bar. The dashboard binds hover on the `.hit-area` overlay and shows a tooltip with date, close, open/high/low and volume. Used in the Returns tab and in the price-only Fundamentals view.

### CSV imports

`src/lib/csv-table.js` is the shared generic parser: a header row maps columns to row objects (quoted fields, CRLF, duplicate/missing headers handled as typed failures, never throws). `portfolio-csv.js` builds on it: `importPortfolioCsv(holdings, text)` expects `ticker,shares,cost_basis`, merges into existing holdings (updating known tickers), and reports `{ added, updated, skipped: [{ row, reason }] }`; `PORTFOLIO_CSV_TEMPLATE` is the downloadable starter. The watchlist import uses the same parser through `mergeWatchlistCsv`. Both imports persist via their stores and repaint the panel; bad rows are skipped and reported, never fatal.

---

## 6. Caching

| Key | TTL | Contents |
|---|---|---|
| `el:px:<SYMBOL>` | 6 hours | Stooq candles (uppercase symbol) |
| `el:yx:<SYMBOL>` | 6 hours | Yahoo fallback candles — kept separate so a Yahoo fetch never masquerades as a Stooq entry |
| `el:tickmap` | 24 hours | ticker to CIK map |
| `el:sub:<cik>` | 12 hours | submissions summary |
| `el:con:<cik>:<tag>` | 24 hours | one XBRL concept response (404s are cached as `[]`) |
| `el:portfolio` | — | holdings, `chrome.storage.local` (not TTL-cached) |
| `el:watchlist` | — | watchlist tickers, `chrome.storage.local` (not TTL-cached) |
| `el:settings` | — | `{ benchmark, demoMode }`, `chrome.storage.sync` |

Entries are stored as `{ value, expiresAt, storedAt }`. Cap the cache at 500 `el:` entries and drop the oldest (by `storedAt`) when exceeded. Handle a quota error by clearing `el:px:` entries first, then retrying once, since those are the cheapest to refetch. The full-storage cap scan runs at most **every 25 writes** (`writesSinceCapCheck` in `cache.js`) — scanning every `el:` entry, including 10y candle arrays, on every quote write made a cold watchlist/portfolio load crawl; the cap is a safety valve, not a correctness rule.

---

## 7. Fixture and demo mode

Required, not optional. `data/fixtures/` holds AAPL and SPY price series (1,034 candles each, 2023-01-03 → 2026-12-18), a small set of Apple concept responses (10 concepts), and the ticker map. **As built, these are locally generated SAMPLE fixtures** (each file says so in its header — the live Stooq fetch was bot-blocked in the build sandbox), shaped like the real SEC/Stooq responses but with realistic Apple-like figures, not live filings. Demo mode serves everything from fixtures with no network calls at all (fixtures load via `chrome.runtime.getURL`, declared as `web_accessible_resources`), and the UI shows a visible "Demo data" badge. Demo ships AAPL fundamentals and AAPL+SPY prices only; other tickers report `no_demo_data` and peers without fixtures are shown as missing rather than estimated. This means a demo never depends on a live third party, which is the lesson from the last project.

The demo walkthrough also exists as video tooling in `demo/`: `build_video.py` and `build_short_video.py` assemble headless-Chrome screenshots and designed slides with an edge-tts neural voiceover and ffmpeg; `generate_voiceover.py` produces the voiceover MP3. Generated MP3/MP4/PNG artifacts and `walkthrough/` are untracked — do not commit them unless a release intentionally ships a video.

---

## 8. Surfaces

**Dashboard page** (`src/ui/dashboard.html`, opened in a tab): a ticker input, then tabs for Fundamentals, Returns, Valuation and Peers — the tab bar and panels are hidden until a ticker loads. The **Portfolio** section is not a tab: it sits below the layout and is always visible, repainting progressively as prices arrive (`mapBatched`, `onSettled`). A fixed full-height **right rail** holds the watchlist (add form, CSV import/template/refresh, collapsible list with sparklines) above **market movers** (gainers / losers / most active, with its own refresh). Charts drawn with plain SVG — no chart library, since there are no dependencies. Line charts for fundamentals, the labelled price chart with hover tooltip for Returns (and price-only Fundamentals), a coloured grid for the monthly heatmap, a table for the sensitivity matrix, bars for yearly returns. The header names the data source (`SEC EDGAR · Stooq` or `SEC EDGAR · Yahoo Finance prices (fallback)`; price-only tickers show `Prices only · …`), a banner appears when Yahoo served the prices (`Live data loaded for … — prices via Yahoo Finance fallback (Stooq was unavailable).`) or for a price-only load, and a failed price load shows the combined Stooq + Yahoo failure detail. `?ticker=` deep-links a ticker on open. Peers load lazily when the Peers tab is first opened for a ticker.

**Popup**: a doorway, not the app. As built it fetches **no data** — a ticker form, quick-pick tickers, an "Open dashboard" button (ticker prefilled via `?ticker=`), a Settings shortcut, a Demo badge, and one line: holding count plus the benchmark symbol. (The original "price, fundamentals headline, health label" popup was not built.)

**Options**: benchmark symbol (default SPY), demo mode toggle, cache controls (current entry count plus a clear-cache button; status reports the clear).

---

## 9. Acceptance checklist

Status as built. Items are covered by the test suite (222 tests, 25 files) or by inspection of the code; live retests in Chrome still need a manual pass after reloading the unpacked extension (the throttling changes are uncommitted, and the manifest version was not bumped, so a reload is what picks them up).

- [x] A real ticker loads fundamentals, returns, technicals and a DCF valuation *(live retest pending)*
- [x] A metric whose tags all miss renders as unavailable with the tags listed, never as zero
- [x] A non-calendar fiscal year company displays its own fiscal year labels
- [x] The heatmap shows null months as blank, not as zero percent (including single-candle months)
- [x] A discount rate below terminal growth is refused with a readable message (`discount_rate_must_exceed_terminal_growth`)
- [x] A portfolio holding without a price is reported as missing, not counted as zero
- [x] Demo mode works fully offline with the badge visible (AAPL fundamentals, AAPL/SPY prices)
- [x] No `NaN` or `Infinity` can reach the DOM — formatters return `—` for bad input; parsers/calculators return typed failures
- [x] `node --test` passes — **222 tests, 25 files**
- [x] No content script, no `activeTab`, five host permissions (Stooq + 2 SEC + 2 Yahoo)
- [x] Stooq HTTP 403 is only reported as `stooq_blocked` after the body has been checked for a solvable challenge; a solvable challenge is completed and retried (up to two rounds)
- [x] When Stooq fails, Yahoo `query2` then `query1` are tried and the dashboard attributes Yahoo prices
- [x] Health score reflects actual SEC figures (not `0/6` with `actual: null`) for a live ticker
- [x] A price-only ETF (SPYM) loads prices, returns and technicals with fundamentals/valuation marked unavailable; a bogus symbol is rejected only after both price sources fail
- [x] Watchlist persists (`el:watchlist`), shows sparklines and latest-vs-previous-close change, imports CSV, and fills quotes progressively
- [x] Market movers rank a 45-ticker universe into top-5 gainers/losers/most-active, re-ranking progressively as prices land
- [x] Portfolio CSV import merges/updates holdings and reports skipped rows; watchlist CSV import reports added/duplicates/skipped
- [x] Price loads are throttled: at most 3 concurrent network loads, ≥200 ms pacing, in-flight dedupe per symbol; the cache cap check runs at most every 25 writes
- [ ] Live NVDA retest in Chrome after reloading: Health, Returns, technicals, DCF margin of safety, peers, watchlist, movers and portfolio populate from loaded prices

## 10. Submission

**As built: this project is a git repository** (`main`, remote `origin`). History: `21a02b9` initial commit → `affd161` "Equity Lens v1.1.0 — as-built Chrome extension (Assignment 1)" → `ad82a6c` live demo package → `4499be3` price-only ETFs, watchlist, market movers, batched loading (29 files, 219 tests at the time). The manifest version is still `1.1.0` — it was bumped from `0.1.0` when the Yahoo host permissions were added, and the `4499be3` wave plus the uncommitted throttling work did **not** bump it. The throttling changes (price gate, `QUOTE_BATCH_SIZE` 3, cache cap throttle) and the new `test/cache.test.js` are uncommitted in the working tree; commit them separately before/after the doc updates, and keep generated `demo/` artifacts (MP3/MP4/PNGs, `walkthrough/`, `__pycache__/`) out of the commit unless a release intentionally ships a video. Before packaging a release: bump `manifest.json`, then tag and archive:

```bash
git add -A && git commit -m "feat: shared price gate + cache cap throttle"
git tag v1.1.0-assignment-1   # or v1.2.0 once the version is bumped
git archive --format=zip --output=equity-lens-a1.zip v1.1.0-assignment-1
```

In the write-up, name the decisions that matter: the tag fallback chain, using per-concept requests instead of the all-facts endpoint, solving Stooq's proof-of-work challenge instead of treating every 403 as a block, and falling back to the unauthenticated Yahoo chart API (the JS equivalent of `yfinance`) rather than giving up on prices. All four are engineering judgment a reviewer can evaluate.

## 11. As-built hardening (C15–C17)

These sections describe behaviour added after the original fourteen commands, when live testing (not unit tests) exposed the gaps. They are part of the current contract.

### 11.1 Stooq proof-of-work challenge (C15)

Automated clients now get a proof-of-work page instead of CSV: find `n` such that `SHA-256(c + n)` starts with `difficulty` hex zeros, POST `c` and `n` to `https://stooq.com/__verify`, and the server sets a 7-day `auth` cookie. `src/sources/stooq-verify.js` does exactly what the page's inline script does (`parseChallenge`, `solveChallenge`, `verifyWithStooq`). Rules:

- The challenge may arrive with HTTP 200 **or 403** — the body is always inspected before a 403 is reported. `stooq_blocked` means "403 with no solvable challenge", not "any 403".
- `price-source.js` retries transient failures (network errors, 429, 5xx) once with a 1s delay; a 403 is never retried blindly.
- Up to **two** challenge rounds: a verified refetch may return a fresh challenge. Exhausting them returns `challenge_failed`.
- Stooq fetches use `credentials: "include"` so the verification cookie sticks.

### 11.2 Yahoo Finance chart fallback (C16)

When Stooq fails for any reason (block, failed challenge, outage), `fetchPrices` tries `query2.finance.yahoo.com` then `query1.finance.yahoo.com` at `/v8/finance/chart/<SYMBOL>?range=10y&interval=1d` with `credentials: "omit"` (no login, no cookies, no crumb). `src/lib/yahoo-chart.js` (`parseYahooChart`) produces the same candle shape as `parseStooqCsv`: timestamps converted in the exchange timezone (`meta.exchangeTimezoneName`, default `America/New_York`), null/in-progress bars skipped, unadjusted close (not `adjclose`), sorted ascending. Typed failures: `chart_error`, `invalid_payload`, `no_rows`. Yahoo successes are cached under `el:yx:` and returned with `source: "yahoo"`; a combined failure reports the Stooq reason plus the Yahoo reason in `detail`. Yahoo's logged-in portfolio and news endpoints require a session and are **deliberately not fetched** — no cookies or credentials are read, and holdings stay hand-entered.

### 11.3 Health `0/6` fix (C17)

`healthScore()` expected computed metrics (`revenue_growth_yoy`, `net_margin`, …) but was called with raw SEC fundamentals, whose entries only contain series — so every criterion missed and Health showed `0/6` with `actual: null`. Two fixes: the dashboard now passes `state.computed` (the `computeMetrics()` result), and `healthScore()` itself detects the raw shape and runs it through `computeMetrics()` first, so the bug cannot recur from another caller.

### 11.4 Price-only ETFs (C18)

`lookupTicker` returns a price-only company for symbols absent from the SEC ticker list; the dashboard fetches prices and fundamentals in parallel and only fails when both are missing. Fundamentals/Valuation tabs explain the absence instead of erroring, and peers keep price-only rows. This fixed SPYM (and similar ETFs) rendering as a load failure.

### 11.5 Watchlist, movers, batched loading (C20–C22)

The right rail renders watchlist rows immediately and fills quotes progressively via `mapBatched` + `onSettled`; movers re-rank on every settle. The portfolio section moved out of the tab set and became always-visible, painting its shell first and re-painting as each price lands. All three panels share `QUOTE_BATCH_SIZE = 3` (was 5 in the first wave).

### 11.6 Shared price gate and cache cap throttle (C24–C25, uncommitted)

A cold start used to fire up to 15 concurrent price loads (watchlist + portfolio + movers), provoking Stooq challenges and Yahoo 429s. `fetchPrices` network loads now pass through a single gate: max 3 concurrent, ≥200 ms between starts, in-flight dedupe per symbol + cache mode; cache hits bypass it. `setCached` checks the 500-entry cap at most every 25 writes, since each check scans all `el:` entries. `QUOTE_BATCH_SIZE` was lowered from 5 to 3 to match the gate.

## Sources

- [SEC XBRL company concept API](https://data.sec.gov/api/xbrl/companyconcept/CIK0000320193/us-gaap/NetIncomeLoss.json) — verified responding with annual net income series
- [SEC XBRL operating cash flow](https://data.sec.gov/api/xbrl/companyconcept/CIK0000320193/us-gaap/NetCashProvidedByUsedInOperatingActivities.json) — verified responding
- [Stooq historical daily data](https://stooq.com/q/d/l/?s=aapl.us&i=d) — CSV response, subject to the proof-of-work challenge (§11.1)
- [Yahoo Finance chart API](https://query2.finance.yahoo.com/v8/finance/chart/AAPL?range=10y&interval=1d) — unauthenticated daily history; `yfinance`'s Python equivalent (§11.2)
