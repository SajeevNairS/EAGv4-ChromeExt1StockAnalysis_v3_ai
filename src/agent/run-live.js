// src/agent/run-live.js — the only agent module that touches the real
// world: saved model settings, the streaming transport, and tier-one data
// sources. It binds those into the pure loop (src/agent/loop.js) and the
// read-only tools (src/agent/tools.js) and delegates everything else.
//
// Peer sets arrive as a plain object from the dashboard (which loads
// data/peers.json), so this module needs no fetch or chrome of its own.
// In demo mode the same tool deps are bound to the offline fixtures.
import { runAgent } from "./loop.js";
import { runTool, TOOLS } from "./tools.js";
import { checkAnswerNumbers } from "./answer-check.js";
import { makeStreamingTransport } from "../llm/client.js";
import { getModelConfig } from "../sources/settings.js";
import { fetchTickerMap, fetchSubmissions } from "../sources/sec-source.js";
import { assembleFundamentals } from "../sources/fundamentals.js";
import { fetchPrices } from "../sources/price-source.js";
import { loadPortfolio } from "../sources/portfolio-store.js";
import { loadWatchlist } from "../sources/watchlist-store.js";
import { fetchMovers } from "../sources/movers-source.js";
import { fetchNews } from "../sources/news.js";
import {
  loadDemoTickerMap,
  loadDemoSubmissions,
  assembleDemoFundamentals,
  loadDemoPrices,
} from "../sources/demo.js";

function liveToolDeps() {
  return {
    fetchTickerMap: () => fetchTickerMap(),
    fetchSubmissions: (cik) => fetchSubmissions(cik),
    assembleFundamentals: (cik) => assembleFundamentals(cik),
    fetchPrices: (ticker) => fetchPrices(ticker),
    loadHoldings: () => loadPortfolio(),
    loadWatchlist: () => loadWatchlist(),
    fetchMovers: () => fetchMovers(),
    fetchNews: (ticker, opts) => fetchNews(ticker, opts),
  };
}

function demoToolDeps() {
  let cachedMap = null;
  const tickerForCik = async (cik) => {
    if (!cachedMap) {
      const res = await loadDemoTickerMap();
      cachedMap = res?.ok ? res.map ?? {} : {};
    }
    const digits = String(cik ?? "").replace(/\D/g, "");
    for (const [ticker, entry] of Object.entries(cachedMap ?? {})) {
      if (String(entry?.cik ?? "").replace(/\D/g, "") === digits) return ticker;
    }
    return null;
  };
  return {
    fetchTickerMap: () => loadDemoTickerMap(),
    fetchSubmissions: async (cik) => {
      const ticker = await tickerForCik(cik);
      return ticker ? loadDemoSubmissions(ticker) : { ok: false, reason: "no_demo_data" };
    },
    assembleFundamentals: async (cik) => {
      const ticker = await tickerForCik(cik);
      return ticker ? assembleDemoFundamentals(ticker) : { ok: false, reason: "no_demo_data" };
    },
    fetchPrices: (ticker) => loadDemoPrices(ticker),
    loadHoldings: () => loadPortfolio(),
    loadWatchlist: () => loadWatchlist(),
    fetchMovers: () => fetchMovers({ fetchFn: (ticker) => loadDemoPrices(ticker) }),
    // Demo mode makes no network calls; news is reported unavailable
    // (not empty) so the agent says so instead of claiming no news.
    fetchNews: async (ticker) => ({
      ok: true, ticker, company: [], macro: [], sources: [],
      unavailable: [{ feed: "news", name: "News feeds", reason: "demo_mode" }], demo: true,
    }),
  };
}

// Promisify the streaming transport: resolve with the full reply, reject on
// a real error or when the run is stopped, so the loop always settles.
// `onUsage` forwards each server usage frame (stream_options) to the caller
// so token counts survive the transport boundary; `usageCount` (when given)
// is incremented once per model call, including calls that fail.
function makeLlm(transport, signal, onUsage, usageCount) {
  return async ({ messages }) => {
    usageCount?.();
    const request = transport(messages, { signal, onUsage });
    if (!signal) return { text: await request };
    return Promise.race([
      request.then((text) => ({ text })),
      new Promise((_, reject) => {
        if (signal.aborted) reject(new Error("Stopped."));
        else signal.addEventListener("abort", () => reject(new Error("Stopped.")), { once: true });
      }),
    ]);
  };
}

// Accumulate per-call usage frames into run totals. A server that does not
// send usage frames leaves the counts at zero; `calls` still reflects how
// many model calls the run made.
function createUsageTracker() {
  const totals = { calls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, maxPromptTokens: 0 };
  const finite = (n) => (Number.isFinite(n) ? n : 0);
  return {
    totals,
    countCall: () => { totals.calls += 1; },
    record: (usage) => {
      if (!usage || typeof usage !== "object") return;
      totals.promptTokens += finite(usage.prompt_tokens);
      totals.completionTokens += finite(usage.completion_tokens);
      totals.totalTokens += finite(usage.total_tokens);
      totals.maxPromptTokens = Math.max(totals.maxPromptTokens, finite(usage.prompt_tokens));
    },
  };
}

export async function runLive({ question, onStep, onClarify, signal, peerSets, demo = false, deps: overrides, context, history, getCurrentAnalysis } = {}) {
  const getConfig = overrides?.getModelConfig ?? getModelConfig;
  const settings = await getConfig();
  if (!settings?.model) {
    return {
      final: null,
      steps: [],
      stopped: "no_model",
      error: "No local model configured. Set the model name in Settings (for this project: http://localhost:8000/v1/chat/completions, model muse-glimmer-1.5-30b) and make sure the server is running.",
      answerWarning: null,
      retries: 0,
      usage: null,
    };
  }
  const transport = overrides?.makeTransport
    ? overrides.makeTransport(settings)
    : makeStreamingTransport({ settings });
  const toolDeps = overrides?.buildToolDeps
    ? await overrides.buildToolDeps({ demo, peerSets })
    : { ...(demo ? demoToolDeps() : liveToolDeps()), peerSets: peerSets ?? {} };
  // The dashboard supplies its loaded analysis (state, current DCF
  // inputs, retained report) so get_current_analysis can answer from
  // what the tabs rendered instead of re-fetching it.
  if (typeof getCurrentAnalysis === "function") toolDeps.getCurrentAnalysis = getCurrentAnalysis;
  const usage = createUsageTracker();
  const result = await runAgent({
    question,
    llm: makeLlm(transport, signal, usage.record, usage.countCall),
    tools: (name, args) => runTool(name, args, toolDeps),
    onStep,
    onClarify,
    signal,
    toolNames: TOOLS.map((t) => t.name),
    context,
    history,
    checkAnswer: (finalText, steps) => checkAnswerNumbers(finalText, steps),
  });
  result.usage = { ...usage.totals };
  return result;
}
