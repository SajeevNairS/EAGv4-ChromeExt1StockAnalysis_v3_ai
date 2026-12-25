# Equity Lens report benchmark

Fixtures: 18 · Date: 2026-12-25 · Local inference cost is zero.

One model was run: `muse-glimmer-1.5-30b`, served locally by vLLM at
`http://localhost:8000/v1`. No second model was compared; the comparison below is
first attempt vs. after-retry for the same model. Each model was run once per fixture
with production messages and validation, allowing exactly one retry. Local runs cost
nothing; the hypothetical-cloud rows price the same token counts at the rates
configured in `eval/config.json` (illustrative placeholders — see `docs/benchmarks.md`).

| Model | Cases | Run success | Valid JSON 1st | Valid after retry | Mean trace violations 1st | Verdict plausible | Median latency | p95 latency | Tokens in/out | Cost |
| --- | ---: | --- | --- | --- | ---: | --- | ---: | ---: | --- | --- |
| muse-glimmer-1.5-30b | 18 | 18/18 (100.0%) | 13/18 (72.2%) | 18/18 (100.0%) | 0.33 | 16/18 (88.9%) | 33380 ms | 60705 ms | 46061 / 133210 | $0.00 (local) |
| muse-glimmer-1.5-30b (at $0.5/Mtok in, $2/Mtok out) | 18 | — | — | — | — | — | — | — | 46061 / 133210 | $0.2895 |

## Detail

| Model | Mean trace violations after retry | Citations valid |
| --- | ---: | --- |
| muse-glimmer-1.5-30b | 0.00 | 18/18 (100.0%) |

## Findings

- First-attempt validity was 13/18 (72.2%); after exactly one retry it reached 18/18
  (100.0%) — the single retry recovered all 5 first-attempt failures.
- Mean number-trace violations fell from 0.33 on first attempts to 0.00 after retry, and
  citations were valid in 18/18 (100.0%) of final reports.
- Verdict plausibility was 16/18 (88.9%). Both misses were the neutral fixtures with a
  missing metric (`f17` KEST, `f18` DUNE), where the model answered `buy` instead of
  `hold` — missing data did not stop it giving a directional call.
- Median latency was 33,380 ms and p95 was 60,705 ms (18 fixtures, one run each). A
  30B reasoning model should be budgeted ~30–60 s per report in the UI.
- The hypothetical cloud cost for the full run was $0.2895 at $0.5/Mtok in and
  $2/Mtok out (46,061 in / 133,210 out tokens); local inference cost was $0.00.

## Threats to validity

- **Small sample, no repeats:** 18 fixtures, one run each, at temperature 0. The 72.2%
  first-attempt rate has a wide confidence interval (roughly ±21 percentage points at
  95%), so small differences between runs or models would not be meaningful.
- **Fixtures authored alongside the prompt:** the fixtures were built with the same
  value bands used to score verdict plausibility, so plausibility is partly optimistic
  by construction. They are not independent ground truth from real filings.
- **Plausibility is a band heuristic, not correctness:** a verdict inside its band can
  still rest on weak reasoning, and an outside-band verdict (e.g. `buy` on `f17`) may
  be defensible to a human reader. Scoring is mechanical, not a judgement of insight.
