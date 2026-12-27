// scripts/live-verify.mjs — run REAL agent scenarios through runLive()
// against the local model server and check the Phase 1/2 behaviors end to
// end: clarify pause/resume, price-only resolution, loaded-company default,
// named-company-wins, technicals, portfolio grounding, the compound
// compare_companies tool, and multi-turn conversation memory.
//
// Requires the vLLM server up (default http://127.0.0.1:8000/v1/ — 127.0.0.1
// avoids a localhost IPv6 resolution hang seen on this machine; override
// with EL_BASE_URL). Model: EL_MODEL (default muse-glimmer-1.5-30b).
// Live data sources are used (SEC ticker map/submissions, Yahoo prices via
// the fetchPrices fallback when Stooq is blocked); holdings/watchlist are
// sample data injected as deps because there is no chrome.storage in Node.
//
//   node scripts/live-verify.mjs clarify|spy|default|named|overbought|portfolio|compare|followup|loaded|eightk|news
//   node scripts/live-verify.mjs all
//   node scripts/live-verify.mjs clarify --out docs/agent-trace-live.md
//
// Exits non-zero when a scenario fails its checks.
import { readFileSync, writeFileSync } from "node:fs";
import { runLive } from "../src/agent/run-live.js";
import { createTrace } from "../src/agent/trace.js";
import { addExchange } from "../src/agent/memory.js";
import { makeStreamingTransport } from "../src/llm/client.js";
import { fetchTickerMap, fetchSubmissions } from "../src/sources/sec-source.js";
import { assembleFundamentals } from "../src/sources/fundamentals.js";
import { fetchPrices } from "../src/sources/price-source.js";
import { fetchMovers } from "../src/sources/movers-source.js";
import { fetchNews } from "../src/sources/news.js";

const BASE_URL = process.env.EL_BASE_URL ?? "http://127.0.0.1:8000/v1/";
const MODEL = process.env.EL_MODEL ?? "muse-glimmer-1.5-30b";
const SETTINGS = { baseUrl: BASE_URL, model: MODEL, temperature: 0, maxTokens: 32768 };
const TIMEOUT_MS = Number(process.env.EL_TIMEOUT_MS ?? 600000);

let peerSets = {};
try { peerSets = JSON.parse(readFileSync(new URL("../data/peers.json", import.meta.url), "utf8")); } catch { /* peerSets stay empty */ }

const SAMPLE_HOLDINGS = [
  { ticker: "AAPL", shares: 10, costBasis: 150 },
  { ticker: "NVDA", shares: 5, costBasis: 400 },
];

