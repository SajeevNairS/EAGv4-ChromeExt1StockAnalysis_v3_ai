# Agent harness — enhancement roadmap (evaluation)

Status: **Tier 1, items 1–5 implemented** (seven new read-only tools, the
`clarify` action, answer-check repair, and price-only resolution — see
below), plus **Wave 1 polish: items 8, 9 and 10 implemented** (loop result
cache, follow-up chips, trace persistence + usage display — see below);
Tier 2 items 6–7 and Tiers 3 remain proposed. This document records an
evaluation of additional agentic-harness features for Equity Lens, grounded
in the current code: the harness in `src/agent/`, the original five read-only
tools, the tier-one calculators in `src/lib/`, and the dashboard features
(portfolio, watchlist, movers, filing alerts, price-only ETFs) that the agent
could not initially see.

## The key observation

The harness is generic and already well-built (loop, reply schema, trace,
answer check, injected deps). The main limitation is not the harness itself —
it is **coverage**: the agent can only see five tools, all company-centric,
while the product already computes a lot more deterministically. Most of the
highest-value additions are *exposing existing, tested `src/lib` calculators
as tools* — no new math, no new data sources, no new network code. That
preserves the product's core guarantee (the model narrates, code computes).

## Tier 1 — highest value, lowest risk

### 1. Give the agent eyes on the user's own data: portfolio & watchlist tools

Today the agent's only context is the loaded ticker. It cannot answer
*"How is my portfolio doing?"*, *"Which of my holdings looks weakest?"* or
*"Is NVDA in my watchlist?"* — arguably the questions a personal-finance
user asks most.

- Add read-only tools wrapping `src/lib/portfolio.js` (`portfolioTotals`) and
  `src/lib/watchlist.js` (`watchlistQuote`), bound in `src/agent/run-live.js`
  to `src/sources/portfolio-store.js` / `src/sources/watchlist-store.js`
  exactly as the SEC/Stooq deps are bound today.
- This is a **differentiator vs. any generic local chat**: the answers are
  grounded in *this user's* holdings, and every number still comes from
  deterministic code.
- Risk: low. The stores are local-only, which also reinforces the privacy
  story ("holdings never leave this device").

**Implemented:** `get_portfolio` (via `portfolioTotals`, priced at the latest
close; unpriced holdings land in `missing`, never zero) and `get_watchlist`
(via `watchlistQuote`, names best-effort from the ticker map), bound in
`src/agent/run-live.js` to `loadPortfolio` / `loadWatchlist` in both live and
demo modes. Tests: `test/agent-tools.test.js`.

### 2. Expose the remaining dashboard calculators as tools

The dashboard shows analysis the agent cannot access:

| Missing tool | Wraps | Unlocks questions like |
|---|---|---|
| `get_technicals` | `src/lib/technicals.js` | "Is NVDA overbought / breaking down?" |
| `get_seasonality` | `src/lib/seasonality.js` | "Does this stock seasonally dip in January?" |
| `get_recent_filings` | `src/sources/alerts.js` + SEC submissions | "Any new 8-K for my holdings?" (today popup-only) |
| `get_market_movers` | `src/sources/movers-source.js` | "What's moving today?" (today right-rail only) |
| `get_dcf_sensitivity` | `src/lib/dcf.js` (`scenarioInputs`, `marginOfSafety`) | "What if growth drops to 5% and the discount rate rises?" in one call instead of repeated `run_dcf` calls |

The filings and movers tools also make the agent the **unifying surface**
for features currently scattered across the popup and right rail.

**Implemented:** all five — `get_technicals` (`momentumSummary`, default 730-day
window so the 200-day average is available), `get_seasonality`
(`monthAverages`/`quarterlyRanking`/`seasonalityNote`, default 1825 days),
`get_recent_filings` (`extractAlerts` over SEC submissions; no ticker checks
portfolio holdings), `get_market_movers` (bound to `fetchMovers` in
`run-live.js`), and `get_dcf_sensitivity` (`sensitivityMatrix`, terminal growth
fixed at 3%, invalid cells `null`). The tool list now passes 10 tools, so the
system prompt still lists them flat; domain grouping remains a follow-up.
While wiring this up, a latent bug was fixed: `run_dcf` called
`marginOfSafety()` expecting a number, but it returns `{ pct, … }`, so
`marginOfSafetyPct` was always `null` — the new `mosPct` helper reads `.pct`,
with a regression test.

