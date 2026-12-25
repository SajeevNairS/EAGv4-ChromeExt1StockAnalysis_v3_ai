# Assignment 3 — Agent Command Sequence

Eleven commands. This assumes Assignment 2 is complete, committed, and tagged `v2.0-assignment-2`.

Open a fresh session and paste the bootstrap first.

---

## Bootstrap — paste first

```
You are extending an existing Chrome extension called Equity Lens. Manifest V3, vanilla JavaScript, ES modules, no build step, no npm dependencies, no framework, no TypeScript.

CURRENT STATE — this all exists and is tested:

Tier one, deterministic analytics:
  src/sources/       price-source, sec-source, fundamentals (tag fallback chain), cache, portfolio-store, demo
  src/lib/           csv, series, metrics, returns, seasonality, technicals, dcf, valuation, peers, portfolio, format
  src/ui/dashboard.* full-page app: Fundamentals, Returns, Valuation, Peers, Portfolio, Report tabs
  src/ui/popup.*     compact summary, scan entry point, portfolio filing alerts

Tier two, language under validation:
  src/lib/fact-sheet.js      buildFactSheet, factSheetFingerprint, factSheetNumbers
  src/lib/number-trace.js    findUntracedNumbers, buildTraceError
  src/lib/report-schema.js   REPORT_SCHEMA, validateReport
  src/lib/scan-schema.js     SCAN_SCHEMA, validateScan, normaliseScan
  src/llm/                   sse, client (streamChat), prompts, generate-report, scan-article
  src/sources/settings.js    getSettings, saveSettings, getModelConfig, isModelConfigured
  src/sources/page-text.js   captureActiveTabText
  src/sources/alerts.js      portfolio filing alerts
  src/ui/scan.*              article scan results page

Conventions, binding for the whole session:
1. src/lib/*, src/llm/* and src/agent/* must never reference chrome, window, fetch or document. Pure and Node-testable. Injected dependencies only.
2. Zero dependencies. No npm install, ever.
3. src/sources/* is the only place that performs network calls. src/llm/* receives an injected transport.
4. Tests run with `node --test test/`. No framework, no jsdom.
5. Every file you produce is complete. Never emit "... unchanged ...".
6. Do not modify the tier one calculators, the tier two schemas, or any data source. The agent consumes them through tools and never recomputes or edits them.
7. Do not add permissions. The agent uses the existing permissions only.
8. No tool may write, delete, or send anything. Read-only tools only. No tool may read the user's portfolio.
9. Never return NaN or Infinity. Missing data is unavailable with a reason, never zero.
10. Use const and let, never var. async/await, never callbacks. Never throw from a tool or a parsing function; return a typed failure.

New capability being added: an agent that answers valuation questions by calling five read-only tools in a loop, carrying the full history into every model call, showing each thought, tool call and result, with guardrails on step count, schema validity, tool errors, and final-answer traceability.

Confirm with exactly: "Ready. Codebase loaded."
```

---

### C01 — Tool registry and resolve_ticker

```
Create the tool registry and the first tool.

Files: src/agent/tools.js and test/tools.test.js

src/agent/tools.js exports:
- TOOLS: an array of tool definitions, each { name, description, parameters, readOnly: true, run }. Fully define resolve_ticker in this command and include the other four names as placeholders so the file stays importable.
  resolve_ticker: description "Look up a stock ticker in the official SEC company list and return its CIK, company name and industry classification." parameters { ticker: { type: "string", description: "Stock symbol, for example AAPL or NVDA" } }, required ["ticker"].
- runTool(name, args, deps) -> { ok: true, result } or { ok: false, error }. An unknown name returns { ok: false, error: "Unknown tool '<name>'. Available tools: <comma separated names>." }. A thrown error from a tool's run is caught and returned as { ok: false, error: message }. Never throws.
- toolListForPrompt() returning compact text describing each tool, its arguments and its return shape.
- assertReadOnly() returning true only when every tool has readOnly true, used by a test.

resolve_ticker behaviour: uppercase and trim the ticker; call deps.fetchTickerMap(); look up case-insensitively; then call deps.fetchSubmissions(cik) for sic and sicDescription, treating a failure there as non-fatal so the tool still returns cik and name with sic null. On a miss return the exact error "Ticker '<TICKER>' not found in the SEC company list. Check the symbol and try again." An empty or non-string ticker returns an error asking for a symbol.

test/tools.test.js: at least 12 assertions including a known ticker resolving with a 10-digit CIK, lowercase input, an unknown ticker returning the exact error string, runTool on an unknown tool listing available names, a throwing dependency becoming an error result, every tool declaring readOnly true, and toolListForPrompt mentioning all five names.

Acceptance: `node --test test/tools.test.js` passes.
Reply with both complete files.
```

