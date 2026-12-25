# Benchmark method

`eval/run-eval.mjs` measures report quality for the LLM the extension actually uses,
with the same code path as production: it calls `buildReportMessages` (src/llm/prompts.js),
validates with `validateReport` (src/llm/report-schema.js), and allows exactly one retry
via `buildReportRetryMessage`, at temperature 0. Each fixture is run once.

## Setup used for the reported run

- **Fixtures:** `eval/fixtures.json` — 18 synthetic fact sheets, all produced by the same
  `buildFactSheet` code used in production: 5 bullish, 5 bearish, 8 neutral. `f17` omits
  `eps_growth_yoy`/`fcf_margin` and `f18` omits `net_debt`/`debt_to_equity`, so the model
  must say data is missing instead of inventing it. DCF fair values are above and below
  price across the set.
- **Model:** one local model only — `muse-glimmer-1.5-30b`, served locally by vLLM at
  `http://localhost:8000/v1` (OpenAI-compatible). No second model was run, so there is no
  head-to-head winner; the comparison is first attempt vs. after-retry for the same model.
- **Date:** 2026-12-25.
- Results live in `eval/results.md` (regenerated on every run; the Findings and Threats
  sections are written by hand afterwards).

## What each column means

| Column | Meaning |
| --- | --- |
| Run success | The endpoint returned a response for the fixture (as opposed to an unreachable endpoint). |
| Valid JSON 1st | `validateReport` passed on the first attempt: schema, field lengths, verdict/confidence rules, all citations, and zero number-trace violations. |
| Valid after retry | `validateReport` passed on the first attempt or on the single permitted retry. |
| Mean trace violations 1st | Mean number of untraced numeric tokens across first-attempt reports (see below). |
| Mean trace violations after retry | Same, on the final report for each fixture. |
| Verdict plausible | The verdict fell in the fixture's expected band: bullish → `strong_buy`/`buy`, bearish → `caution`/`avoid`, neutral → `hold`. This is a band check, not a correctness judgement. |
| Citations valid | Every citation's `metric` path exists in the fact sheet and its `value` equals the fact-sheet value for that path. |
| Median / p95 latency | Wall-clock time per fixture, including the retry when one was used. |
| Tokens in/out | Sum of `prompt_tokens` / `completion_tokens` from the server's `usage` field. |
| Cost | Local inference is $0.00. The hypothetical-cloud row prices the same token counts at the rates in `eval/config.json` ($0.50/Mtok in, $2.00/Mtok out) — illustrative placeholders only; there is no hosted equivalent for this local model, so the row shows the cost *shape*, not a vendor quote. |

## How trace violations are counted

`validateReport` runs `findUntracedNumbers` (src/lib/number-trace.js) over every prose field.
Each numeric token found in the prose (percentages, dollar figures, plain numbers) is
checked against the values in the fact sheet. A token that matches no fact-sheet value is
one violation. Years (1900–2100) are always allowed, as are period labels such as
`50-day` and `200-day`. A single violation fails validation and triggers the one retry.

## Reproduce

```powershell
node --test test/*.test.js          # 309 tests, all passing
Copy-Item eval/config.example.json eval/config.json   # points at the local vLLM endpoint
node eval/run-eval.mjs              # rewrites eval/results.md
```

To compare another model, add it to `eval/config.json` (any OpenAI-compatible
`baseUrl` + `model` name); the runner reports each model separately and continues past
unreachable endpoints.
