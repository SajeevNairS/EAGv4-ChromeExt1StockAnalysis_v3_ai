# Assignment 3 — Equity Lens, the Agent

Standalone package for the third iteration. It assumes Assignment 2 is complete and tagged `v2.0-assignment-2`. It contains the tool contracts, the loop, the guardrails, the trace format, and eleven commands.

---

## 1. What the agent is for

A question no single completion can answer:

> "Compare NVDA and AMD on valuation. Which is the market pricing for more growth?"

Answering it needs the filings, the fundamentals, two discounted cash flows, return history, and a peer comparison — sequenced, with each step deciding what to do next. That is a loop, not a prompt.

Every number in the final answer must trace to a tool result. The model chooses and narrates; the tools compute.

---

## 2. Files added and changed

```
equitylens/
├── manifest.json                  UNCHANGED — confirm, do not modify
├── src/
│   ├── agent/
│   │   ├── tools.js               five tool definitions, registry, executor
│   │   ├── reply-schema.js        AgentReply validation
│   │   ├── loop.js                the loop with guardrails
│   │   ├── prompt.js              system prompt and history formatting
│   │   ├── trace.js               reasoning chain recorder
│   │   ├── answer-check.js        final-answer number traceability
│   │   └── run-live.js            binds the loop to real sources and the model
│   └── ui/
│       ├── dashboard.*            MODIFIED  (+ Agent tab)
│       └── popup.*                MODIFIED  (+ "Research this article's companies")
├── test/                          new suites for every agent module
├── docs/agent-design.md
└── samples/trace-example.md
```

**Do not touch** anything in `src/lib/` (tier one calculators and tier two schemas), `src/llm/`, or `src/sources/`. The agent consumes them through tools. A command that tries to modify a calculator is scope creep.

### Permissions

None added. Confirm rather than assume: `storage`, `activeTab`, `scripting`, and the five host permission entries. If a command proposes a new permission, stop it.

---

## 3. The five tools

| Tool | Arguments | Returns | Error message |
|---|---|---|---|
| `resolve_ticker` | `ticker` | `{ cik, name, sic, industry }` | "Ticker 'XYZ' not found in the SEC company list. Check the symbol and try again." |
| `get_fundamentals` | `cik` | metrics, health score, latest fiscal year | "No fundamentals returned for this company. Some filers report under different tags; try another ticker to confirm the data source is working." |
| `run_dcf` | `ticker`, `fcfBase`, `shares`, `netDebt`, `growth`, `discountRate` | fair value, scenarios, margin of safety | "Cannot run a valuation with these inputs: <reason>. A discount rate must exceed the terminal growth rate, and shares must be positive." |
| `get_price_history` | `ticker`, `days` | candles summary plus yearly returns and top moves | "No price data returned for this ticker. The price source may be unavailable; try again shortly." |
| `compare_peers` | `ticker`, `metrics` | peer table with the target marked | "No peer set is configured for '<TICKER>'. Available peer sets are: <list>." |

Design rules:

1. **Every tool returns a summary count or comparable field** so the model can reason about size without counting arrays.
2. **`run_dcf` returns both the fair value and the components** it used, so the model can state them and a reader can check the arithmetic.
3. **Errors are actionable.** The `compare_peers` error lists the configured peer sets, which lets the model pick a different ticker instead of retrying blindly. The `run_dcf` error states the constraint, so the model can fix its arguments.
4. **Tools never throw.** `runTool` catches everything and returns `{ ok: false, error }`.
5. **Read-only.** No tool writes, deletes, or sends anything. There is no tool that touches the user's portfolio, and no tool that can act on the world.

---

## 4. The reply format

Each step, the model returns JSON in one of two shapes:

```json
{ "thought": "I need NVDA's fundamentals before I can value it.", "action": { "tool": "resolve_ticker", "args": { "ticker": "NVDA" } } }
```

```json
{ "thought": "I have both valuations and the peer comparison.", "final": "AMD trades at a higher multiple..." }
```