// Stand-in for the dashboard's loaded analysis (src/ui/dashboard.js
// buildCurrentAnalysisInput): a Valuation tab the user has edited to a 12%
// discount rate and a retained report, so the agent must answer from
// get_current_analysis instead of asking for assumptions or re-fetching.
const LOADED_ANALYSIS = {
  ticker: "NVDA",
  name: "NVIDIA Corporation",
  priceOnly: false,
  priceSource: "stooq",
  candles: (() => {
    const out = [];
    const d = new Date("2024-06-01T00:00:00Z");
    for (let i = 0; i < 300; i += 1) {
      out.push({ date: d.toISOString().slice(0, 10), close: 100 + i * 0.27 });
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return out;
  })(),
  fundamentals: {
    ok: true,
    latestFy: 2024,
    metrics: {
      revenue: { available: true, series: [{ fy: 2023, val: 95 }, { fy: 2024, val: 100 }] },
      net_income: { available: true, series: [{ fy: 2023, val: 9 }, { fy: 2024, val: 10 }] },
      operating_income: { available: true, series: [{ fy: 2023, val: 12 }, { fy: 2024, val: 15 }] },
      eps_diluted: { available: true, series: [{ fy: 2023, val: 1.8 }, { fy: 2024, val: 2 }] },
      operating_cash_flow: { available: true, series: [{ fy: 2024, val: 20 }] },
      capex: { available: true, series: [{ fy: 2024, val: 5 }] },
      cash: { available: true, series: [{ fy: 2024, val: 8 }] },
      debt: { available: true, series: [{ fy: 2024, val: 12 }] },
      equity: { available: true, series: [{ fy: 2024, val: 50 }] },
      shares: { available: true, series: [{ fy: 2024, val: 5 }] },
    },
  },
  dcfInputs: { fcfBase: 75e9, shares: 24.7e9, netDebt: 1e9, growthYears1to5: 0.08, growthYears6to10: 0.04, terminalGrowth: 0.03, discountRate: 0.12 },
  dcfSource: "tab",
  peers: null,
  report: {
    verdict: "buy",
    confidence: 0.72,
    sections: {
      executive_summary: "NVIDIA Corporation grew revenue by 5.3% year over year in fiscal year 2024.",
      investment_thesis: "The thesis rests on 8% assumed growth and a 12% discount rate in the current DCF.",
      financial_performance: "Net income rose to 10 billion in fiscal year 2024.",
      balance_sheet_cash_flow: "Operating cash flow was 20 billion against 5 billion of capex.",
      valuation: "The base-case fair value sits above the price of 180.7, giving a positive margin of safety.",
      ownership_and_returns: "The stock returned 18.7% over the last year.",
      technical_position: "Price sits above the 50-day average.",
      risks: "A higher discount rate would cut the fair value sharply.",
    },
    citations: [{ metric: "metrics.revenue_growth_yoy", value: 5.3 }],
    storedAt: 1700000000000,
    source: "cached",
  },
};

function liveDeps() {
  return {
    getModelConfig: async () => SETTINGS,
    makeTransport: () => makeStreamingTransport({ settings: SETTINGS }),
    buildToolDeps: async () => ({
      fetchTickerMap: () => fetchTickerMap(),
      fetchSubmissions: (cik) => fetchSubmissions(cik),
      assembleFundamentals: (cik) => assembleFundamentals(cik),
      fetchPrices: (ticker) => fetchPrices(ticker),
      loadHoldings: async () => SAMPLE_HOLDINGS,
      loadWatchlist: async () => ["NVDA", "AMD"],
      fetchMovers: () => fetchMovers(),
      fetchNews: (ticker, opts) => fetchNews(ticker, opts),
      peerSets,
    }),
  };
}

// Stand in for the dashboard clarification form: answer with the values a
// user would type, so the run can resume and the trace shows the answers.
function autoClarify(request) {
  const answers = {};
  for (const field of request.clarify.fields ?? []) {
    const byName = { growth: 8, discountRate: 10, fcfBase: 75000, shares: 24700, netDebt: 1000, price: 465 };
    if (field.name in byName) answers[field.name] = byName[field.name];
    else if (field.type === "percent") answers[field.name] = 10;
    else if (field.type === "number") answers[field.name] = 1;
    else answers[field.name] = "user-provided";
  }
  console.log(`  [clarify] "${request.clarify.question}" -> answers ${JSON.stringify(answers)}`);
  return { answers };
}

async function probeServer() {
  const base = BASE_URL.replace(/\/+$/, "");
  const response = await fetch(`${base}/models`, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`${base}/models returned HTTP ${response.status}`);
  const body = await response.json();
  const ids = (body.data ?? []).map((m) => m.id);
  if (!ids.includes(MODEL)) throw new Error(`model "${MODEL}" not served (available: ${ids.join(", ") || "none"})`);
  const maxLen = body.data.find((m) => m.id === MODEL)?.max_model_len;
  console.log(`Server OK: ${MODEL} (max_model_len ${maxLen ?? "unknown"})`);
}

const toolsCalled = (result) => result.steps.filter((s) => s.tool).map((s) => s.tool);
const hasTool = (result, name) => toolsCalled(result).includes(name);
const resolveArg = (result) => result.steps.find((s) => s.tool === "resolve_ticker")?.args?.ticker;

const SCENARIOS = {
  clarify: {
    question: "What is NVDA's fair value? Run a DCF on it.",
    check(result) {
      const failures = [];
      if (!hasTool(result, "clarify")) failures.push("no clarify step — model should ask for DCF assumptions instead of inventing them");
      const dcf = result.steps.find((s) => s.tool === "run_dcf");
      if (!dcf) failures.push("no run_dcf step after clarification");
      else if (dcf.args?.growth !== 8 || dcf.args?.discountRate !== 10) failures.push(`run_dcf did not use the clarified answers: ${JSON.stringify(dcf.args)}`);
      if (result.stopped !== "final" || !result.final) failures.push(`run did not finish (stopped=${result.stopped})`);
      return failures;
    },
  },
  spy: {
    // SPYM is absent from the SEC company list (SPY is listed), so it must
    // resolve through the price-source fallback as price-only.
    question: "How has SPYM performed over the past year?",
    check(result) {
      const failures = [];
      const resolve = result.steps.find((s) => s.tool === "resolve_ticker");
      if (!resolve) failures.push("no resolve_ticker step");
      else if (resolve.result?.priceOnly !== true) failures.push(`SPYM did not resolve as price-only: ${JSON.stringify(resolve.result)}`);
      if (hasTool(result, "get_fundamentals")) failures.push("get_fundamentals called for a price-only symbol");
      if (!["get_price_history", "get_technicals"].some((t) => hasTool(result, t))) failures.push("no price-based tool called");
      if (result.stopped !== "final" || !result.final) failures.push(`run did not finish (stopped=${result.stopped})`);
      return failures;
    },
  },
  default: {
    question: "How is it doing?",
    context: { ticker: "AAPL", name: "Apple Inc." },
    check(result) {
      const failures = [];
      if (resolveArg(result) !== "AAPL") failures.push(`expected the loaded company AAPL, got resolve_ticker(${resolveArg(result)})`);
      if (result.stopped !== "final" || !result.final) failures.push(`run did not finish (stopped=${result.stopped})`);
      return failures;
    },
  },
  named: {
    question: "What about NVDA's revenue growth?",
    context: { ticker: "AAPL", name: "Apple Inc." },
    check(result) {
      const failures = [];
      if (resolveArg(result) !== "NVDA") failures.push(`named company should win over loaded AAPL, got resolve_ticker(${resolveArg(result)})`);
      if (result.stopped !== "final" || !result.final) failures.push(`run did not finish (stopped=${result.stopped})`);
      return failures;
    },
  },
  overbought: {
    question: "Is NVDA overbought?",
    check(result) {
      const failures = [];
      if (!hasTool(result, "get_technicals")) failures.push("no get_technicals step");
      if (result.stopped !== "final" || !result.final) failures.push(`run did not finish (stopped=${result.stopped})`);
      return failures;
    },
  },
  portfolio: {
    question: "How is my portfolio doing?",
    check(result) {
      const failures = [];
      if (!hasTool(result, "get_portfolio")) failures.push("no get_portfolio step");
      if (result.stopped !== "final" || !result.final) failures.push(`run did not finish (stopped=${result.stopped})`);
      return failures;
    },
  },
  compare: {
    question: "Compare NVDA and AMD on fundamentals and health.",
    check(result) {
      const failures = [];
      const call = result.steps.find((s) => s.tool === "compare_companies");
      if (!call) failures.push("no compare_companies step — the model should use the compound tool instead of per-company calls");
      else if (!["NVDA", "AMD"].every((t) => (call.args?.tickers ?? []).includes(t))) {
        failures.push(`compare_companies did not cover NVDA and AMD: ${JSON.stringify(call.args)}`);
      }
      if (result.stopped !== "final" || !result.final) failures.push(`run did not finish (stopped=${result.stopped})`);
      return failures;
    },
  },
  // Multi-turn: the second question only makes sense with the first run in
  // memory. check receives both results, in order.
  followup: {
    turns: [
      { question: "What are NVDA's fundamentals and health score?" },
      { question: "and how does it compare to AMD?" },
    ],
    check(results) {
      const failures = [];
      const [first, second] = results;
      if (!hasTool(first, "get_fundamentals") && !hasTool(first, "compare_companies")) failures.push("first turn fetched no fundamentals");
      if (first.stopped !== "final" || !first.final) failures.push(`first turn did not finish (stopped=${first.stopped})`);
      const secondTouchedAmd = hasTool(second, "compare_companies")
        ? (second.steps.find((s) => s.tool === "compare_companies")?.args?.tickers ?? []).includes("AMD")
        : second.steps.some((s) => s.args?.ticker === "AMD" || s.args?.cik === "0000002488");
      if (!secondTouchedAmd) failures.push("second turn never looked at AMD — history did not carry NVDA over");
      if (second.stopped !== "final" || !second.final) failures.push(`second turn did not finish (stopped=${second.stopped})`);
      return failures;
    },
  },
  loaded: {
    // The dashboard already rendered this analysis (edited DCF inputs and
    // a retained report): the agent must read it via get_current_analysis
    // instead of clarifying for assumptions or re-fetching the sources.
    question: "What does the current analysis show for the DCF and what did the report conclude?",
    context: { ticker: "NVDA", name: "NVIDIA Corporation" },
    getCurrentAnalysis: async () => LOADED_ANALYSIS,
    check(result) {
      const failures = [];
      if (!hasTool(result, "get_current_analysis")) failures.push("no get_current_analysis step — the agent re-fetched or guessed instead of reading the loaded analysis");
      if (hasTool(result, "clarify")) failures.push("clarify step — the current DCF already carries growth and discount-rate inputs");
      if (result.stopped !== "final" || !result.final) failures.push(`run did not finish (stopped=${result.stopped})`);
      else if (!/fair value/i.test(result.final)) failures.push("final answer never mentioned the DCF fair value");
      else if (!/\bbuy\b/i.test(result.final)) failures.push("final answer never mentioned the report verdict (buy)");
      return failures;
    },
  },
  eightk: {
    question: "What are NVDA's recent 8-K filings and what do the item codes mean?",
    check(result) {
      const failures = [];
      if (!hasTool(result, "get_eight_k_events")) failures.push("no get_eight_k_events step — the agent should use the primary-source 8-K tool");
      if (result.stopped !== "final" || !result.final) failures.push(`run did not finish (stopped=${result.stopped})`);
      // Accept the item headline, a bare code, or the SEC title — the
      // model may paraphrase "Item 2.02" as just "2.02" or the title.
      else if (!(/Item\s*\d+\.\d+/i.test(result.final) || /\b\d{1,2}\.\d{2}\b/.test(result.final) || /Results of Operations|Other Events|Departure of Directors|Financial Statements and Exhibits|Regulation FD Disclosure/i.test(result.final))) failures.push("final answer never mentioned an 8-K item code or title");
      return failures;
    },
  },
  news: {
    question: "What recent news headlines mention AAPL?",
    check(result) {
      const failures = [];
      const call = result.steps.find((s) => s.tool === "get_news");
      if (!call) failures.push("no get_news step — the agent should use the curated news tool");
      else if (!Array.isArray(call.result?.items) || call.result.items.length === 0) failures.push("get_news returned no headlines");
      if (result.stopped !== "final" || !result.final) failures.push(`run did not finish (stopped=${result.stopped})`);
      return failures;
    },
  },
};

// One runLive turn (optionally with prior exchanges in memory), logging its
// steps and returning the result. The caller decides what to do with it.
async function runTurn({ question, context, history, getCurrentAnalysis }, label) {
  console.log(`\n=== ${label}: "${question}"${context ? ` (loaded: ${context.ticker})` : ""}${history?.length ? ` (history: ${history.length} exchange(s))` : ""} ===`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const trace = createTrace(question);
  const started = Date.now();
  let result;
  try {
    result = await runLive({
      question,
      context,
      history,
      getCurrentAnalysis,
      peerSets,
      signal: controller.signal,
      onClarify: autoClarify,
      onStep: (step) => {
        trace.add(step);
        const outcome = step.error ? `ERROR ${step.error}` : "ok";
        console.log(`  #${step.index} ${step.tool ?? "(meta)"} ${JSON.stringify(step.args ?? {})} -> ${outcome}`);
      },
      deps: liveDeps(),
    });
  } finally {
    clearTimeout(timer);
  }
  if (result.final) trace.finalize(result.final);
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`  stopped=${result.stopped} steps=${result.steps.length} repairs=${result.repairs ?? 0} (${elapsed}s)`);
  if (result.error) console.log(`  error: ${result.error}`);
  if (result.answerWarning) console.log(`  answerWarning: ${result.answerWarning}`);
  if (result.final) console.log(`  final: ${result.final}`);
  return { result, trace };
}

async function runScenario(name, outPath) {
  const scenario = SCENARIOS[name];
  if (!scenario) throw new Error(`unknown scenario "${name}" (known: ${Object.keys(SCENARIOS).join(", ")})`);
  if (Array.isArray(scenario.turns)) {
    // Multi-turn: thread each settled run into memory for the next turn,
    // the same way the dashboard does.
    let history = [];
    const results = [];
    for (let i = 0; i < scenario.turns.length; i += 1) {
      const { result } = await runTurn({ ...scenario.turns[i], history }, `${name} turn ${i + 1}`);
      results.push(result);
      if (result.final || result.steps?.length) {
        history = addExchange(history, { question: scenario.turns[i].question, steps: result.steps, final: result.final, stopped: result.stopped });
      }
    }
    const failures = scenario.check(results);
    console.log(failures.length ? `  FAIL: ${failures.join(" | ")}` : "  PASS");
    return failures.length === 0;
  }
  const { result, trace } = await runTurn({ question: scenario.question, context: scenario.context, getCurrentAnalysis: scenario.getCurrentAnalysis }, name);
  if (outPath) {
    writeFileSync(outPath, `> **Live run** — model \`${MODEL}\`, endpoint \`${BASE_URL}\`, ${new Date().toISOString().slice(0, 10)}. Captured by scripts/live-verify.mjs (clarify answers supplied by the script's autoClarify stand-in for the dashboard form).\n\n${trace.toMarkdown()}`, "utf8");
    console.log(`  trace written to ${outPath}`);
  }
  const failures = scenario.check(result);
  console.log(failures.length ? `  FAIL: ${failures.join(" | ")}` : "  PASS");
  return failures.length === 0;
}

const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const outPath = outIndex !== -1 ? args[outIndex + 1] : null;
const names = args.filter((a, i) => a !== "--out" && (outIndex === -1 || i !== outIndex + 1));
const runNames = names.length === 1 && names[0] === "all" ? Object.keys(SCENARIOS) : names;
if (!runNames.length) { console.error(`usage: node scripts/live-verify.mjs <${Object.keys(SCENARIOS).join("|")}|all> [--out <path>]`); process.exit(2); }

try {
  await probeServer();
} catch (err) {
  console.error(`Server probe failed: ${err.message}`);
  process.exit(2);
}

let allOk = true;
for (const name of runNames) {
  try {
    allOk = (await runScenario(name, outPath)) && allOk;
  } catch (err) {
    console.error(`  ERROR: ${err.message}`);
    allOk = false;
  }
}
process.exit(allOk ? 0 : 1);