### C02 — Fundamentals and price tools

```
Add the two data-reading tools.

Files to modify: src/agent/tools.js
Files to create: test/tools-data.test.js

get_fundamentals: description "Fetch computed fundamentals and a financial health score for a company CIK. Returns metrics with fiscal years, missing metrics listed separately, and the health criteria." parameters { cik: { type: "string" } } required ["cik"].
Behaviour: call deps.assembleFundamentals(cik) then deps.computeMetrics and deps.healthScore from the tier one modules; return { ok: true, result: { latestFy, metrics, missing: [metric names], health } }. Round percent values to one decimal. When no metrics resolve at all, return the exact error "No fundamentals returned for this company. Some filers report under different tags; try another ticker to confirm the data source is working."

get_price_history: description "Fetch daily price history summary for a ticker: yearly returns, top daily moves, and the latest close." parameters { ticker: { type: "string" }, days: { type: "number", minimum: 30, maximum: 1825 } } required ["ticker"], days defaulting to 365.
Behaviour: call deps.fetchPrices(ticker); slice to the window; compute yearlyReturns and topMoves from tier one; return { ok: true, result: { latestClose, latestDate, count, yearlyReturns, topMoves } }. On failure or zero candles return the exact error "No price data returned for this ticker. The price source may be unavailable; try again shortly."

Rules: both return typed failures rather than throwing. Neither recomputes anything that already exists in src/lib — import it.

test/tools-data.test.js: at least 14 assertions using fake dependencies, including a fundamentals success with a missing metric listed in missing, all metrics missing producing the exact error, price success with yearly returns present, empty candles producing the exact price error, and the days window trimming the result.

Acceptance: the suite passes.
Reply with the complete tools.js and the complete test file.
```

### C03 — Valuation and peer tools

```
Add run_dcf and compare_peers — the tools that exist because a model cannot do this arithmetic.

Files to modify: src/agent/tools.js
Files to create: test/tools-calc.test.js

run_dcf: description "Run a two-stage discounted cash flow valuation and return fair value, three scenarios, and margin of safety. All arithmetic is done here, not by you." parameters: ticker string required; fcfBase number required; shares number required; netDebt number required; growth number, description "years 1 to 5 growth as a decimal, for example 0.08"; discountRate number, description "as a decimal, for example 0.09". required all of them.
Behaviour: call the tier one runDCF with growthYears1to5 and growthYears6to10 both set to growth and terminalGrowth taken from a named constant. On a refusal from runDCF return { ok: false, error: "Cannot run a valuation with these inputs: <reason>. A discount rate must exceed the terminal growth rate, and shares must be positive." } translating each reason into that sentence. On success return { ok: true, result: { fairValue, scenarios: { bear, base, bull }, marginOfSafetyPct, inputsUsed } }.

compare_peers: description "Compare a ticker against its configured peer set on revenue growth, net margin, operating margin and price to earnings." parameters { ticker: { type: "string" } } required ["ticker"].
Behaviour: read the tier one peer map; when the ticker has no peer set return { ok: false, error: "No peer set is configured for '<TICKER>'. Available peer sets are: <comma separated keys>." }; otherwise fetch fundamentals for the target and each peer through deps, compute the comparison with the tier one comparePeers, and return { ok: true, result: { rows, targetPosition } }.

Rules: all arithmetic delegates to src/lib. Round percentages to one decimal. Never throw.

test/tools-calc.test.js: at least 16 assertions with fake dependencies, including a successful DCF with three scenarios, a discount rate below terminal growth producing the exact translated error, zero shares producing an error, a peer comparison with a missing peer metric rendering as null, an unconfigured ticker producing the exact error listing available sets, and a check that run_dcf's result fair value equals what the tier one module returns for the same inputs.

Acceptance: the suite passes.
Reply with the complete tools.js and the complete test file.
```

