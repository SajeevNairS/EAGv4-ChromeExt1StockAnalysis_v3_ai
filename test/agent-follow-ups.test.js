import { test } from "node:test";
import assert from "node:assert/strict";
import { suggestFollowUps, FOLLOW_UP_LIMIT } from "../src/agent/follow-ups.js";

const step = (tool, args = {}, result = null, error = null) => ({ index: 1, thought: "t", tool, args, result, error, cached: false });

test("follow-ups: after a DCF run the first chip asks for a sensitivity grid", () => {
  const chips = suggestFollowUps({
    question: "Run a DCF on NVDA",
    steps: [step("run_dcf", { ticker: "NVDA", growth: 8, discountRate: 10 }, { fairValue: 20.5 })],
  });
  assert.equal(chips[0], "Show a DCF sensitivity grid for NVDA around those assumptions");
  assert.ok(chips.length >= 2);
});

test("follow-ups: a sensitivity run points at peers instead of repeating the grid", () => {
  const chips = suggestFollowUps({
    question: "DCF sensitivity for NVDA",
    steps: [step("get_dcf_sensitivity", { ticker: "NVDA" }, { rows: [] })],
  });
  assert.ok(chips.includes("How do NVDA's peers compare on valuation?"));
  assert.ok(!chips.some((c) => /sensitivity/i.test(c)));
});

test("follow-ups: technicals suggest seasonality, not another technicals question", () => {
  const chips = suggestFollowUps({
    question: "Is NVDA overbought?",
    steps: [step("get_technicals", { ticker: "NVDA" }, { rsi: 71 })],
  });
  assert.ok(chips.includes("What does NVDA's price seasonality look like?"));
  assert.ok(!chips.some((c) => /overbought|breaking down/i.test(c)));
});

test("follow-ups: fundamentals suggest technicals and use the args ticker", () => {
  const chips = suggestFollowUps({
    question: "How is NVDA doing?",
    steps: [step("resolve_ticker", { ticker: "nvda" }, { cik: "0001045815" }), step("get_fundamentals", { cik: "0001045815" }, {})],
  });
  assert.ok(chips.includes("Is NVDA overbought or breaking down?"));
});

test("follow-ups: a portfolio run suggests filings for the holdings", () => {
  const chips = suggestFollowUps({
    question: "How is my portfolio doing?",
    steps: [step("get_portfolio", {}, { count: 2 })],
  });
  assert.equal(chips[0], "Any new filings for my holdings?");
});

test("follow-ups: movers point at the top gainer's fundamentals", () => {
  const chips = suggestFollowUps({
    question: "What is moving today?",
    steps: [step("get_market_movers", {}, { gainers: [{ ticker: "amd" }], losers: [], mostActive: [] })],
  });
  assert.equal(chips[0], "What are the fundamentals of AMD?");
});

test("follow-ups: failed steps do not count as coverage", () => {
  const chips = suggestFollowUps({
    question: "NVDA fundamentals?",
    steps: [step("get_fundamentals", { cik: "0001045815" }, null, "SEC timed out")],
    ticker: "NVDA",
  });
  assert.ok(chips.includes("What are NVDA's fundamentals and health score?"), "the failed call should still be offered");
  assert.ok(!chips.includes("Is NVDA overbought or breaking down?") || chips.length <= FOLLOW_UP_LIMIT);
});

test("follow-ups: capped at FOLLOW_UP_LIMIT, deduped, and never repeats the question", () => {
  const chips = suggestFollowUps({
    question: "Show a DCF sensitivity grid for NVDA around those assumptions",
    steps: [
      step("run_dcf", { ticker: "NVDA" }, {}),
      step("get_fundamentals", { cik: "0001045815" }, {}),
      step("get_portfolio", {}, {}),
    ],
  });
  assert.ok(chips.length <= FOLLOW_UP_LIMIT);
  assert.equal(new Set(chips.map((c) => c.toLowerCase())).size, chips.length);
  assert.ok(!chips.includes("Show a DCF sensitivity grid for NVDA around those assumptions"));
});

test("follow-ups: no steps and no ticker falls back to the market question", () => {
  assert.deepEqual(suggestFollowUps({ question: "Hello" }), ["What is moving in the market today?"]);
  assert.deepEqual(suggestFollowUps({}), ["What is moving in the market today?"]);
});

test("follow-ups: the dashboard ticker is the fallback when steps carry none", () => {
  const chips = suggestFollowUps({ question: "How is it doing?", steps: [], ticker: "aapl" });
  assert.ok(chips.includes("What are AAPL's fundamentals and health score?"));
});

test("follow-ups: repeated identical steps do not duplicate chips", () => {
  const chips = suggestFollowUps({
    question: "NVDA technicals?",
    steps: [step("get_technicals", { ticker: "NVDA" }, {}), step("get_technicals", { ticker: "NVDA" }, {})],
  });
  assert.equal(chips.filter((c) => c.includes("seasonality")).length, 1);
});

test("follow-ups: a compare_companies run invites compare_dcfs next", () => {
  const chips = suggestFollowUps({
    question: "Compare NVDA and AMD",
    steps: [step("compare_companies", { tickers: ["NVDA", "AMD"] }, { count: 2 })],
    ticker: "NVDA",
  });
  assert.equal(chips[0], "Run DCF valuations for these companies on the same growth and discount rate");
});

test("follow-ups: a compare_dcfs run invites a sensitivity grid for the loaded ticker", () => {
  const chips = suggestFollowUps({
    question: "DCF for NVDA and AMD",
    steps: [step("compare_dcfs", { tickers: ["NVDA", "AMD"], growth: 8, discountRate: 10 }, { count: 2 })],
    ticker: "NVDA",
  });
  assert.equal(chips[0], "Show a DCF sensitivity grid for NVDA around those assumptions");

test("follow-ups: a get_current_analysis run invites the peer comparison", () => {
  const chips = suggestFollowUps({
    question: "What does the current analysis say about the DCF?",
    steps: [step("get_current_analysis", {}, { company: { ticker: "NVDA" } })],
    ticker: "NVDA",
  });
  assert.ok(chips.includes("How do NVDA's peers compare on valuation?"));
});

});
