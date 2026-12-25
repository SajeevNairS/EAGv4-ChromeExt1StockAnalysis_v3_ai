# Assignment 2 — Agent Command Sequence

Fourteen commands. This assumes Assignment 1 is complete, committed, and tagged `v1.0-assignment-1`.

Open a fresh session and paste the bootstrap first.

---

## Bootstrap — paste first

```
You are extending an existing Chrome extension called Equity Lens. Manifest V3, vanilla JavaScript, ES modules, no build step, no npm dependencies, no framework, no TypeScript.

CURRENT STATE — this all exists and is tested, and must keep working:

Data layer:
  src/sources/price-source.js    fetchPrices(symbol, {useCache}) from Stooq daily CSV
  src/sources/sec-source.js      fetchTickerMap(), fetchSubmissions(cik), fetchConcept(cik, tag)
  src/sources/fundamentals.js    METRIC_TAGS, fetchMetric(cik, key, deps), assembleFundamentals(cik, deps)
  src/sources/cache.js           getCached, setCached, clearCache, cacheStats
  src/sources/portfolio-store.js loadPortfolio, savePortfolio
  src/sources/demo.js            fixture mode

Calculation core, all pure:
  src/lib/csv.js series.js metrics.js returns.js seasonality.js technicals.js
  src/lib/dcf.js valuation.js peers.js portfolio.js format.js

UI:
  src/ui/dashboard.*  full-page app with Fundamentals, Returns, Valuation, Peers, Portfolio tabs
  src/ui/popup.*      compact summary with a button to the dashboard
  src/ui/options.*    benchmark, demo mode, clear cache

Conventions, binding for the whole session:
1. src/lib/* and src/llm/* must never reference chrome, window, fetch or document. Pure and Node-testable. Injected dependencies only.
2. Zero dependencies. No npm install, ever.
3. src/sources/* is the only place that performs network calls. src/llm/* receives an injected transport.
4. Do not modify the tier one calculation core or data sources. The report and scan consume their results and never recompute them.
5. Tests run with `node --test test/`. No framework, no jsdom.
6. Every file you produce is complete. Never emit "... unchanged ...".
7. Never return NaN or Infinity. Missing data is unavailable with a reason, never zero.
8. Use const and let, never var. async/await, never callbacks. Never throw from a parsing or validation function; return a typed failure.
9. Do not add features that were not requested.

New capability being added in this project: a locally hosted language model writes a nine-section research report from metrics we computed, and extracts public companies from the article the user is reading. Both replies are validated against a schema, and a failing reply gets exactly one retry carrying the validation error.

Confirm with exactly: "Ready. Codebase loaded."
```

---

### C01 — Manifest, settings, model options

```
Add the permissions and settings this project needs.

Files to modify: manifest.json, src/ui/options.html, src/ui/options.js
Files to create: src/sources/settings.js

manifest.json: permissions becomes ["storage", "activeTab", "scripting"]. host_permissions gains "http://localhost/*" and "http://127.0.0.1/*" alongside the three existing hosts. Add "web_accessible_resources" only if you actually need it — you probably do not.

src/sources/settings.js exports:
- getSettings() merging defaults { benchmark: "SPY", demoMode: false, baseUrl: "http://localhost:11434/v1/chat/completions", model: "", temperature: 0 } over storage key "el:settings".
- saveSettings(partial) merging without clobbering.
- getModelConfig() -> { baseUrl, model, temperature }.
- isModelConfigured() -> true only when model is a non-empty trimmed string. No network call.
Existing reads of "el:settings" in the dashboard and options page should now go through these helpers with minimal edits.

Options page: add a "Local model" section with base URL, model name, and temperature inputs saved through saveSettings, plus helper text "Runs entirely on your machine. Article text is sent only to this address." Validate the base URL starts with http:// and temperature is 0 to 2, showing an inline error and not saving when invalid.

Acceptance: manual. The options page still saves its existing fields. isModelConfigured() returns false by default from the service worker console.
Reply with the complete settings.js, the manifest, and only the changed parts of the two options files.
```

### C02 — Fact sheet and number traceability

