// scripts/capture-agent-trace.mjs — run a scripted agent session through the
// real runLive() + createTrace() and print the Markdown trace to stdout.
// Use it when the local model server is down, or to sanity-check the trace
// format without a live model. The committed live trace is
// docs/agent-trace-live.md (scripts/live-verify.mjs clarify --out ...).
//
//   node scripts/capture-agent-trace.mjs > /tmp/agent-trace-scripted.md
import { runLive } from "../src/agent/run-live.js";
import { createTrace } from "../src/agent/trace.js";

const action = (tool, args) => JSON.stringify({ thought: `Call ${tool}`, action: { tool, args } });
const series = (pairs) => pairs.map(([fy, val]) => ({ fy, val }));
const replies = [
  action("resolve_ticker", { ticker: "NVDA" }),
  action("get_fundamentals", { cik: "0001045815" }),
  action("get_price_history", { ticker: "NVDA" }),
  action("run_dcf", { ticker: "NVDA", fcfBase: 75000, shares: 24700, netDebt: 1000, growth: 8, discountRate: 10, price: 465 }),
  JSON.stringify({
    thought: "I have enough evidence",
    final: "NVDA (NVIDIA Corporation) grew revenue 5.3% in 2024 and closed at 465. The DCF ran with 8% growth and a 10% discount rate.",
  }),
];

const trace = createTrace("Compare NVDA and AMD on valuation: is the DCF sensible?");
const result = await runLive({
  question: "Compare NVDA and AMD on valuation: is the DCF sensible?",
  onStep: (step) => trace.add(step),
  peerSets: {},
  deps: {
    getModelConfig: async () => ({ baseUrl: "http://localhost:8000/v1/chat/completions", model: "muse-glimmer-1.5-30b", temperature: 0 }),
    makeTransport: () => async () => replies.shift(),
    buildToolDeps: async () => ({
      fetchTickerMap: async () => ({ ok: true, map: { NVDA: { cik: "1045815", name: "NVIDIA Corporation" } } }),
      fetchSubmissions: async () => ({ ok: true, data: { sic: "3674", sicDescription: "Semiconductors and Related Devices" } }),
      assembleFundamentals: async () => ({
        ok: true,
        metrics: {
          revenue: { series: series([[2023, 304], [2024, 320]]) },
          net_income: { series: series([[2023, 48], [2024, 52]]) },
          operating_income: { series: series([[2023, 60], [2024, 80]]) },
          eps_diluted: { series: series([[2023, 2.8], [2024, 3.3]]) },
          operating_cash_flow: { series: series([[2024, 90]]) },
          capex: { series: series([[2024, 15]]) },
          cash: { series: series([[2024, 60]]) },
          debt: { series: series([[2024, 50]]) },
          equity: { series: series([[2024, 100]]) },
          shares: { series: series([[2024, 24700]]) },
        },
        latestFy: 2024,
        latestPeriod: "2024-09-30",
      }),
      fetchPrices: async () => ({ ok: true, candles: [{ date: "2024-09-30", close: 465 }] }),
      peerSets: {},
    }),
  },
});
if (result.final) trace.finalize(result.final);
const markdown = trace.toMarkdown();
const outIndex = process.argv.indexOf("--out");
if (outIndex !== -1 && process.argv[outIndex + 1]) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(process.argv[outIndex + 1], markdown, "utf8");
} else {
  process.stdout.write(markdown);
}