◆ **Checkpoint** — `git commit -m "feat: agent tools"`.

### C04 — Agent reply schema

```
Create the validation for one step of agent output.

Files: src/agent/reply-schema.js and test/reply-schema.test.js

Export validateAgentReply(value, context) where context is { toolNames }.
Rules, reporting every problem as "<field>: <problem>; <expectation>":
1. A non-null object that is not an array.
2. thought is a non-empty string of at least 3 characters.
3. Exactly one of action or final present. Both is an error saying to choose one; neither is an error saying one is required.
4. action must be an object with tool (string) and args (object). tool must be in context.toolNames and the error must list valid names. args may be empty but not null.
5. final must be a non-empty string of at least 10 characters.
6. Any property other than thought, action, final is an error naming it.

Export parseAgentReply(text, context) stripping markdown fences, parsing JSON in try/catch reporting "response was not valid JSON: <first 100 chars>", then validating. Returns { ok: true, value } or { ok: false, errors }. Never throws.

test/reply-schema.test.js: at least 18 assertions including a valid action, a valid final, missing thought, both present, neither present, an unknown tool listing valid names, args null, a short final, an extra property, malformed JSON, fenced JSON parsing, and multiple problems reported together.

Acceptance: the suite passes.
Reply with both complete files.
```

### C05 — The loop with guardrails

```
Create the loop as a pure function of injected dependencies.

Files: src/agent/loop.js and test/loop.test.js

runAgent({ question, llm, tools, maxSteps, onStep }) returning { final, steps, stopped, error, answerWarning }.

- question empty returns stopped "invalid_question".
- llm is async ({ messages }) => { text }.
- tools is async (name, args) => { ok, result } | { ok: false, error } and never throws.
- maxSteps defaults to 8.
- onStep called with { index, thought, tool, args, result, error } after each tool call and before the next model call.
- checkAnswer is an optional async (finalText, steps) => { ok, warning } used to validate the final answer's numbers.

Behaviour:
1. Build messages from prompt.js buildAgentMessages(question).
2. Loop while step < maxSteps. Call llm, parse with parseAgentReply using the tool names. On an invalid reply retry exactly once appending the errors as a corrective message; a second failure returns stopped "invalid_reply" with the errors. Never a third call.
3. A final reply: run checkAnswer when provided. On ok return { final, steps, stopped: "final", error: null, answerWarning: null }. On failure still return the final but set answerWarning to the warning string, so the UI can flag it rather than hide it.
4. An action reply: call tools, append the assistant reply and a tool result message containing the JSON result or the error string, call onStep, continue. Both thought and result enter the history.
5. If the first tool call of the run fails, stop with stopped "tool_failed" and the error, without another model call.
6. Reaching maxSteps returns stopped "max_steps" with a message stating it stopped after N steps.
7. An llm throw is caught and returned as stopped "llm_error".

Rules: no chrome, no fetch, no DOM. Deterministic given its inputs.

test/loop.test.js: at least 22 assertions with fakes, including a two-tool run reaching a final answer with steps length 2, the second model call receiving history containing the first tool result, a validation failure retried once then succeeding, a double validation failure stopping with exactly two llm calls, maxSteps 2 stopping with max_steps, a first tool failure stopping with tool_failed and no second llm call, a later tool failure allowing recovery, onStep called once per tool call with the tool name, an empty question short-circuiting, an llm throw returning llm_error, and checkAnswer failure setting answerWarning while still returning the final.

Acceptance: the suite passes.
Reply with both complete files.
```

### C06 — Prompt, trace, answer check, live wiring

