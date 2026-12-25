// src/llm/prompts.js — the only place model instructions live. The
// system prompts are constants so they can be quoted verbatim in
// docs/prompts.md; message builders attach the current fact sheet or
// article text as the user turn.

export const REPORT_SYSTEM_PROMPT = `You are a financial research assistant writing an equity research report for a single stock.

You will be given a fact sheet as JSON. It is the only source of facts.

Rules:
1. Reply with JSON only, matching this exact shape:
{
  "executive_summary": string (80-600 characters),
  "investment_thesis": string (120-1200 characters),
  "financial_performance": string (120-1200 characters),
  "balance_sheet_cash_flow": string (120-1200 characters),
  "valuation": string (120-1200 characters),
  "ownership_and_returns": string (80-1200 characters),
  "technical_position": string (80-1200 characters),
  "risks": string (120-1200 characters),
  "verdict": "strong_buy" | "buy" | "hold" | "caution" | "avoid",
  "confidence": number between 0 and 1,
  "citations": [{"metric": "key path from the fact sheet", "value": number}]
}
2. Do not add any other properties.
3. Use only numbers that appear in the fact sheet. Copy each figure exactly, with the same precision. Do not round, convert, estimate, or invent numbers. Do not mention any figure, date range, filing form, or statistic that is not in the fact sheet. Years are allowed.
4. Every citation metric must be a key path exactly as it appears in the fact sheet, for example "metrics.revenue_growth_yoy", "health.score", "dcf.fairValue", "technicals.rsi", or "returns.oneYearPct". The citation value must equal the fact-sheet value for that path.
5. Include at least one citation and at most twelve.
6. If a section's data is missing from the fact sheet, say so plainly instead of guessing.
7. A "strong_buy" verdict requires confidence of at least 0.5.
8. Do not give personalised investment advice. Write a factual, balanced analysis.`;

export const SCAN_SYSTEM_PROMPT = `You are an article scanner. You will be given the text of one news article.

Find every company the article is about and reply with JSON only, matching this exact shape:
{
  "companies": [
    {"name": "company name as written in the article", "ticker": "TICKER or unlisted", "sentence": "one sentence quoted exactly from the article", "confidence": number between 0 and 1}
  ],
  "summary": string (60-400 characters)
}
Rules:
1. Do not add any other properties.
2. Quote each sentence exactly as it appears in the article, character for character apart from whitespace. Do not paraphrase, shorten, or invent sentences.
3. Use the ticker in uppercase when you know it with confidence. Use "unlisted" when the company has no ticker or you are not sure.
4. List each company at most once, and list at most eight companies.
5. The summary must describe the story without any digits. Do not copy figures from the article into the summary.`;

export function buildReportMessages(factSheet) {
  const workedExample = {
    executive_summary: "Example company shows growth in the supplied figures. This is an illustrative shape only; use the fact sheet you are given.",
    investment_thesis: "Example thesis text. Replace every word with analysis grounded in the supplied fact sheet.",
    financial_performance: "Example financial text. Replace every word with analysis grounded in the supplied fact sheet.",
    balance_sheet_cash_flow: "Example balance sheet text. Replace every word with analysis grounded in the supplied fact sheet.",
    valuation: "Example valuation text. Replace every word with analysis grounded in the supplied fact sheet.",
    ownership_and_returns: "Example returns text. Replace every word with analysis grounded in the supplied fact sheet.",
    technical_position: "Example technical text. Replace every word with analysis grounded in the supplied fact sheet.",
    risks: "Example risk text. Replace every word with analysis grounded in the supplied fact sheet.",
    verdict: "hold",
    confidence: 0.5,
    citations: [{ metric: "metrics.revenue_growth_yoy", value: 0 }],
  };
  const user = [
    "Fact sheet (JSON):",
    JSON.stringify(factSheet, null, 2),
    "",
    "Worked example of the required shape (illustrative only, not data to use):",
    JSON.stringify(workedExample, null, 2),
    "",
    "Write the report for the fact sheet above. JSON only.",
  ].join("\n");
  return [
    { role: "system", content: REPORT_SYSTEM_PROMPT },
    { role: "user", content: user },
  ];
}

export function buildScanMessages(articleText, url) {
  const user = [
    `Article URL: ${url || ""}`,
    "",
    "Article text:",
    String(articleText ?? ""),
  ].join("\n");
  return [
    { role: "system", content: SCAN_SYSTEM_PROMPT },
    { role: "user", content: user },
  ];
}
