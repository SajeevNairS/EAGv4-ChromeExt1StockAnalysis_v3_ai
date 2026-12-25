import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePortfolioCsv, importPortfolioCsv } from "../src/lib/portfolio-csv.js";

test("parses a headered ticker,shares,cost_basis file", () => {
  const r = parsePortfolioCsv("ticker,shares,cost_basis\nAAPL,10,150.00\nMSFT,5,420.50\n");
  assert.equal(r.ok, true);
  assert.deepEqual(r.rows, [
    { ticker: "AAPL", shares: 10, costBasis: 150 },
    { ticker: "MSFT", shares: 5, costBasis: 420.5 },
  ]);
  assert.deepEqual(r.skipped, []);
});
test("header aliases (symbol/qty/avg cost) and $ / thousands separators", () => {
  const r = parsePortfolioCsv('Symbol,Qty,Avg Cost\n"BRK.B","1,000","$300.00"\n');
  assert.equal(r.ok, true);
  assert.deepEqual(r.rows, [{ ticker: "BRK.B", shares: 1000, costBasis: 300 }]);
});
test("headerless positional file parses", () => {
  const r = parsePortfolioCsv("AAPL,10,150\nnvda,2,700.5\n");
  assert.deepEqual(r.rows, [
    { ticker: "AAPL", shares: 10, costBasis: 150 },
    { ticker: "NVDA", shares: 2, costBasis: 700.5 },
  ]);
});
test("bad rows are skipped, not fatal: zero shares, bad cost, bad ticker", () => {
  const r = parsePortfolioCsv("ticker,shares,cost_basis\nAAPL,0,150\nMSFT,5,abc\n9BAD,1,10\nOK,1,10\n");
  assert.equal(r.ok, true);
  assert.deepEqual(r.rows, [{ ticker: "OK", shares: 1, costBasis: 10 }]);
  assert.equal(r.skipped.length, 3);
  assert.equal(r.skipped[0].row, 2);
});
test("duplicate ticker in file: last row wins, first reported skipped", () => {
  const r = parsePortfolioCsv("ticker,shares,cost_basis\nAAPL,10,150\nAAPL,12,155\n");
  assert.deepEqual(r.rows, [{ ticker: "AAPL", shares: 12, costBasis: 155 }]);
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0].reason, /duplicate/);
});
test("header missing a required column fails the whole import", () => {
  const r = parsePortfolioCsv("ticker,shares\nAAPL,10\n");
  assert.equal(r.ok, false);
  assert.match(r.error, /header/);
});
test("no valid rows fails; empty file fails", () => {
  assert.equal(parsePortfolioCsv("ticker,shares,cost_basis\nAAPL,-1,10\n").ok, false);
  assert.equal(parsePortfolioCsv("").ok, false);
});
test("import adds new holdings and updates existing ones, preserving order", () => {
  const existing = [{ ticker: "AAPL", shares: 10, costBasis: 150 }];
  const r = importPortfolioCsv(existing, "ticker,shares,cost_basis\nMSFT,5,420\nAAPL,20,160\n");
  assert.equal(r.ok, true);
  assert.equal(r.added, 1);
  assert.equal(r.updated, 1);
  assert.deepEqual(r.holdings, [
    { ticker: "AAPL", shares: 20, costBasis: 160 },
    { ticker: "MSFT", shares: 5, costBasis: 420 },
  ]);
  assert.equal(existing[0].shares, 10); // original untouched
});
test("failed import leaves holdings unchanged", () => {
  const existing = [{ ticker: "AAPL", shares: 10, costBasis: 150 }];
  const r = importPortfolioCsv(existing, "not a csv header");
  assert.equal(r.ok, false);
  assert.equal(r.holdings, existing);
});