```
Create the prompt, the trace recorder, the answer traceability check, and the live binding.

Files: src/agent/prompt.js, src/agent/trace.js, src/agent/answer-check.js, src/agent/run-live.js, test/trace.test.js, test/answer-check.test.js

src/agent/prompt.js exports buildAgentMessages(question). The system message must state: the five tools via toolListForPrompt(); reply as JSON with a thought and exactly one of action or final; one tool call per step; do not call a tool you have already called with the same arguments; every number in your final answer must come from a tool result and must never be estimated or projected; be explicit when a tool result was unavailable instead of filling the gap; you are not giving investment advice. Include one worked example of an action reply and one of a final reply.

src/agent/trace.js exports createTrace(question) -> { add(step), finalize(text), toMarkdown() } recording index, thought, tool, args, result, error and timestamp per step, and rendering numbered sections with the thought italicised and fenced JSON blocks for arguments and results, with errors in a block labelled error. Pure data, no DOM.

src/agent/answer-check.js exports checkAnswerNumbers(finalText, steps) -> { ok, warning }. Gather every numeric value appearing in any step's result into a list; extract numbers from the final answer; a number passes when it matches a gathered value at equal precision or is a four digit year. On any mismatch return { ok: false, warning: "This answer contains figures we could not trace to a tool result: <tokens>. Treat them with caution." }.

src/agent/run-live.js exports runLive({ question, onStep, signal }) building llm from streamChat and the saved settings, collecting onDelta text into the reply, tools from runTool bound to the real sources, and checkAnswer from checkAnswerNumbers, then delegating to runAgent. A missing model returns a clear "No local model configured. Set the model name in Settings." without calling anything.

test/trace.test.js: at least 10 assertions including two steps rendering two numbered sections, the thought italicised, arguments in a JSON block, an error step rendering an error block, finalize appending the answer, and an empty trace not throwing.
test/answer-check.test.js: at least 12 assertions including a final answer whose numbers all appear in tool results passing, an invented percentage producing a warning naming the token, a year being allowed, a number matching at equal precision passing, and a matching at different precision failing.

Acceptance: both suites pass. Manual: a real question runs end to end with a local model.
Reply with all six complete files.
```

◆ **Checkpoint** — `git commit -m "feat: agent loop, trace and answer check"`.

### C07 — The agent UI

```
Build the Agent tab in the dashboard.

Files to modify: src/ui/dashboard.html, src/ui/dashboard.js, src/ui/dashboard.css

Contents:
1. A question input, a Run button, and three example question chips that fill the input when clicked.
2. A step counter reading "step N of 8" that updates as steps arrive.
3. A numbered timeline from onStep callbacks: the thought in italics, the tool name in monospace with its arguments, and a one-line result summary, with a collapsed details element containing the full JSON of the result or the error. Tool errors get a muted red left border.
4. A final answer block below the timeline with a heading "Answer", plus the answerWarning rendered prominently in a warning style when present.
5. A Copy trace button, enabled after a run, copying createTrace().toMarkdown() to the clipboard and confirming with "Trace copied".
6. A Stop button aborting via an AbortController passed to runLive.
7. An error line for a run that fails or stops at the step cap.

Rules: all text through textContent. Disable Run while in flight and re-enable in a finally block. Scroll to the newest step. Usable at 320px. The other dashboard tabs must keep working.

Acceptance: manual. Steps appear one at a time, the answer lands below the timeline, Stop aborts mid-run, and a failed run shows a readable error.
Reply with all three complete files.
```

### C08 — Article-to-research chain

```
Chain the tier two article scan into the agent.

Files to modify: src/ui/popup.html, src/ui/popup.js, src/background/service-worker.js

Behaviour: when a recent article scan exists in storage with at least one resolved ticker, the popup shows a "Research this article's companies" button listing how many companies were found. Clicking it opens the dashboard on the Agent tab and starts one run per company in sequence, up to three companies, with a question of the form "Is <TICKER> expensive right now? Use its fundamentals, a discount rate of 9 percent, and compare it with its peer set."
Progress shows as "company 2 of 3" above the timeline. Each run's steps append to the same timeline with a heading naming the company. Runs stop after the first failure and report which company failed.
The service worker passes the stored scan to the dashboard via a message so the dashboard does not re-read storage in a loop.

Rules: no permission changes. Cap at three companies so a single click cannot run indefinitely. A missing model configuration shows the Settings message instead of starting.

Acceptance: manual. After scanning an article, the button appears; clicking it runs the sequence and shows per-company timelines.
Reply with the changed files complete.
```

