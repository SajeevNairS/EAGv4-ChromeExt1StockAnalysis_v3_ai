import { test } from "node:test";
import assert from "node:assert/strict";
import { parseStooqCsv } from "../src/lib/csv.js";

const HEADER = "Date,Open,High,Low,Close,Volume";
const GOOD = `${HEADER}\n2024-01-02,100,101,99,100.5,1000\n2024-01-03,100.5,102,100,101.5,1100\n2024-01-04,101.5,103,101,102.5,1200\n`;

test("parses a valid three-row CSV", () => {
  const r = parseStooqCsv(GOOD);
  assert.equal(r.ok, true);
  assert.equal(r.candles.length, 3);
  assert.equal(r.candles[0].date, "2024-01-02");
  assert.equal(r.candles[2].close, 102.5);
});
test("numeric fields are numbers, not strings", () => {
  const r = parseStooqCsv(GOOD);
  for (const c of r.candles) {
    assert.equal(typeof c.open, "number");
    assert.equal(typeof c.high, "number");
    assert.equal(typeof c.low, "number");
    assert.equal(typeof c.close, "number");
    assert.equal(typeof c.volume, "number");
  }
});
test("empty string is rejected", () => {
  assert.deepEqual(parseStooqCsv(""), { ok: false, reason: "empty" });
  assert.equal(parseStooqCsv("   \n ").reason, "empty");
});
test("wrong header is rejected", () => {
  assert.equal(parseStooqCsv("date,open\n2024-01-02,1,2,3,4,5").reason, "bad_header");
});
test("header with no rows is no_rows", () => {
  assert.equal(parseStooqCsv(HEADER).reason, "no_rows");
  assert.equal(parseStooqCsv(`${HEADER}\n`).reason, "no_rows");
});
test("row with non-numeric close is skipped, parse survives", () => {
  const r = parseStooqCsv(`${HEADER}\n2024-01-02,100,101,99,100.5,1000\n2024-01-03,100,101,99,NaN,1000\n2024-01-04,101,102,100,102,1000\n`);
  assert.equal(r.ok, true);
  assert.equal(r.candles.length, 2);
  assert.equal(r.candles[1].date, "2024-01-04");
});
test("dates are sorted ascending regardless of input order", () => {
  const r = parseStooqCsv(`${HEADER}\n2024-01-04,1,1,1,4,10\n2024-01-02,1,1,1,2,10\n2024-01-03,1,1,1,3,10\n`);
  assert.deepEqual(r.candles.map((c) => c.close), [2, 3, 4]);
});
test("CRLF line endings parse", () => {
  const r = parseStooqCsv(`${HEADER}\r\n2024-01-02,100,101,99,100.5,1000\r\n`);
  assert.equal(r.ok, true);
  assert.equal(r.candles.length, 1);
});
test("non-string input is rejected, not thrown", () => {
  assert.equal(parseStooqCsv(null).ok, false);
  assert.equal(parseStooqCsv(undefined).reason, "empty");
});
test("bad header returns detail", () => {
  const r = parseStooqCsv("Nope");
  assert.equal(r.ok, false);
  assert.equal(r.detail, "Nope");
});
