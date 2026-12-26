// eval/run-eval.mjs — report benchmark runner (Node, outside the extension).
// No dependencies: global fetch only. Mirrors production exactly: same
// messages (buildReportMessages), same validation (validateReport), exactly
// one retry (buildReportRetryMessage). Run: node eval/run-eval.mjs
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { buildReportMessages } from "../src/llm/prompts.js";
import { validateReport, buildReportRetryMessage } from "../src/llm/report-schema.js";
import { findUntracedNumbers } from "../src/lib/number-trace.js";
import { factSheetPaths } from "../src/lib/fact-sheet.js";

const here = new URL("./", import.meta.url);
const fixturesPath = new URL("fixtures.json", here);
const configPath = new URL("config.json", here);
const resultsPath = new URL("results.md", here);

const PROSE_FIELDS = ["executive_summary", "investment_thesis", "financial_performance", "balance_sheet_cash_flow", "valuation", "ownership_and_returns", "technical_position", "risks"];
const BAND_BY_VERDICT = { strong_buy: "bullish", buy: "bullish", hold: "neutral", caution: "bearish", avoid: "bearish" };

function failConfig(why) {
  console.error(`eval: ${why}`);
  console.error("");
  console.error("Setup:");
  console.error("  1. Start an OpenAI-compatible server, e.g. Ollama:  ollama serve");
  console.error("  2. Pull the models you want to compare:  ollama pull <model>");
  console.error("  3. Copy eval/config.example.json to eval/config.json and edit the models, baseUrls and rates.");
  console.error("  4. Run: node eval/run-eval.mjs");
  process.exit(1);
}

function loadConfig() {
  if (!existsSync(configPath)) failConfig("eval/config.json is missing.");
  let config;
  try {
    config = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (err) {
    failConfig(`eval/config.json is not valid JSON (${err.message}).`);
  }
  if (!Array.isArray(config?.models) || config.models.length === 0) {
    failConfig("eval/config.json must contain a non-empty \"models\" array.");
  }
  for (const model of config.models) {
    if (!model?.name || !model?.baseUrl) failConfig("each model needs at least \"name\" and \"baseUrl\".");
  }
  return config;
}

function loadFixtures() {
  try {
    return JSON.parse(readFileSync(fixturesPath, "utf8"));
  } catch (err) {
    console.error(`eval: cannot read eval/fixtures.json (${err.message})`);
    process.exit(1);
  }
}

function endpoint(baseUrl) {
  const base = String(baseUrl).replace(/\/+$/, "");
  return base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
}

function stripFences(text) {
  return String(text ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
}

async function callModel(model, messages) {
  const response = await fetch(endpoint(model.baseUrl), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(model.apiKey ? { Authorization: `Bearer ${model.apiKey}` } : {}),
    },
    body: JSON.stringify({ model: model.name, messages, temperature: 0, max_tokens: Number.isFinite(model.maxTokens) && model.maxTokens > 0 ? Math.floor(model.maxTokens) : 32768, stream: false }),
  });
  if (!response.ok) {
    const err = new Error(`HTTP ${response.status}`);
    err.httpStatus = response.status;
    throw err;
  }
  const json = await response.json();
  return {
    content: json?.choices?.[0]?.message?.content ?? "",
    tokensIn: Number.isFinite(json?.usage?.prompt_tokens) ? json.usage.prompt_tokens : null,
    tokensOut: Number.isFinite(json?.usage?.completion_tokens) ? json.usage.completion_tokens : null,
  };
}

function parseReply(raw) {
  try {
    return { parsed: JSON.parse(stripFences(raw)), parseError: null };
  } catch (err) {
    return { parsed: null, parseError: err.message };
  }
}

function traceViolations(parsed, factSheet) {
  if (!parsed || typeof parsed !== "object") return null;
  let count = 0;
  for (const field of PROSE_FIELDS) {
    if (typeof parsed[field] === "string") count += findUntracedNumbers(parsed[field], factSheet).length;
  }
  return count;
}

function citationsValid(parsed, factSheet) {
  if (!parsed || !Array.isArray(parsed.citations) || parsed.citations.length === 0) return false;
  const paths = factSheetPaths(factSheet);
  return parsed.citations.every((c) => {
    if (!c || typeof c.metric !== "string" || !Number.isFinite(c.value) || !paths.has(c.metric)) return false;
    const expected = paths.get(c.metric);
    return expected === 0 ? c.value === 0 : Math.abs(c.value - expected) <= Math.abs(expected) * 0.005;
  });
}

