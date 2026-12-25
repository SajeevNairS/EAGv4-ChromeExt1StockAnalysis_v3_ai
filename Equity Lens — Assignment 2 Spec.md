# Assignment 2 — Equity Lens, Language Under Validation

Standalone package for the second iteration. It assumes Assignment 1 is complete and tagged `v1.0-assignment-1`. It contains the model contract, two schemas, the validation rules, the benchmark, and fourteen commands.

---

## 1. What this tier is for

Two jobs that code alone cannot do, both constrained so the model cannot invent facts.

**The research report.** One button produces a nine-section institutional report on the current ticker. Every number in the prose must trace to a metric we computed in tier one. A fabricated figure is rejected and quoted back in the retry.

**The article scan.** On a click, read the article you are looking at, identify the public companies in it, quote the sentence each was mentioned in, and summarise the article in two sentences. The quoted sentence must exist in the supplied text, which makes an invented company impossible.

Everything else in this tier is infrastructure for those two jobs: streaming, schema validation, exactly one retry, caching, and a two-model benchmark.

**Scope line:** no agent loop, no tool calling, no autonomous action. Each job is one request, one validated reply.

---

## 2. Files added and changed

```
equitylens/
├── manifest.json                    MODIFIED  (+ activeTab, + scripting, + localhost hosts)
├── src/
│   ├── lib/
│   │   ├── fact-sheet.js            NEW   builds the exact input the model receives
│   │   ├── report-schema.js         NEW   report schema and validator
│   │   ├── scan-schema.js           NEW   article extraction schema and validator
│   │   └── number-trace.js          NEW   the fabrication check
│   ├── llm/
│   │   ├── sse.js                   NEW
│   │   ├── client.js                NEW
│   │   ├── prompts.js               NEW
│   │   ├── generate-report.js       NEW
│   │   └── scan-article.js          NEW
│   ├── sources/
│   │   ├── settings.js              NEW
│   │   ├── page-text.js             NEW   the only content-script touchpoint
│   │   └── alerts.js                NEW   portfolio filing alerts
│   └── ui/
│       ├── dashboard.*              MODIFIED  (+ Report tab)
│       ├── popup.*                  MODIFIED  (+ scan button, alerts)
│       ├── scan.html/js/css         NEW   article scan results page
│       └── options.*                MODIFIED  (+ model settings)
├── test/                            NEW suites for every module above
├── eval/{fixtures.json, run-eval.mjs, results.md}
└── docs/{benchmarks.md, prompts.md}
```

**Do not touch** `src/lib/csv.js`, `series.js`, `metrics.js`, `returns.js`, `seasonality.js`, `technicals.js`, `dcf.js`, `valuation.js`, `peers.js`, `portfolio.js`, `format.js`, or any `src/sources/price-source.js`, `sec-source.js`, `fundamentals.js`. Tier one is done and tested. The report consumes those results; it never recomputes them.

---

## 3. Permissions, and why this is not the old failure

```json
"permissions": ["storage", "activeTab", "scripting"],
"host_permissions": ["https://stooq.com/*", "https://www.sec.gov/*", "https://data.sec.gov/*",
                     "http://localhost/*", "http://127.0.0.1/*"]
```

`activeTab` grants access to the current tab **only after the user clicks the extension**, and only for that tab, until it navigates away. There is no broad host permission, and nothing is injected automatically.

This is the distinction that matters, and it belongs in the write-up: the extension reads a page only when asked, on the page you are looking at, and the text never leaves the machine — it goes to a model on localhost.

---

## 4. The model contract

OpenAI-compatible chat completions, streaming, temperature 0.

| Setting | Default |
|---|---|
| Base URL | `http://localhost:11434/v1/chat/completions` |
| Model | empty; the user types it |
| Temperature | 0 |

Ollama blocks extension origins until started with `OLLAMA_ORIGINS=chrome-extension://* ollama serve`. Put that in the README next to a test-connection button that reports the real error text.

Shared rules for both jobs:

1. Parse SSE incrementally, buffer partial lines, tolerate malformed frames, surface `[DONE]`.
2. Validate every reply. On failure, retry exactly once with the validation errors verbatim. Never twice.
3. A reply that fails twice renders as failure with its errors. Never a partial or best-guess result.
4. The retry is visible in the UI with the error text that caused it.
5. Responses are cached so a repeat request does no network work.

---

## 5. The fact sheet — the input contract

`src/lib/fact-sheet.js` exports `buildFactSheet({ ticker, name, metrics, health, dcf, technicals, returnsSummary })` returning a compact object whose numeric fields are the **only** numbers the report is allowed to contain.