### C09 — Sample trace

```
Produce a real trace for the write-up.

Files: samples/trace-example.md

Run one real question in the Agent tab against a local model, using a question that forces at least three tool calls, for example a two-company valuation comparison. Copy the trace with the Copy trace button and paste it into samples/trace-example.md, followed by a five-line note stating the model used, the number of steps, and whether any tool errored and how the model responded.

Rules: do not fabricate a trace. If no local model is available, write the single line "Run a question in the Agent tab and paste the exported trace here." and tell me clearly that it is a placeholder.

Acceptance: the file either contains a real trace with a model name and step count, or the placeholder line with your explicit note that it is a placeholder.
Reply with the file content and state which case applies.
```

◆ **Checkpoint** — commit.

### C10 — Regression check

```
Verify all three tiers still work. Do not refactor unless a check fails.

Report pass or fail for each, naming file and line on failure:
1. `node --test test/` — every suite from all three tiers passes.
2. No file in src/lib, src/llm or src/agent references chrome, window, fetch or document.
3. The manifest permission list is exactly what tier two shipped. Confirm no permission was added and no host permission was widened.
4. Every tool declares readOnly true and no tool can read the portfolio.
5. The dashboard's seven other tabs still render and work with no model configured.
6. The Agent tab shows the model configuration message rather than crashing when unconfigured.
7. The loop makes at most maxSteps plus one retry per step and never more — assert this from the test output.
8. A tool failure never propagates as an exception to the UI.

For each failure produce the minimal fix. Reply with the checklist and any patches only.
```

◆ **Checkpoint** — commit.

### C11 — Documentation

```
Document the agent honestly.

Files: docs/agent-design.md, docs/architecture.md (modify), README.md (modify)

docs/agent-design.md:
1. The problem in one paragraph: which questions need data the model does not have.
2. A table of the five tools with name, arguments, what it returns and its error message verbatim.
3. Why the arithmetic lives in a tool, naming the specific failure it prevents: a model asked to discount ten years of cash flows will produce a confident number and nothing in the output reveals it is wrong.
4. The loop as a numbered sequence with the step cap and the retry policy.
5. A guardrails table with one row per guardrail and how each is enforced.
6. A "What the user sees" section explaining why showing tool calls matters more than showing the answer.
7. A "Known limits" section: eight steps is a hard cap; the model can pick a poor tool order; traceability proves a figure came from a tool, not that the right tool was called; the agent cannot see the user's portfolio by design.

docs/architecture.md: add an "Agent layer" section showing src/agent as pure modules depending on injected tools, and restating that only src/sources performs network calls.

README.md: an "Agent" section with an example question, the requirement that a local model is configured, and the sentence that every figure in an answer traces to a tool result shown in the timeline.

Acceptance: every tool name and error message quoted in the docs matches the code exactly. Verify by reading the source, not from memory.
Reply with all three complete files.
```

◆ **Final checkpoint** — run the acceptance checklist, then tag `v3.0-assignment-3`.

---

## If something goes wrong

**Tests fail** —

```
The test failed with this output:

<paste output>

Fix only the code needed to make this specific test pass. Do not change the test unless it contradicts the spec — if it does, quote the spec line first. Reply with the corrected file only.
```

**The loop ignores the step cap**

```
The loop must make at most maxSteps model calls and return stopped "max_steps". Check that step increments on every iteration including a failed tool call. Reply with the corrected loop function only.
```

**The model calls the same tool with the same arguments twice**

A prompt problem, not a code problem. Verify each tool result is appended to the history in a message the model can see. If history is correct, add to the system prompt: "Do not call a tool with arguments you have already used; the result is in the history above." Do not add retry logic to compensate.

**The agent computes a number itself instead of calling run_dcf**

```
Strengthen the run_dcf tool description to state that all discounted cash flow arithmetic must be done by this tool and never by the model. Reply with the corrected tool description only.
```

**A tool throws and the run crashes**

```
runTool must never throw. Wrap each tool's run in try/catch and return an error result. Reply with the corrected runTool only.
```