```
Build the input contract for the report and the fabrication check.

Files: src/lib/fact-sheet.js, src/lib/number-trace.js, test/fact-sheet.test.js, test/number-trace.test.js

src/lib/fact-sheet.js exports:
- buildFactSheet({ ticker, name, fiscalYear, metrics, health, dcf, technicals, returns }) returning a compact object. Metrics is an object of { value, unit } where unit is "percent", "usd" or "ratio". Metrics whose value is null or unavailable are OMITTED from the output rather than included as null. Downstream values round to one decimal for percent and ratio, whole numbers for usd.
- factSheetFingerprint(sheet) -> a stable string hash of the sheet contents, so identical inputs produce identical keys. Implement a simple deterministic string hash; no dependencies.
- factSheetNumbers(sheet) -> a flat array of every numeric value in the sheet, used by the trace check.

src/lib/number-trace.js exports findUntracedNumbers(text, factSheet) -> an array of { token, value, context } for each number in the text that does not trace to the fact sheet.
Rules: extract numbers with a regex allowing an optional leading minus, digits, an optional decimal part, and an optional trailing percent sign. A token traces if its numeric value equals any fact sheet number when both are rounded to the token's decimal precision, or if it is a four digit integer between 1900 and 2100 treated as a year. Ignore numbers that appear inside a word. Context is up to 40 characters either side of the token, whitespace collapsed.
Also export buildTraceError(untraced, sheet) producing the message: number-trace: the figure "<token>" in <context> does not appear in the supplied metrics. Use only the values provided, for example <key> = <value>. Choose the first available metric key and its value as the example. A message with no untraced numbers returns null.

test/fact-sheet.test.js: at least 12 assertions including an omitted unavailable metric, a percent rounding to one decimal, the fingerprint being equal for equal sheets and different for a changed value, and factSheetNumbers containing every value.
test/number-trace.test.js: at least 16 assertions including a text where every number traces, one with a fabricated percentage, a year being allowed, a number inside a word being ignored, a correctly rounded match tracing, and the error message containing the offending token and a valid example.

Acceptance: both suites pass.
Reply with all four complete files.
```

### C03 — Report schema and validator

```
Build the report schema and its validator. Hand-written, no dependencies.

Files: src/lib/report-schema.js and test/report-schema.test.js

Export REPORT_SCHEMA exactly as specified, with nine required prose sections, the verdict enum of strong_buy, buy, hold, caution, avoid, a confidence number 0 to 1, and a citations array with minItems 1 and maxItems 12.
Section length bounds: executive_summary, investment_thesis, financial_performance, valuation and risks are 80 to 600 characters. balance_sheet_cash_flow, ownership_and_returns and technical_position are 60 to 500 characters.

Export validateReport(value, factSheet) reporting every problem as "<field>: <problem>; <expectation>". Checks in this order:
1. Structure: object, no extra properties, all required keys present, each section a string within bounds, verdict in the enum, confidence in range, citations an array of 1 to 12 objects each with exactly metric and value.
2. Citation validity: each citation.metric must exist as a key path in the fact sheet. The error must list the valid keys.
3. Citation accuracy: the citation value must be within 0.5 percent of the fact sheet value. The error quotes both numbers.
4. Number traceability: call findUntracedNumbers on each prose section and report every untraced token using buildTraceError.
5. Verdict consistency: verdict strong_buy with confidence below 0.5 is an error saying the two disagree.
Never throw on null, undefined, arrays or malformed input.

test/report-schema.test.js: at least 24 assertions including a fully valid report, a missing section, a section that is too short, a bad verdict, a citation naming a nonexistent metric with the valid keys in the message, a citation with a wrong value quoting both, a fabricated number being reported with its token, the strong_buy with low confidence case, multiple violations reported together, and a report where a year like 2025 is allowed.

Acceptance: `node --test test/report-schema.test.js` passes.
Reply with both complete files.
```

◆ **Checkpoint** — `git commit -m "feat: fact sheet, traceability and report validation"`.

### C04 — SSE parser and streaming client