```js
{
  ticker: "AAPL",
  name: "Apple Inc.",
  fiscalYear: 2025,
  metrics: {
    revenue_growth_yoy: { value: 6.1, unit: "percent" },
    net_margin: { value: 24.3, unit: "percent" },
    operating_margin: { value: 31.4, unit: "percent" },
    eps_diluted: { value: 6.75, unit: "usd" },
    free_cash_flow: { value: 99584000000, unit: "usd" },
    debt_to_equity: { value: 1.87, unit: "ratio" }
  },
  health: { score: 5, total: 6, label: "healthy", criteria: [...] },
  dcf: { fairValue: 214.5, price: 189.2, marginOfSafetyPct: 11.8, scenarios: {...} },
  technicals: { rsi: 58.2, aboveMa50: true, aboveMa200: true, rangePositionPct: 72 },
  returns: { oneYearPct: 14.2, threeYearCagrPct: 9.8, bestMonth: "November", worstMonth: "September" }
}
```

Rules:

1. Every metric keeps its `unit`. The prompt states units so the model never invents a currency symbol inconsistently.
2. Unavailable metrics are **omitted**, not set to null. An absent key cannot be cited, which is the correct behaviour.
3. The fact sheet is small by design — a few hundred tokens. A small local model does better with a compact input than a large one.
4. `factSheetFingerprint(sheet)` returns a stable hash used as the cache key, so a report is regenerated when the underlying numbers change and reused when they have not.

---

## 6. The report schema

Nine sections, an object rather than an array so a missing section is a missing key rather than a silently shorter list:

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["executive_summary", "investment_thesis", "financial_performance",
               "balance_sheet_cash_flow", "valuation", "ownership_and_returns",
               "technical_position", "risks", "verdict", "confidence", "citations"],
  "properties": {
    "executive_summary": { "type": "string", "minLength": 80, "maxLength": 600 },
    "investment_thesis": { "type": "string", "minLength": 80, "maxLength": 600 },
    "financial_performance": { "type": "string", "minLength": 80, "maxLength": 600 },
    "balance_sheet_cash_flow": { "type": "string", "minLength": 60, "maxLength": 500 },
    "valuation": { "type": "string", "minLength": 80, "maxLength": 600 },
    "ownership_and_returns": { "type": "string", "minLength": 60, "maxLength": 500 },
    "technical_position": { "type": "string", "minLength": 60, "maxLength": 500 },
    "risks": { "type": "string", "minLength": 80, "maxLength": 600 },
    "verdict": { "type": "string", "enum": ["strong_buy", "buy", "hold", "caution", "avoid"] },
    "confidence": { "type": "number", "minimum": 0, "maximum": 1 },
    "citations": { "type": "array", "minItems": 1, "maxItems": 12 }
  }
}
```

Each citation is `{ metric: "<key from the fact sheet>", value: <number> }`.

### Validation rules

1. **Structure.** All nine prose sections present, strings, within length bounds. Verdict in the enum. Confidence in range. Citations an array of the declared shape with no extra properties.
2. **Citation validity.** Every `citation.metric` must be a key that exists in the supplied fact sheet, at the same path. A citation naming `gross_margin` when the fact sheet has no such key is an error naming the valid keys.
3. **Citation accuracy.** Every citation value must equal the fact sheet value within a tolerance of 0.5 percent of that value, to absorb rounding. A citation that misstates a supplied number is an error quoting both values.
4. **Number traceability** — the rule this tier is built around. Every number appearing in any prose section must match some number in the fact sheet, at equal precision after rounding, or be a four-digit year between 1900 and 2100. Implemented in `src/lib/number-trace.js` as `findUntracedNumbers(text, factSheet)` returning an array of offending tokens with their surrounding context.
5. **No self-contradiction on verdict.** A `strong_buy` verdict with a confidence below 0.5 is an error, because the two statements disagree.

Rule 4 is deliberately strict and it will fire. Small models write "revenue grew 6% year over year" when the supplied figure is 6.1, and they invent comparison figures like "versus 3% last year" that were never supplied. The error message must quote the offending token and give one example of a traceable number, so the retry has something to act on:

> number-trace: the figure "3" in financial_performance does not appear in the supplied metrics. Use only the values provided, for example revenue_growth_yoy = 6.1.

Expected behaviour: retry rate near 100 percent on the first attempt for a small model, dropping after the retry. Report that honestly in the benchmark rather than hiding it — it is the clearest evidence in the project that validation does work.

**Known limit, state it in the docs:** the check verifies that a number exists in the input, not that the sentence using it is true. A model can cite a real figure in a misleading way. Traceability is not correctness, and the write-up should say so.

---

## 7. The article scan

### Schema

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["companies", "summary", "article_type"],
  "properties": {
    "companies": { "type": "array", "maxItems": 8 },
    "summary": { "type": "string", "minLength": 60, "maxLength": 400 },
    "article_type": { "type": "string", "enum": ["news", "analysis", "press_release", "opinion", "other"] }
  }
}
```

