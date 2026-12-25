// src/lib/csv-table.js — generic CSV table parsing (header-agnostic).
// Pure; never throws. Quoted fields may contain commas; "" inside quotes
// is an escaped quote. Multi-line quoted fields are not supported (the
// import files this is used for are one record per line).
export function splitCsvLine(line) {
  const fields = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') { field += '"'; i += 1; }
      else if (ch === '"') inQuotes = false;
      else field += ch;
    } else if (ch === '"' && field === "") {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(field.trim()); field = "";
    } else {
      field += ch;
    }
  }
  fields.push(field.trim());
  return fields;
}

export function parseCsvTable(text) {
  if (typeof text !== "string" || text.replace(/^\uFEFF/, "").trim() === "") {
    return { ok: false, reason: "empty" };
  }
  const rows = text.replace(/^\uFEFF/, "").split(/\r?\n/)
    .map(splitCsvLine)
    .filter((row) => row.some((cell) => cell !== ""));
  if (rows.length === 0) return { ok: false, reason: "empty" };
  return { ok: true, rows };
}

// Normalize a header cell for alias matching: "Cost Basis" / "cost_basis" /
// "cost-basis" all become "costbasis".
export function normalizeHeaderCell(cell) {
  return String(cell ?? "").trim().toLowerCase().replace(/[\s_-]+/g, "");
}

const TICKER_ALIASES = ["ticker", "symbol"];
const SHARES_ALIASES = ["shares", "qty", "quantity", "units", "quantityshares"];
const COST_ALIASES = ["cost", "costbasis", "costpershare", "avgcost", "averagecost", "pricepaid", "avgprice", "purchaseprice"];

export function headerIndex(header, aliases) {
  return header.findIndex((cell) => aliases.includes(normalizeHeaderCell(cell)));
}

export function isHeaderRow(row) {
  return row.some((cell) => [...TICKER_ALIASES, ...SHARES_ALIASES, ...COST_ALIASES, "name", "company"].includes(normalizeHeaderCell(cell)));
}