```
Build the streaming plumbing.

Files: src/llm/sse.js, src/llm/client.js, test/sse.test.js

src/llm/sse.js: createSSEParser() -> { push(chunkText), flush() } returning arrays of payload strings. Buffer partial lines across pushes, split on \n and tolerate \r\n, ignore lines starting with ":", return the remainder after "data: " with one leading space removed, return the literal "[DONE]" rather than swallowing it, never throw on junk.

src/llm/client.js: streamChat({ messages, settings, onDelta, onDone, onError, signal }) resolving when the stream ends. POST to settings.baseUrl with { model, messages, temperature, stream: true }. On a non-2xx response read the body and call onError with an Error naming the status and the first 200 characters. On success read response.body with a reader and TextDecoder, feed the parser, JSON.parse each payload in try/catch calling onDelta with choices[0].delta.content when non-empty and counting unparseable frames, and call onDone with { fullText, unparsedFrames } on [DONE]. An abort resolves without onError. A network failure calls onError naming the base URL plus "Is the local model server running and does it allow this extension origin?" No chrome references in either file.

test/sse.test.js: at least 12 assertions including one complete event, two events in one chunk, one event split across three chunks, a comment ignored, [DONE] surfaced, an empty chunk producing nothing, and a junk line not throwing.

Acceptance: the SSE suite passes. Manual: with a local model running, a throwaway page importing the client logs text in more than one onDelta call.
Reply with all three complete files.
```

### C05 — Report prompt and generation with one retry

```
Build the report prompt and the retry wrapper.

Files: src/llm/prompts.js, src/llm/generate-report.js, test/generate-report.test.js

src/llm/prompts.js exports buildReportMessages(factSheet) and buildReportRetryMessage(errors) and REPORT_SYSTEM_PROMPT.
The system prompt must state: you write an equity research report from supplied metrics and nothing else; every number you write must be one of the supplied values; never estimate, project or compare to a figure not supplied; reply with JSON only, no prose and no fences; the nine required section names; that unit "percent" values are already percentages and should be written as such; that this is analysis of supplied data, not investment advice.
The user message is the fact sheet as compact JSON plus one worked example of the required output shape with plausible but clearly illustrative numbers.

src/llm/generate-report.js exports generateReport({ factSheet, transport }) returning { ok: true, report, attempts, usage } or { ok: false, errors, attempts, raw }.
Behaviour: call transport with the messages; strip markdown fences; JSON.parse in try/catch reporting "response was not valid JSON: <first 100 chars>"; validate with validateReport passing the fact sheet; on failure call transport once more with the errors appended via buildReportRetryMessage; second success returns attempts 2; second failure returns ok false with errors and attempts 2. Never a third call. Never throw.

test/generate-report.test.js: at least 14 assertions with a fake transport, including a clean first-attempt success, a fabricated number rejected then corrected on retry with the retry message containing the offending token, a citation to a nonexistent metric rejected, a double failure returning ok false with attempts 2, fenced JSON parsed, and explicit checks that transport was called exactly once or exactly twice.

Acceptance: the suite passes.
Reply with all three complete files.
```

### C06 — Report tab in the dashboard

```
Add the Report tab with streaming output and a visible retry.

Files to modify: src/ui/dashboard.html, src/ui/dashboard.js, src/ui/dashboard.css
Files to create: src/sources/report-cache.js

src/sources/report-cache.js: getReport(ticker, fingerprint) and setReport(ticker, fingerprint, report) using key "el:rep:" + ticker + ":" + fingerprint with a 14 day TTL, so a report is reused while the numbers are unchanged and regenerated when they move.

Report tab behaviour:
1. On open, assemble the fact sheet from the already-loaded tier one data and compute its fingerprint. Check the cache first; a hit renders instantly with a "cached" note.
2. A Generate report button streams the report. While streaming, show the raw text arriving in a monospace block so the streaming is visibly real, then replace it with the rendered sections once validation passes.
3. Show a status line reading "attempt 1" or "attempt 2 - retried after a validation error", with the retry error text in a collapsed details element.
4. On success render each of the nine sections with a heading, the verdict as a prominent badge, confidence as a percentage, and a citations table of metric, value and unit.
5. On failure after retry render "Report unavailable" and list the validation errors. Never render a partial or unvalidated report.
6. A note under the report: "Generated from the metrics shown above. Not investment advice."
7. A missing model configuration renders a clear message pointing to Settings instead of attempting a call.

Rules: all text through textContent. The tab must not block the other tabs. Disable the button while in flight.

Acceptance: manual. Text visibly streams. A deliberately wrong model name shows the real connection error. A second visit renders from cache.
Reply with all files complete.
```