### 3. Fix the `run_dcf` input problem: a "clarify" action

`run_dcf` requires `fcfBase`, `shares`, `netDebt`, `growth`, and
`discountRate`. The model either invents them (bad) or fails (frustrating).
The harness should let the agent **ask the user** instead: a new `clarify`
action that pauses the loop, surfaces a small form in the Agent tab
("What growth rate should I assume?"), and resumes with the supplied values.

- This is the single biggest UX flaw in the current harness: it has no way
  to admit it lacks an assumption.
- It also makes DCF answers honest — assumptions become explicit and visible
  in the trace, instead of hidden model guesses.

**Implemented:** a third reply kind, `clarify`
(`{ question, fields: [{ name, label, type, required?, default?, placeholder? }] }`),
validated by `src/agent/reply-schema.js`. The loop pauses on it via the
injected `onClarify` (capped at two per run, never consuming a `maxSteps`
slot), records the answers as a `clarify` step so they appear in the
downloadable trace, and feeds them back as a user message. The dashboard
renders the form in the Agent tab (`askAgentClarification`); Cancel or Stop
cancels the run. The system prompt instructs the model to clarify rather
than invent a growth or discount rate.

### 4. Close the answer-check loop: repair, not just warn

Today `src/agent/answer-check.js` only *warns* when a final answer contains
untraced numbers. The report path already proves the better pattern
(validate → one retry with the errors). Apply the same here: if the check
fails, feed the untraced numbers back to the model once and let it restate
the answer from the tool results it actually has. Keep the warning only if
the repair also fails. This converts a trust problem into a self-correction
mechanism.

**Implemented:** `settleFinal` in `src/agent/loop.js` — when `checkAnswer`
fails, the untraced-figures warning is fed back once and the model restates
the answer; the warning survives only if the restated answer still fails
(or the model cannot be re-asked). The result reports `repairs` (0 or 1).

### 5. Price-only tickers: the agent can't answer about SPY or ETFs

`resolve_ticker` is SEC-company-list only. The product supports price-only
symbols (ETFs like SPY/SPYM) in the dashboard, but the agent will fail on
exactly those — including the default benchmark. Add a price-source fallback
path (resolve via Stooq, mark the result as price-only, and gate
`get_fundamentals`/`run_dcf` off for it while keeping price/returns/
technicals tools available). This is a correctness gap, not just a feature.

