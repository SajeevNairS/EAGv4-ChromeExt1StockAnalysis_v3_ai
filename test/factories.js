// Shared test fixtures for the LLM modules: a fact sheet built through
// buildFactSheet and a report that validates against it.
import { buildFactSheet } from "../src/lib/fact-sheet.js";

export function buildTestFactSheet() {
  return buildFactSheet({
    ticker: "acme",
    name: "Acme Corp",
    fiscalYear: 2024,
    metrics: {
      revenue_growth_yoy: { value: 6.14, unit: "percent" },
      net_margin: { value: 24.3, unit: "percent" },
      operating_margin: { value: 25, unit: "percent" },
      eps_diluted: { value: 6.75, unit: "usd" },
      free_cash_flow: { value: 75800000000, unit: "usd" },
      debt_to_equity: { value: 0.5, unit: "ratio" },
    },
    health: {
      score: 5,
      total: 6,
      label: "healthy",
      criteria: [
        { name: "Net margin", threshold: "> 0%", actual: 24.3, passed: true },
        { name: "Debt to equity", threshold: "< 1", actual: 0.5, passed: true },
      ],
    },
    dcf: {
      fairValue: 214.5,
      price: 189.2,
      marginOfSafetyPct: 11.8,
      scenarios: {
        bear: { fairValue: 175.4, marginOfSafetyPct: -7.3 },
        base: { fairValue: 214.5, marginOfSafetyPct: 11.8 },
        bull: { fairValue: 260.1, marginOfSafetyPct: 21.3 },
      },
    },
    technicals: { rsi: 58.4, aboveMa50: true, aboveMa200: true, rangePositionPct: 62 },
    returns: {
      oneYearPct: 18.2,
      threeYearCagrPct: 9.8,
      bestMonth: { month: "Nov", meanPct: 1.4 },
      worstMonth: { month: "Feb", meanPct: -1.1 },
    },
  });
}

export function buildValidReport(sheet = buildTestFactSheet()) {
  return {
    executive_summary: `Acme Corp grew revenue by 6.1% year over year in fiscal year 2024, with a net margin of 24.3% and a health score of 5 of 6. The base-case fair value of 214.5 sits above the price of 189.2, giving a margin of safety of 11.8%.`,
    investment_thesis: `The case for Acme rests on steady earnings power: diluted EPS of 6.75, an operating margin of 25%, and free cash flow that was positive in the latest fiscal year. The DCF base case supports the current price, while the bear case of 175.4 marks the downside if growth disappoints.`,
    financial_performance: `Revenue grew 6.1% year over year and diluted EPS reached 6.75. Net margin was 24.3% and operating margin was 25%, so profitability held up even as growth slowed in fiscal year 2024.`,
    balance_sheet_cash_flow: `Free cash flow was positive in the latest fiscal year and debt to equity stood at 0.5, a modest level for a company of this size. The health score of 5 of 6 reflects that balance sheet strength alongside the profit margins reported above.`,
    valuation: `The base-case DCF fair value is 214.5 against a price of 189.2, a margin of safety of 11.8%. The bear case is 175.4 and the bull case is 260.1, so the valuation range is wide and depends heavily on whether growth holds.`,
    ownership_and_returns: `The share returned 18.2% over one year and compounded at 9.8% over three years. November is the strongest month on average at 1.4%, and February the weakest at -1.1%.`,
    technical_position: `RSI reads 58.4, above both the 50-day and 200-day moving averages, and the price sits at 62% of its recent range. The technical picture is constructive but not stretched by these measures.`,
    risks: `Growth of 6.1% is modest, so a slowdown could push fair value toward the bear case of 175.4. Margins of 24.3% could also compress if input costs rise. The valuation cushion of 11.8% is not large.`,
    verdict: "hold",
    confidence: 0.62,
    citations: [
      { metric: "metrics.revenue_growth_yoy", value: 6.1 },
      { metric: "metrics.net_margin", value: 24.3 },
      { metric: "dcf.fairValue", value: 214.5 },
      { metric: "technicals.rsi", value: 58.4 },
      { metric: "returns.oneYearPct", value: 18.2 },
      { metric: "health.score", value: 5 },
    ],
  };
}

export function buildValidScan(articleText) {
  return {
    companies: [
      { name: "Acme Corp", ticker: "ACME", sentence: "Acme Corp said revenue rose sharply this quarter.", confidence: 0.9 },
      { name: "Globex", ticker: "unlisted", sentence: "Globex declined to comment on the report.", confidence: 0.7 },
    ],
    summary: "The article covers a strong trading update from one listed company and a cautious response from an unlisted rival, with no other major names mentioned.",
  };
}

export const SAMPLE_ARTICLE = "Acme Corp said revenue rose sharply this quarter. Shares climbed after the announcement. Globex declined to comment on the report. Analysts will watch margins next.";