◆ **Checkpoint** — `git commit -m "feat: streaming research report"`.

### C07 — Article extraction schema

```
Build the schema and validator for article company extraction.

Files: src/lib/scan-schema.js and test/scan-schema.test.js

Export SCAN_SCHEMA with required companies, summary, article_type. companies is an array of at most 8; each company has name, ticker, sentence, confidence. summary is 60 to 400 characters. article_type is one of news, analysis, press_release, opinion, other.

Export validateScan(value, articleText) reporting every problem as "<field>: <problem>; <expectation>". Checks:
1. Structure, types, bounds, no extra properties.
2. Sentence existence: normalise whitespace and case, then require each company's sentence to appear as a substring of the normalised article text. Error: "companies[<i>].sentence: not found in the supplied article text; quote the sentence exactly as written".
3. Ticker format: the string "unlisted", or 1 to 6 letters with an optional dot and suffix. Lowercase is accepted and normalised, not rejected.
4. Duplicate tickers are an error naming the ticker, ignoring "unlisted".
5. Summary must contain no digits at all. Error: "summary: must not contain digits; describe the story without figures".
Also export normaliseScan(value) returning a copy with tickers uppercased and sentences trimmed.
Never throw on any input.

test/scan-schema.test.js: at least 20 assertions including a valid scan, a sentence not present in the text, a sentence present but with different whitespace still passing, a lowercase ticker normalising, an invalid ticker character rejected, a duplicate ticker, a summary containing a digit, nine companies exceeding the maximum, and a quote that appears in the text being accepted.

Acceptance: the suite passes.
Reply with both complete files.
```

### C08 — Page text extraction

```
Build the user-invoked page reader. This is the only module that touches page content.

Files: src/sources/page-text.js

Export captureActiveTabText() -> { ok: true, text, url, title, truncated } or { ok: false, reason }.
Behaviour: call chrome.scripting.executeScript with target { tabId } for the active tab obtained from chrome.tabs.query({active:true,currentWindow:true}) and a function returning document.body.innerText. Collapse runs of three or more newlines to two, trim, and clamp to 20000 characters setting truncated true when cut. Reasons: "no_active_tab", "cannot_read_page" when execution throws with the message included, and "no_text" when the result is shorter than 200 characters. A restricted page such as chrome:// or the web store must return cannot_read_page rather than crashing.
Also export describeCaptureFailure(reason) returning a human sentence, including "This page did not give us readable text." for no_text.

Rules: no automatic invocation anywhere. This function is only called in response to a user click. No host permissions beyond what exists. Do not add a declarative content script to the manifest — use chrome.scripting.executeScript with the activeTab grant.

Acceptance: manual. Clicking scan on a news article returns text over 200 characters. On a chrome:// page it returns cannot_read_page with a readable message.
Reply with the complete file.
```

### C09 — Scan flow and results page

```
Build the scan flow and its results page.

Files: src/llm/prompts.js (modify), src/llm/scan-article.js, src/ui/scan.html, src/ui/scan.js, src/ui/scan.css, src/ui/popup.html/js (modify), src/background/service-worker.js (modify), test/scan-article.test.js

src/llm/prompts.js adds buildScanMessages(articleText, { truncated }) and SCAN_SYSTEM_PROMPT. The prompt states: identify publicly traded companies mentioned; for each, quote the exact sentence containing it; use "unlisted" for private companies; give at most eight; summarise the article in two sentences with no numbers; reply with JSON only. When truncated is true, say the text was cut and instruct the model to only reference what is present.

src/llm/scan-article.js exports scanArticle({ articleText, truncated, transport }) mirroring generateReport: validate with validateScan passing the article text, one retry with the errors, never a third call, never throw.

Flow: the popup gets a "Scan this article" button. On click it sends a message to the service worker, which calls captureActiveTabText(), and on success stores { text, url, title, truncated } under chrome.storage.session key "el:scan" and opens src/ui/scan.html in a new tab. On failure the popup shows describeCaptureFailure.
The scan page reads the stored text, shows the article title and source URL, and if a model is configured starts streaming the extraction automatically with a status line and a visible retry notice. It renders the result as a list of companies with name, ticker or "Unlisted", confidence, and the quoted sentence, then the article summary and type. A "Research this company" link on each listed company opens the dashboard for that ticker. On failure it shows the validation errors. A missing model shows a message pointing at Settings.

test/scan-article.test.js: at least 12 assertions with a fake transport including a clean success, a company with a sentence not in the text rejected then fixed on retry, a double failure returning ok false, and exactly one or two transport calls asserted.

Acceptance: manual. Scanning a real article lists plausible companies with sentences you can find in the page. Scanning a page with no readable text never calls the model.
Reply with all files complete.
```