async function runFixture(model, fixture) {
  const started = performance.now();
  const messages = buildReportMessages(fixture.factSheet);
  const result = {
    id: fixture.id, ticker: fixture.ticker, runSuccess: false, validFirst: false, validAfterRetry: false,
    traceViolationsFirst: null, traceViolationsFinal: null, citationsValid: false,
    verdict: null, verdictPlausible: false, latencyMs: 0, tokensIn: null, tokensOut: null, unreachable: false,
  };
  let first;
  try {
    first = await callModel(model, messages);
  } catch (err) {
    result.latencyMs = Math.round(performance.now() - started);
    // A network-level failure (no HTTP reply) means the endpoint is
    // unreachable. Any first-call failure is fatal for the model run
    // (wrong baseUrl / model not pulled): stop rather than burn all
    // fixtures on a setup error.
    result.unreachable = err?.name === "TypeError" || !err?.httpStatus;
    result.fatal = true;
    return result;
  }
  result.runSuccess = typeof first.content === "string" && first.content.length > 0;
  result.tokensIn = first.tokensIn;
  result.tokensOut = first.tokensOut;
  const { parsed: firstParsed } = parseReply(first.content);
  result.traceViolationsFirst = traceViolations(firstParsed, fixture.factSheet);
  const firstErrors = firstParsed ? validateReport(firstParsed, fixture.factSheet) : ["response was not valid JSON"];
  result.validFirst = firstErrors.length === 0;
  let finalParsed = firstParsed;
  if (!result.validFirst) {
    const retryMessages = [
      ...messages,
      { role: "assistant", content: first.content },
      { role: "user", content: buildReportRetryMessage(firstErrors) },
    ];
    try {
      const second = await callModel(model, retryMessages);
      result.tokensIn = (result.tokensIn ?? 0) + (second.tokensIn ?? 0);
      result.tokensOut = (result.tokensOut ?? 0) + (second.tokensOut ?? 0);
      const { parsed: retryParsed } = parseReply(second.content);
      if (retryParsed) finalParsed = retryParsed;
      result.traceViolationsFinal = traceViolations(retryParsed, fixture.factSheet);
      result.validAfterRetry = retryParsed ? validateReport(retryParsed, fixture.factSheet).length === 0 : false;
    } catch {
      result.validAfterRetry = false;
    }
  } else {
    result.validAfterRetry = true;
    result.traceViolationsFinal = result.traceViolationsFirst;
  }
  result.latencyMs = Math.round(performance.now() - started);
  if (result.validAfterRetry && finalParsed) {
    result.verdict = typeof finalParsed.verdict === "string" ? finalParsed.verdict : null;
    result.citationsValid = citationsValid(finalParsed, fixture.factSheet);
    result.verdictPlausible = BAND_BY_VERDICT[result.verdict] === fixture.expectedVerdictBand;
  }
  return result;
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index];
}

function fmtFrac(count, total) {
  return total ? `${count}/${total} (${((100 * count) / total).toFixed(1)}%)` : "n/a";
}

function fmtMean(values) {
  const present = values.filter((v) => Number.isFinite(v));
  return present.length ? (present.reduce((a, b) => a + b, 0) / present.length).toFixed(2) : "n/a";
}

function fmtMs(value) {
  return Number.isFinite(value) ? `${Math.round(value)} ms` : "n/a";
}

function aggregate(model, results) {
  const total = results.length;
  const latencies = results.filter((r) => r.latencyMs > 0).map((r) => r.latencyMs).sort((a, b) => a - b);
  const tokensIn = results.reduce((sum, r) => sum + (Number.isFinite(r.tokensIn) ? r.tokensIn : 0), 0);
  const tokensOut = results.reduce((sum, r) => sum + (Number.isFinite(r.tokensOut) ? r.tokensOut : 0), 0);
  const hasUsage = results.some((r) => Number.isFinite(r.tokensIn) || Number.isFinite(r.tokensOut));
  const cloudCost = Number.isFinite(model.inputCostPerMTok) && Number.isFinite(model.outputCostPerMTok)
    ? (tokensIn / 1_000_000) * model.inputCostPerMTok + (tokensOut / 1_000_000) * model.outputCostPerMTok
    : null;
  return {
    model, total, latencies, tokensIn, tokensOut, hasUsage, cloudCost,
    unreachable: results.length > 0 && Boolean(results[0]?.fatal),
    runSuccess: results.filter((r) => r.runSuccess).length,
    validFirst: results.filter((r) => r.validFirst).length,
    validAfterRetry: results.filter((r) => r.validAfterRetry).length,
    citationsValid: results.filter((r) => r.citationsValid).length,
    verdictPlausible: results.filter((r) => r.verdictPlausible).length,
    meanTraceFirst: fmtMean(results.map((r) => r.traceViolationsFirst)),
    meanTraceFinal: fmtMean(results.map((r) => r.traceViolationsFinal)),
    medianLatency: fmtMs(percentile(latencies, 50)),
    p95Latency: fmtMs(percentile(latencies, 95)),
  };
}

