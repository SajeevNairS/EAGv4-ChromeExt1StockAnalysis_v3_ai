// src/lib/portfolio-csv.js — import holdings from a user CSV. Pure.
// Accepts a header row (ticker / shares / cost_basis, with common aliases
// such as symbol, qty, avg_cost) or a headerless ticker,shares,cost file.
// Numbers may carry "$" and thousands separators. Bad rows are skipped and
// reported, never fatal; importing over an existing ticker updates it.
import { parseCsvTable, headerIndex, isHeaderRow } from "./csv-table.js";

export const PORTFOLIO_CSV_TEMPLATE = "ticker,shares,cost_basis\nAAPL,10,150.00\nMSFT,5,420.50\n";

const TICKER_RE = /^[A-Za-z][A-Za-z0-9.-]{0,9}$/;

function parseNumberCell(value) {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[$,\s]/g, "");
  if (cleaned === "") return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function parseRow(row, col) {
  const ticker = String(row[col.ticker] ?? "").trim().toUpperCase();
  if (!TICKER_RE.test(ticker)) return { error: `invalid ticker "${String(row[col.ticker] ?? "").trim()}"` };
  const shares = parseNumberCell(row[col.shares]);
  if (shares === null || shares <= 0) return { error: "shares must be a positive number" };
  const costBasis = parseNumberCell(row[col.cost]);
  if (costBasis === null || costBasis <= 0) return { error: "cost basis must be a positive number" };
  return { ticker, shares, costBasis };
}

export function parsePortfolioCsv(text) {
  const table = parseCsvTable(text);
  if (!table.ok) return { ok: false, error: "The CSV file is empty." };
  const hasHeader = isHeaderRow(table.rows[0]);
  let col = { ticker: 0, shares: 1, cost: 2 };
  let dataRows = table.rows;
  if (hasHeader) {
    const ticker = headerIndex(table.rows[0], ["ticker", "symbol"]);
    const shares = headerIndex(table.rows[0], ["shares", "qty", "quantity", "units", "quantityshares"]);
    const cost = headerIndex(table.rows[0], ["cost", "costbasis", "costpershare", "avgcost", "averagecost", "pricepaid", "avgprice", "purchaseprice"]);
    if (ticker === -1 || shares === -1 || cost === -1) {
      return { ok: false, error: "CSV header must include ticker, shares and cost columns (for example: ticker,shares,cost_basis)." };
    }
    col = { ticker, shares, cost };
    dataRows = table.rows.slice(1);
  }
  const skipped = [];
  const byTicker = new Map(); // last row for a ticker wins
  dataRows.forEach((row, i) => {
    const rowNumber = i + (hasHeader ? 2 : 1); // 1-based, counting the header
    const parsed = parseRow(row, col);
    if (parsed.error) {
      skipped.push({ row: rowNumber, reason: parsed.error });
      return;
    }
    if (byTicker.has(parsed.ticker)) {
      skipped.push({ row: byTicker.get(parsed.ticker).row, reason: `duplicate ticker ${parsed.ticker} in file — last row wins` });
    }
    byTicker.set(parsed.ticker, { ...parsed, row: rowNumber });
  });
  if (byTicker.size === 0) {
    return { ok: false, error: "No valid holdings found in the CSV.", skipped };
  }
  return { ok: true, rows: [...byTicker.values()].map(({ row, ...holding }) => holding), skipped };
}

export function importPortfolioCsv(existing, text) {
  const base = Array.isArray(existing) ? existing : [];
  const parsed = parsePortfolioCsv(text);
  if (!parsed.ok) return { ok: false, holdings: base, added: 0, updated: 0, skipped: parsed.skipped ?? [], error: parsed.error };
  const holdings = [...base];
  let added = 0;
  let updated = 0;
  for (const holding of parsed.rows) {
    const index = holdings.findIndex((h) => String(h.ticker).toUpperCase() === holding.ticker);
    if (index === -1) {
      holdings.push(holding);
      added += 1;
    } else {
      holdings[index] = { ...holdings[index], shares: holding.shares, costBasis: holding.costBasis };
      updated += 1;
    }
  }
  return { ok: true, holdings, added, updated, skipped: parsed.skipped, error: null };
}