### C10 — Portfolio filing alerts

```
Add filing alerts for portfolio holdings.

Files: src/sources/alerts.js, src/ui/popup.html/js (modify), test/alerts.test.js

src/sources/alerts.js exports:
- fetchAlerts(holdings, deps) -> { ok: true, alerts } where each alert is { ticker, form, filingDate, accessionNumber, url } from fetchSubmissions for the holding's CIK, filtered to forms 8-K, 10-Q and 10-K filed within the last 90 days, newest first, capped at 20 overall.
- newSinceLastCheck(alerts) comparing against the last seen accession per ticker stored under "el:alerts:" + ticker, returning only unseen items and updating the store.
- filingUrl(cik, accession) building the SEC archive URL, the same format tier one already uses.
Handle a holding whose CIK cannot be resolved by skipping it and reporting it in a skipped array.

Popup: a small alerts section showing the count of new filings with a list of ticker, form and date, each linking to the filing. Absent when there are none.

test/alerts.test.js: at least 12 assertions with fake submissions including filtering by form, filtering by date window, newest first ordering, the cap being applied, an unresolved holding reported as skipped, and newSinceLastCheck returning only unseen accessions on the second call.

Acceptance: manual. A portfolio holding shows recent filings and the count drops to zero on a second load.
Reply with all files complete.
```

◆ **Checkpoint** — `git commit -m "feat: article scan and portfolio alerts"`.

### C11 — Benchmark fixtures

```
Create the report benchmark fixture set.

File: eval/fixtures.json

A JSON array of exactly 18 objects, each { id, ticker, factSheet, expectedVerdictBand, notes }.
factSheet uses the exact shape buildFactSheet produces. expectedVerdictBand is "bullish", "neutral" or "bearish", representing which verdicts would be defensible: strong_buy and buy are bullish, hold is neutral, caution and avoid are bearish.

Coverage: at least four clearly strong companies with high growth, strong margins and a margin of safety, at least four clearly weak ones with declining revenue or negative free cash flow, and the rest genuinely mixed so that "hold" is defensible. Include at least two where a metric is omitted because it was unavailable, to test that the model does not invent the missing figure. Include at least one where the DCF fair value is below the market price and one where it is above.

Rules: the numbers must be internally consistent — margins should be plausible against revenue, the DCF fair value should roughly follow from the inputs. Do not copy one company's figures into another's ticker. Write the notes field explaining in one sentence why that verdict band is defensible.

Acceptance: the file parses as JSON and the array length is exactly 18. Spot-check that a "bullish" fixture actually has strong numbers.
Reply with the complete file.
```

### C12 — Benchmark runner