**Implemented:** on an SEC-list miss, `resolve_ticker` probes the injected
price source and returns `{ cik: null, name: ticker, priceOnly: true }` only
when prices actually come back (the dashboard's rule), so a typo still
fails. SEC hits now report `priceOnly: false`. Gating falls out naturally:
`get_fundamentals` requires a CIK and `compare_peers` degrades price-only
rows to nulls, while price/returns/technicals/seasonality keep working; the
system prompt says so explicitly.

## Tier 2 — harness capabilities worth building next

### 6. Multi-turn conversation memory

Currently each question is a fresh, stateless run (and `loadTicker` wipes
state). Follow-ups like *"and how does it compare to AMD?"* or *"what about a
lower discount rate?"* force the user to restate everything. A bounded
history (last N exchanges, with tool results summarized rather than
re-sent verbatim) would make the Agent tab feel like a conversation.
Constraint to respect: the 32K token budget — history must be summarized,
and `loadTicker` should still reset it (stale company context is worse than
no context).

*Implemented (Wave 2):* `src/agent/memory.js` — each settled run is stored
as one summarized exchange (question, truncated final answer, how it
stopped, deduplicated tool list; tool results are never re-sent). The
dashboard keeps the newest 4 exchanges in memory only and threads them
through `runLive` → `runAgent` → `buildAgentMessages`, between the system
prompt and the current question; `loadTicker` still resets the history.
The prompt warns that earlier numbers may be stale and must be re-fetched.
Tests: `test/agent-memory.test.js`. Live-verified by the multi-turn
`followup` scenario in `scripts/live-verify.mjs`.

### 7. Batch / compound tools before parallel calls

The one-action-per-step rule plus the 8-step cap means a two-company
comparison burns ~6 steps before it can answer. Two options, in order of
preference:

1. **Compound tools** (cheaper, safer): `compare_companies`
   (fundamentals side-by-side), `compare_dcfs`. One call, one deterministic
   result.
2. **Parallel actions**: allow an array of actions per step and execute
   independent calls concurrently (the codebase already has a
   bounded-concurrency pool in `src/lib/batch.js` for exactly this
   pattern). More harness complexity — do this only if compound tools prove
   insufficient.

*Implemented (Wave 2, option 1 only):* `compare_companies` (2–4 tickers,
fundamentals + health + latest close, one ticker-map load) and
`compare_dcfs` (DCF values on shared growth/discount-rate assumptions, with
FCF/shares/net-debt pulled from SEC fundamentals and the price from the
price source). Both degrade per-row on a bad company instead of sinking the
call, and fail only when no row can be produced. `fundamentalsSummary` and
`dcfBaseResult` were factored out of `get_fundamentals`/`run_dcf` to share
the logic. Parallel actions (option 2) remain deferred: the compound tools
cover the two-company case in one step. Tests:
`test/agent-tools.test.js`. Live-verified by the `compare` scenario in
`scripts/live-verify.mjs`.

### 8. Enforce "don't repeat a call" in the loop, not just in the prompt

The system prompt already says don't repeat a call with the same arguments,
but nothing enforces it. A per-run result cache keyed by
`tool + JSON.stringify(args)` in `src/agent/loop.js` would stop wasted model
calls on a 30B local model where every step costs seconds. Cheap, zero UI
impact.

*Implemented:* a per-run `Map` keyed by tool + stably-serialized arguments
(sorted keys recursively) in `src/agent/loop.js`. Only successful results
are cached; failures retry. Cached hits still record a step (marked
`cached`) and feed the model, so the trace and answer check are unchanged.
Live-verified: `node scripts/live-verify.mjs all` (6/6). Tests:
`test/agent-loop.test.js`.

### 9. Suggested follow-up questions

After each final answer, show 2–3 clickable follow-up chips derived from
the tools actually used (e.g. after a DCF run: *"Sensitivity to a 1pp
higher discount rate?"*, *"How do peers compare?"*). Template-based from
the step trace — no extra model call needed, and it teaches users what the
agent can do. Highest value-per-effort UI addition.

*Implemented:* `src/agent/follow-ups.js` (pure, template-based from the
successful steps; failed steps do not count as coverage) rendered as
chips in the Agent tab. Clicking one drops it into the question box and
starts a new run. Tests: `test/agent-follow-ups.test.js`.

### 10. Persist traces and show token usage

- **Trace history:** save completed traces to `chrome.storage.local`
  (mirroring `src/sources/report-cache.js`), so users can revisit *why* an
  answer was given days later. Currently the trace is download-only.
- **Usage display:** `src/llm/client.js` already captures
  `prompt_tokens`/`completion_tokens` via `stream_options`. Surfacing them
  per run (and warning as the 32K budget is approached) would make the
  agent's cost visible and debuggable — especially useful when evaluating
  a local 30B model.

*Implemented:* `src/sources/agent-trace-store.js` (injectable storage,
`chrome.storage.local` by default; newest first, cap 20, 30-day TTL) with
a "Recent traces" section in the Agent tab (view/download/delete/clear).
Usage frames are accumulated in `src/agent/run-live.js` and attached to the
run result; the Agent tab shows in/out/total tokens and warns when a
prompt reaches 80% of the configured budget. Tests:
`test/agent-trace-store.test.js`, `test/agent-run-live.test.js`.


## Tier 3 — evaluate carefully before committing

### 11. Structured answers with citations

Free-prose `final` answers are hard to render and hard to audit. A
structured final (verdict + per-claim citations to tool steps, reusing the
report's citation validation) would let the UI show a verdict badge and
per-number drill-downs. Worth doing only after Tier 1/2 stabilise — it
changes the reply schema, the prompt, and the answer check all at once.

### 12. Proactive briefs from filing alerts

When a holding files a 10-Q/8-K, the agent could draft a "what changed?"
brief instead of the popup's bare notification. Attractive, but MV3
background execution is constrained (service workers sleep; no always-on
scheduler), so this should start as a **manual "Brief me on new filings"
button** in the Agent tab, not a push feature.

### 13. Agent-driven writes — recommend *not* doing, or doing with hard confirmation

"Add NVDA to my watchlist" / "Buy 10 shares" (portfolio add) are tempting,
but the current read-only design is a deliberate safety boundary: the model
must never mutate user data unsupervised, especially since article text (a
prompt-injection vector) flows into the same UI. If ever added, it needs a
separate **propose → user confirms in the UI → execute** protocol, with no
auto-execution path. For this course/product, keeping the harness
read-only is the defensible choice.

## What *not* to do

- **No new arithmetic in the agent.** Every new capability should be a thin
  wrapper over an existing `src/lib` calculator. The moment the model (or
  agent code) computes, the grounding guarantee that distinguishes this
  product from a generic chatbot is gone.
- **No web search or external data sources.** Tools stay injected-dep,
  read-only, local-only. That is the product's privacy differentiator.
- **Don't grow the tool list without grouping.** Each added tool lengthens
  the system prompt and raises invalid-JSON risk on a 30B model. If the
  list passes ~10 tools, group by domain (fundamentals / prices /
  valuation / portfolio) and describe each tightly.

## Recommended order

1. **Portfolio + watchlist tools** and **technicals/seasonality/filings/
   movers tools** — pure coverage, existing code. *(Done — seven tools added.)*
2. **`clarify` action** for `run_dcf` assumptions, and **answer-check
   repair retry** — fix the two trust/UX flaws. *(Done.)*
3. **Price-only resolution** — correctness gap for benchmarks/ETFs. *(Done.)*
4. **Follow-up chips**, **loop-level result cache**, **trace persistence**
   — cheap polish. *(Done — Wave 1.)*
5. **Conversation memory**, then **compound/parallel tools** — only if
   step usage and user testing show the 8-step cap biting. *(Done — Wave 2:
   bounded summarized history and `compare_companies`/`compare_dcfs`.
   Parallel actions still deferred.)*

In short: the harness's next leap isn't a smarter loop — it's **more of
the product's own deterministic intelligence made available as tools**,
plus the ability to ask the user a question when it lacks an assumption.

### Post-roadmap: trusted news discovery

Two further read-only tools were added after the Waves above, answering
the "no news feed" gap without scraping or untrusted hosts:

- **`get_eight_k_events`** (`src/lib/eight-k.js` + `src/sources/eight-k.js`):
  SEC 8-K item headlines from the submissions JSON, which already carries
  each 8-K's item codes — mapped to SEC standard titles (Item 103 of
  Regulation S-K). Primary-source company events; no document parsing.
  Wiring it up exposed and fixed a latent bug: `fetchSubmissions` read
  the plural EDGAR keys (`accessionNumbers`, `filingDates`,
  `primaryDocuments`, `forms`) while EDGAR sends singular ones
  (`accessionNumber`, `filingDate`, `primaryDocument`, `form`), so it
  returned zero filings in production — silently emptying
  `get_recent_filings` and the popup alerts too.
- **`get_news`** (`src/lib/rss.js` + `src/sources/news.js`): headlines
  only from a fixed, verified RSS allowlist — per-ticker Yahoo Finance
  and Google News feeds, keyword-filtered CNBC/Investing.com/Benzinga,
  the verified newsrooms of NVDA/META/GOOGL/AMZN, plus Federal Reserve /
  ECB macro releases. No user-supplied URLs, no scraping; failed feeds
  degrade to named `unavailable` entries. Reuters (RSS discontinued),
  Bloomberg/WSJ/FT (paywalled), AP, MarketWatch MarketPulse and Microsoft
  News (stale feeds) were checked and deliberately excluded. Both tools
  also back the dashboard's **News** tab and market-news left pane, and the agent is steered to
  present headlines as headlines, never as verified facts.