- `thought` is required, non-empty, and becomes the visible reasoning chain.
- Exactly one of `action` or `final`. Both or neither is invalid.
- `action.tool` must be one of the five names; an unknown tool error lists the valid names.
- Validation failure gets one retry with the error text. A second failure ends the run with an error, not a guess.

---

## 5. The loop and its guardrails

```
messages = [system, question]
for step in 1..8:
  reply = validated model call, one retry on invalid
  if reply.final: check answer numbers, return
  result = runTool(...)                   # never throws
  append thought, call and result to history
  emit step to the UI
```

Guardrails, each one testable:

| Guardrail | Behaviour |
|---|---|
| **Step cap** | Eight steps maximum, then stop with "Stopped after 8 steps without a final answer" and the last state |
| **Read-only tools** | No tool mutates anything; enforced by the absence of such a tool, and asserted in a test that every tool is declared read-only |
| **Schema validation** | Every reply validated; one retry; never a third call |
| **Tool error recovery** | A failed tool returns an error string to the model, which may try a different approach — except the first call of a run, where a failure stops immediately rather than letting the model wander |
| **Answer traceability** | Every number in the final answer must match a number appearing in some tool result, or be a year. A failure here does not silently pass: it is reported to the user as "this answer contains figures we could not trace" and the trace is shown |
| **Abort** | A Stop button aborts the in-flight model call cleanly |
| **No portfolio access** | By construction: no tool can read holdings except through `get_fundamentals` on a ticker the user typed |

The answer traceability check is the guardrail to highlight in the write-up. It is the same idea as tier two's report check, moved from prose to a conversation, and it is what stops an agent from ending with a confident invented number.

**Known limit:** traceability proves a figure came from a tool, not that the tool was the right one to call. State that in the docs.

---

## 6. What the user sees

Agent tab in the dashboard:

1. A question box with three example questions as clickable chips.
2. A step counter reading "step 3 of 8".
3. A numbered timeline: each entry shows the thought in italics, the tool name in monospace with its arguments, and a one-line result summary, with a collapsed details element holding the full JSON. Tool errors get a muted red left border so a recovering run reads correctly.
4. A final answer block, visually distinct, with a note that every figure traces to the steps above.
5. Copy trace button exporting the whole chain as markdown, which produces `samples/trace-example.md`.
6. Stop button.

The popup gains one entry point: "Research this article's companies", which takes the tickers from the last article scan and runs the agent once per company in sequence, showing progress. This is the chain from tier two into tier three and it is optional if time is short.

---

## 7. Acceptance checklist

- [ ] A comparison question produces at least three tool calls before a final answer
- [ ] Every step's thought, tool, arguments and result are visible
- [ ] Full history is carried into every model call — verify by logging message count per step
- [ ] A tool error is displayed and the model gets a chance to recover
- [ ] The first tool call failing stops the run immediately with a readable message
- [ ] An invalid reply triggers exactly one retry, visible in the timeline
- [ ] The loop stops at eight steps with a clear message
- [ ] Stop aborts cleanly
- [ ] A final answer containing an untraceable number is flagged, not shown as fact
- [ ] No permission was added
- [ ] `samples/trace-example.md` contains a real exported trace
- [ ] Tier one and tier two still pass their suites
- [ ] `node --test test/` passes

## 8. Submission

```bash
git add -A && git commit -m "feat: agentic valuation research with five tools and guardrails"
git tag v3.0-assignment-3
git archive --format=zip --output=equity-lens-a3.zip v3.0-assignment-3
```

The write-up argument: the model plans and narrates, deterministic tools compute, the loop carries state, and guardrails bound what can go wrong. Include the trace example and one run where a tool errored and the model recovered, because that is the behaviour that distinguishes an agent from a chain of prompts.

## Sources

- [Anthropic — Building effective agents](https://www.anthropic.com/research/building-effective-agents) — loop design and tool contract guidance