```
Create the evaluation runner. It runs in Node, outside the extension.

File: eval/run-eval.mjs

Read eval/fixtures.json and eval/config.json of shape { models: [{ name, baseUrl, apiKey, inputCostPerMTok, outputCostPerMTok }] }. Print setup instructions and exit 1 when config is missing.
For each model and fixture: build the same messages production uses, call the endpoint non-streaming, parse and validate with the same schema and all five rules, allowing exactly one retry mirroring production, timing with performance.now(). Record runSuccess, validFirst, validAfterRetry, traceViolationsFirst (count of untraced numbers on the first attempt), citationsValid, verdictPlausible against the expected band, latencyMs, tokensIn, tokensOut.
Aggregate per model and print a markdown table with columns Model, Cases, Run success, Valid JSON 1st, Valid after retry, Mean trace violations 1st, Verdict plausible, Median latency, p95 latency, Tokens in/out, Cost. Add a second row per model with hypothetical cloud cost at the configured rates labelled "at <rate>/Mtok". Write eval/results.md with a header stating the fixture count, the date, and that local inference cost is zero. Print a one-line summary at the end.

Rules: no dependencies, use global fetch. Continue to the next model when an endpoint is unreachable, recording it as unreachable rather than as a failure of the model. Never fabricate a number; use "n/a".

Acceptance: with one local model configured, `node eval/run-eval.mjs` writes eval/results.md with no "undefined" and accounts for all 18 fixtures.
Reply with the complete file.
```

### C13 — Benchmark documentation

Run the runner once per model, then send this command with both outputs pasted in.

```
Document the benchmark and the prompts honestly.

The two result blocks from eval/run-eval.mjs:

<paste both blocks>

Files: eval/results.md (rewrite), docs/benchmarks.md, docs/prompts.md, README.md (modify)

1. eval/results.md: one combined table with a summary row per model, then a Findings section of at most six bullets each citing a number. Cover which model was more reliable on first attempt, which was faster, the mean number of trace violations before retry and after, and any fixture where both models failed. Never claim a winner without a number behind it.
2. A Threats to validity section of three bullets: 18 cases is small, one run per fixture so no variance is measured, fixtures authored alongside the prompt.
3. docs/benchmarks.md: the method, what each column means, how trace violations are counted, why local cost is zero and what the hypothetical cloud rate represents, and the reproduce commands.
4. docs/prompts.md: both system prompts quoted in full, with a short note on why the report prompt forbids unsupplied numbers and why the scan prompt demands an exact sentence.
5. README.md: a "Local model setup" section covering the OpenAI-compatible endpoint, the Ollama CORS requirement with the OLLAMA_ORIGINS=chrome-extension://* command, where to enter settings, and what happens when the model is unreachable. Also state the known limit: the traceability check proves a number was supplied, not that the sentence using it is true.

Acceptance: every number quoted in the docs appears in eval/results.md.
Reply with all four complete files.
```

◆ **Checkpoint** — commit.

### C14 — Regression check

```
Verify the extension still works end to end. Do not refactor unless a check fails.

Report pass or fail for each, naming file and line on failure:
1. `node --test test/` — every suite passes, including all tier one suites.
2. No file in src/lib or src/llm references chrome, window, fetch or document.
3. The manifest has no declarative content script and no broad host permission. activeTab and scripting are present. Confirm no <all_urls>.
4. No page text is captured outside a user click — search for captureActiveTabText call sites and confirm each traces to a button.
5. Tier one is unchanged: the dashboard tabs other than Report render as before, and the DCF, portfolio and peering paths still work with no model configured.
6. A missing model produces readable messages in the Report tab and the scan page, with no crash.
7. A cached report renders with no network call.
8. Article text is sent only to the configured base URL — check that no other fetch receives it.

For each failure produce the minimal fix. Reply with the checklist and any patches only.
```

◆ **Final checkpoint** — run the acceptance checklist, then tag `v2.0-assignment-2`.

---

## If something goes wrong

**Tests fail** —

```
The test failed with this output:

<paste output>

Fix only the code needed to make this specific test pass. Do not change the test unless it contradicts the spec — if it does, quote the spec line first. Reply with the corrected file only.
```

**Every report fails traceability on the first attempt**

Expected with a small model. Confirm the system prompt says every number must be a supplied value, then look at your retry rate. If retry fixes it, that is a finding for your table, not a bug to hide.

**The scan reports companies whose sentences are not in the page**

```
The sentence existence check must reject a quote that is not a substring of the supplied article text. Verify validateScan normalises whitespace and case before comparing. Reply with the corrected validator only.
```

**The agent adds a content script to the manifest**

```
This project must use chrome.scripting.executeScript under the activeTab grant, not a declarative content script. Remove it and reply with the corrected manifest only.
```