function markdownRow(agg) {
  if (agg.unreachable) {
    return `| ${agg.model.name} | ${agg.total} | unreachable | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a |`;
  }
  const tokens = agg.hasUsage ? `${agg.tokensIn} / ${agg.tokensOut}` : "n/a";
  return `| ${agg.model.name} | ${agg.total} | ${fmtFrac(agg.runSuccess, agg.total)} | ${fmtFrac(agg.validFirst, agg.total)} | ${fmtFrac(agg.validAfterRetry, agg.total)} | ${agg.meanTraceFirst} | ${fmtFrac(agg.verdictPlausible, agg.total)} | ${agg.medianLatency} | ${agg.p95Latency} | ${tokens} | $0.00 (local) |`;
}

function hypotheticalRow(agg) {
  if (agg.unreachable) return null;
  const label = Number.isFinite(agg.model.inputCostPerMTok) && Number.isFinite(agg.model.outputCostPerMTok)
    ? `at $${agg.model.inputCostPerMTok}/Mtok in, $${agg.model.outputCostPerMTok}/Mtok out`
    : "rates not configured";
  const cost = agg.cloudCost === null ? "n/a" : `$${agg.cloudCost.toFixed(4)}`;
  return `| ${agg.model.name} (${label}) | ${agg.total} | — | — | — | — | — | — | — | ${agg.hasUsage ? `${agg.tokensIn} / ${agg.tokensOut}` : "n/a"} | ${cost} |`;
}


async function main() {
  const config = loadConfig();
  const fixtures = loadFixtures();
  const date = new Date().toISOString().slice(0, 10);
  const header = `# Equity Lens report benchmark\n\nFixtures: ${fixtures.length} · Date: ${date} · Local inference cost is zero.\n\nEach model was run once per fixture with production messages and validation, allowing exactly one retry. Local runs cost nothing; the hypothetical-cloud rows price the same token counts at the rates configured in eval/config.json.`;
  const tableHeader = `| Model | Cases | Run success | Valid JSON 1st | Valid after retry | Mean trace violations 1st | Verdict plausible | Median latency | p95 latency | Tokens in/out | Cost |\n| --- | ---: | --- | --- | --- | ---: | --- | ---: | ---: | ---: | --- |`;
  const rows = [];
  const summaries = [];
  const aggregates = [];
  for (const model of config.models) {
    console.log(`\n=== ${model.name} (${model.baseUrl}) ===`);
    const results = [];
    let unreachable = false;
    for (const fixture of fixtures) {
      if (unreachable) {
        results.push({ id: fixture.id, ticker: fixture.ticker, unreachable: true, runSuccess: false, validFirst: false, validAfterRetry: false, traceViolationsFirst: null, traceViolationsFinal: null, citationsValid: false, verdict: null, verdictPlausible: false, latencyMs: 0, tokensIn: null, tokensOut: null });
        continue;
      }
      const result = await runFixture(model, fixture);
      results.push(result);
      console.log(`  ${result.id} ${result.ticker}: ${result.validFirst ? "valid 1st" : result.validAfterRetry ? "valid after retry" : result.unreachable ? "unreachable" : "failed"}${result.verdict ? ` · verdict ${result.verdict}` : ""} · ${result.latencyMs} ms`);
      if (result.fatal) unreachable = true;
    }
    const agg = aggregate(model, results);
    aggregates.push(agg);
    rows.push(markdownRow(agg));
    const hypo = hypotheticalRow(agg);
    if (hypo) rows.push(hypo);
    summaries.push(`${model.name}: ${fmtFrac(agg.validAfterRetry, agg.total)} valid after retry, ${fmtFrac(agg.verdictPlausible, agg.total)} verdict plausible, median ${agg.medianLatency}`);
  }
  const table = [tableHeader, ...rows].join("\n");
  console.log(`\n${table}`);
  const detail = [
    "",
    "## Detail",
    "",
    "| Model | Mean trace violations after retry | Citations valid |",
    "| --- | ---: | --- |",
    ...aggregates.map((agg) => agg.unreachable
      ? `| ${agg.model.name} | n/a (unreachable) | n/a |`
      : `| ${agg.model.name} | ${agg.meanTraceFinal} | ${fmtFrac(agg.citationsValid, agg.total)} |`),
  ].join("\n");
  console.log(detail);
  writeFileSync(resultsPath, `${header}\n\n${table}\n${detail}\n`);
  console.log(`\nWrote eval/results.md (${fixtures.length} fixtures × ${config.models.length} model(s)).`);
  console.log(`Summary: ${summaries.join("; ")}.`);
}

main().catch((err) => {
  console.error(`eval: ${err?.message ?? String(err)}`);
  process.exit(1);
});

