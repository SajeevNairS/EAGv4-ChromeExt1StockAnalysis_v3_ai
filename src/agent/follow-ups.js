// src/agent/follow-ups.js — suggested follow-up questions after a final
// answer, derived from the tools the run actually used. Pure and
// template-based: no model call, no I/O — the dashboard renders the
// returned questions as clickable chips. Pure apart from the injected
// step list, so it is fully testable with fakes.
export const FOLLOW_UP_LIMIT = 3;

// The ticker a run was about: prefer the last ticker-bearing tool call,
// fall back to the company loaded in the dashboard (if supplied).
function runTicker(steps, fallback) {
  const list = Array.isArray(steps) ? steps : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const ticker = list[i]?.args?.ticker;
    if (typeof ticker === "string" && ticker.trim() !== "") return ticker.trim().toUpperCase();
  }
  return typeof fallback === "string" && fallback.trim() !== "" ? fallback.trim().toUpperCase() : null;
}

export function suggestFollowUps({ question, steps, ticker: fallbackTicker } = {}) {
  const used = new Set();
  for (const step of Array.isArray(steps) ? steps : []) {
    if (step && typeof step.tool === "string" && !step.error) used.add(step.tool);
  }
  const ticker = runTicker(steps, fallbackTicker);
  const ownQuestion = typeof question === "string" ? question.trim().toLowerCase() : "";
  const suggestions = [];
  const push = (text) => {
    if (!text || suggestions.length >= FOLLOW_UP_LIMIT) return;
    const key = text.trim().toLowerCase();
    if (key === ownQuestion || suggestions.some((s) => s.toLowerCase() === key)) return;
    suggestions.push(text);
  };
  // Compound-tool runs invite the other half of the comparison first.
  if (used.has("compare_companies") && !used.has("compare_dcfs")) {
    push("Run DCF valuations for these companies on the same growth and discount rate");
  }
  // A run answered from the loaded analysis invites the peer view next.
  if (used.has("get_current_analysis") && ticker && !used.has("compare_peers")) {
    push(`How do ${ticker}'s peers compare on valuation?`);
  }
  if (used.has("compare_dcfs") && !used.has("get_dcf_sensitivity") && ticker) {
    push(`Show a DCF sensitivity grid for ${ticker} around those assumptions`);
  }
  // Candidates in priority order; each yields null when the topic is
  // already covered by this run or needs a ticker we do not have.
  if (ticker) {
    if (used.has("run_dcf") && !used.has("get_dcf_sensitivity")) {
      push(`Show a DCF sensitivity grid for ${ticker} around those assumptions`);
    }
    if (used.has("get_dcf_sensitivity") && !used.has("compare_peers")) {
      push(`How do ${ticker}'s peers compare on valuation?`);
    }
    if (used.has("get_technicals") && !used.has("get_seasonality")) {
      push(`What does ${ticker}'s price seasonality look like?`);
    }
    if ((used.has("get_fundamentals") || used.has("get_price_history") || used.has("get_recent_filings")) && !used.has("get_technicals")) {
      push(`Is ${ticker} overbought or breaking down?`);
    }
    if (used.has("get_price_history") && !used.has("get_seasonality")) {
      push(`What does ${ticker}'s price seasonality look like?`);
    }
    if (used.has("compare_peers") && !used.has("run_dcf")) {
      push(`Run a DCF valuation for ${ticker}`);
    }
    if (used.has("resolve_ticker") && !used.has("get_fundamentals")) {
      push(`What are ${ticker}'s fundamentals and health score?`);
    }
    if (!used.has("get_fundamentals")) {
      push(`What are ${ticker}'s fundamentals and health score?`);
    }
  }
  if (used.has("get_portfolio") || used.has("get_watchlist")) {
    push("Any new filings for my holdings?");
    push("What is moving in the market today?");
  }
  if (used.has("get_market_movers")) {
    // Point at the top gainer from the movers result instead of repeating
    // the movers question itself.
    const gainer = (Array.isArray(steps) ? steps : []).find((s) => s?.tool === "get_market_movers" && !s.error)?.result?.gainers?.[0]?.ticker;
    if (typeof gainer === "string" && gainer) push(`What are the fundamentals of ${gainer.toUpperCase()}?`);
    push("Any new filings for my holdings?");
  }
  if (used.has("get_recent_filings") && !used.has("get_technicals") && ticker) {
    push(`Is ${ticker} overbought or breaking down?`);
  }
  if (used.has("get_eight_k_events") && !used.has("get_news") && ticker) {
    push(`What recent news headlines mention ${ticker}?`);
  }
  if (used.has("get_news") && !used.has("get_eight_k_events") && ticker) {
    push(`What are ${ticker}'s recent 8-K filings and item headlines?`);
  }
  if (ticker && !used.has("get_price_history")) {
    push(`What is ${ticker}'s price history over the last year?`);
  }
  // Last resort: a single neutral prompt for runs with no usable context.
  if (suggestions.length === 0) {
    push(ticker ? `What are ${ticker}'s fundamentals and health score?` : "What is moving in the market today?");
  }
  return suggestions;
}
