import { test } from "node:test";
import assert from "node:assert/strict";
import { splitCsvLine, parseCsvTable, normalizeHeaderCell, isHeaderRow, headerIndex } from "../src/lib/csv-table.js";

test("splits a plain line and trims cells", () => {
  assert.deepEqual(splitCsvLine(" AAPL , 10 , 150.00 "), ["AAPL", "10", "150.00"]);
});
test("quoted field keeps commas; doubled quotes unescape", () => {
  assert.deepEqual(splitCsvLine('AAPL,"Apple, Inc.",10'), ["AAPL", "Apple, Inc.", "10"]);
  assert.deepEqual(splitCsvLine('"say ""hi""",x'), ['say "hi"', "x"]);
});
test("parseCsvTable drops blank lines and handles CRLF", () => {
  const r = parseCsvTable("ticker,shares\r\nAAPL,10\r\n\r\nMSFT,5\r\n");
  assert.equal(r.ok, true);
  assert.deepEqual(r.rows, [["ticker", "shares"], ["AAPL", "10"], ["MSFT", "5"]]);
});
test("parseCsvTable rejects empty and non-string input", () => {
  assert.equal(parseCsvTable("").ok, false);
  assert.equal(parseCsvTable("   ").ok, false);
  assert.equal(parseCsvTable(null).ok, false);
  assert.equal(parseCsvTable("\uFEFF").ok, false);
});
test("BOM-prefixed file parses", () => {
  const r = parseCsvTable("\uFEFFticker\nAAPL\n");
  assert.deepEqual(r.rows, [["ticker"], ["AAPL"]]);
});
test("header normalization folds case, spaces, underscores and dashes", () => {
  assert.equal(normalizeHeaderCell("Cost Basis"), "costbasis");
  assert.equal(normalizeHeaderCell("cost_basis"), "costbasis");
  assert.equal(normalizeHeaderCell("Avg-Cost"), "avgcost");
});
test("header detection and index lookup", () => {
  assert.equal(isHeaderRow(["Symbol", "Qty", "Avg Cost"]), true);
  assert.equal(isHeaderRow(["AAPL", "10", "150"]), false);
  assert.equal(headerIndex(["Symbol", "Qty"], ["ticker", "symbol"]), 0);
  assert.equal(headerIndex(["AAPL", "10"], ["ticker", "symbol"]), -1);
});
