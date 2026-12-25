// src/llm/scan-schema.js — the article-scan contract. Every quoted
// sentence must exist verbatim (whitespace/case aside) in the article
// text that was supplied, so a model cannot invent evidence.
const TICKER_PATTERN = /^[A-Z]{1,6}(\.[A-Z]{1,3})?$/;

function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// Whitespace-collapsed, case-insensitive comparison for sentence quotes.
export function normaliseText(text) {
  return typeof text === "string" ? text.replace(/\s+/g, " ").trim().toLowerCase() : "";
}

export function isUnlisted(ticker) {
  return typeof ticker === "string" && ticker.trim().toLowerCase() === "unlisted";
}

export function isValidTicker(ticker) {
  if (isUnlisted(ticker)) return true;
  return typeof ticker === "string" && TICKER_PATTERN.test(ticker.trim().toUpperCase());
}

// Copy with tickers normalised: known tickers uppercased, "unlisted"
// kept lowercase, sentences trimmed. Input is not mutated.
export function normaliseScan(value) {
  if (!isPlainObject(value)) return value;
  return {
    ...value,
    companies: Array.isArray(value.companies)
      ? value.companies.map((company) => {
          if (!isPlainObject(company)) return company;
          return {
            ...company,
            ticker: isUnlisted(company.ticker) ? "unlisted" : typeof company.ticker === "string" ? company.ticker.trim().toUpperCase() : company.ticker,
            sentence: typeof company.sentence === "string" ? company.sentence.trim() : company.sentence,
          };
        })
      : value.companies,
  };
}

export function validateScan(value, articleText) {
  if (!isPlainObject(value)) return ["scan: must be a JSON object with companies and summary"];
  const errors = [];
  for (const key of Object.keys(value)) {
    if (!["companies", "summary"].includes(key)) errors.push(`${key}: unexpected property; only companies and summary are allowed`);
  }
  if (!("companies" in value)) errors.push("companies: is required");
  if (!("summary" in value)) errors.push("summary: is required");

  if ("companies" in value) {
    if (!Array.isArray(value.companies)) {
      errors.push("companies: must be an array");
    } else {
      if (value.companies.length > 8) errors.push(`companies: ${value.companies.length} companies, above the maximum of 8`);
      const seenTickers = new Set();
      value.companies.forEach((company, index) => {
        const where = `companies[${index}]`;
        if (!isPlainObject(company)) {
          errors.push(`${where}: must be an object with name, ticker, sentence and confidence`);
          return;
        }
        const keys = Object.keys(company);
        if (keys.length !== 4 || !["name", "ticker", "sentence", "confidence"].every((k) => k in company)) {
          errors.push(`${where}: must have exactly the keys name, ticker, sentence and confidence`);
        }
        if (typeof company.name !== "string" || !company.name.trim()) errors.push(`${where}.name: must be a non-empty string`);
        if (!isValidTicker(company.ticker)) {
          errors.push(`${where}.ticker: "${company.ticker}" is not a valid ticker or "unlisted"`);
        } else if (!isUnlisted(company.ticker)) {
          const upper = company.ticker.trim().toUpperCase();
          if (seenTickers.has(upper)) errors.push(`${where}.ticker: duplicate ticker ${upper}`);
          seenTickers.add(upper);
        }
        if (typeof company.sentence !== "string" || !company.sentence.trim()) {
          errors.push(`${where}.sentence: must be a non-empty string`);
        } else if (articleText && !normaliseText(articleText).includes(normaliseText(company.sentence))) {
          errors.push(`${where}.sentence: quoted sentence does not appear in the article`);
        }
        if (typeof company.confidence !== "number" || !Number.isFinite(company.confidence) || company.confidence < 0 || company.confidence > 1) {
          errors.push(`${where}.confidence: must be a number between 0 and 1`);
        }
      });
    }
  }

  if ("summary" in value) {
    if (typeof value.summary !== "string") {
      errors.push("summary: must be a string of 60-400 characters");
    } else {
      if (value.summary.length < 60) errors.push(`summary: is ${value.summary.length} characters, below the minimum of 60`);
      if (value.summary.length > 400) errors.push(`summary: is ${value.summary.length} characters, above the maximum of 400`);
      if (/\d/.test(value.summary)) errors.push("summary: must not contain digits; describe the story without figures");
    }
  }
  return errors;
}

export function buildScanRetryMessage(errors) {
  const list = (Array.isArray(errors) ? errors : [errors]).map((e) => `- ${e}`).join("\n");
  return [
    "Your previous reply failed validation:",
    list,
    "Reply again with JSON only, correcting every error above. Quote each sentence exactly as it appears in the article, use a valid ticker or \"unlisted\", and keep the summary free of digits.",
  ].join("\n");
}