Each company: `{ name, ticker, sentence, confidence }` where `sentence` is the exact sentence from the article in which the company appears, and `ticker` is a symbol or the string `"unlisted"` for a private company or one the model cannot resolve.

### Validation rules

1. **Structure** as above, with confidence between 0 and 1.
2. **Sentence must exist in the supplied text.** A normalised substring check: collapse whitespace and compare case-insensitively. This is the rule that makes an invented company impossible, because the model cannot quote a sentence that is not in the input. Error: `companies[2].sentence: not found in the supplied article text; quote the sentence exactly as written`.
3. **Ticker format.** Either `"unlisted"` or 1 to 6 uppercase letters, optionally with a dot suffix. Lowercase is normalised rather than rejected.
4. **No duplicates.** The same ticker twice is an error.
5. **Summary contains no digits.** The article may contain figures the model could garble; the summary describes the story without them. This is the simpler no-digits rule from the earlier project, and it is the right fit here because a summary does not need numbers.

The substring rule (2) and the no-digits rule (5) are a good pair to contrast in the write-up: one proves the model read the text, the other stops it inventing detail. Different problems, different checks.

### Reading the page

`src/sources/page-text.js` is the only module that touches page content. It uses `chrome.scripting.executeScript` with a function that returns `document.body.innerText`, clamped to 20,000 characters, with runs of blank lines collapsed. It runs only in response to a click, only on the active tab. Long articles are truncated with an explicit marker in the prompt so the model knows the text was cut, and the UI says so too.

Paywalled pages, PDFs and video pages yield little or no text. The UI must handle that with "This page did not give us readable text" rather than sending an empty article to the model.

---

## 8. Portfolio filing alerts

`src/sources/alerts.js` fetches submissions for each holding's CIK and returns filings of type 8-K, 10-Q or 10-K filed since the user last checked. Official SEC data, no news feed, nothing that can 403. Stored per holding under `el:alerts:<cik>` with the last seen accession. The popup shows a count badge and a short list.

---

## 9. The benchmark

`eval/fixtures.json` holds 18 report fixtures: ticker plus a saved fact sheet plus an expected verdict band (`bullish`, `neutral`, `bearish`) so verdict plausibility can be scored, and a `notes` field explaining the expectation.

Metrics recorded per model, per fixture: run success, valid JSON on the first attempt, valid after retry, count of number-trace violations on the first attempt, citation validity, verdict plausibility against the expected band, latency in milliseconds, tokens in and out.

`eval/results.md` table:

| Model | Cases | Run success | Valid JSON 1st | Valid after retry | Mean trace violations (1st) | Verdict plausible | Median latency | p95 latency | Tokens in/out | Cost |

Local cost is zero; add a row per model showing the same tokens at a stated cloud rate, labelled as hypothetical. Record that each fixture ran once and that 18 cases is small.

If time allows, add a five-article scan benchmark with the same shape but scored on companies found versus a hand-labelled expected set. It is optional; the report benchmark is the requirement.

---

## 10. Acceptance checklist

- [ ] Report text visibly streams into the page
- [ ] Every reply validated against structure, citation validity, citation accuracy, number traceability, and verdict-consistency rules
- [ ] A reply with a fabricated figure triggers exactly one retry containing the offending token
- [ ] The retry is visible in the UI
- [ ] An article scan returns companies with sentences that exist in the page
- [ ] A scan of a page with no readable text reports that clearly and does not call the model
- [ ] A twice-failed report shows failure with its errors, never a partial report
- [ ] A cached report reopens with no network call
- [ ] Tier one is untouched and still passes its tests
- [ ] `eval/results.md` has two models with every column including trace violations
- [ ] `node --test test/` passes

## 11. Submission

```bash
git add -A && git commit -m "feat: validated LLM research reports and article company extraction"
git tag v2.0-assignment-2
git archive --format=zip --output=equity-lens-a2.zip v2.0-assignment-2
```

The write-up should make one argument clearly: the model is given computed facts and is allowed only to arrange them into prose, with the traceability check enforcing that boundary. That is a defensible way to use a small local model, and it is the opposite of asking a model what a company's revenue is.

## Sources

- [Ollama API documentation](https://github.com/ollama/ollama/blob/main/docs/api.md) — OpenAI-compatible chat completions and the OLLAMA_ORIGINS setting
- [Chrome activeTab permission](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) — user-invoked tab access without host permissions
