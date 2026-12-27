import { test } from "node:test";
import assert from "node:assert/strict";
import { parseItemCodes, itemHeadline, eightKUrl, extractEightKEvents } from "../src/lib/eight-k.js";

const NOW = Date.parse("2026-12-27T12:00:00Z");

test("parseItemCodes: comma-joined string, array, and junk", () => {
  assert.deepEqual(parseItemCodes("8.01,9.01"), ["8.01", "9.01"]);
  assert.deepEqual(parseItemCodes("2.02, 9.01 , 2.02"), ["2.02", "9.01"]);
  assert.deepEqual(parseItemCodes(["2.02", "9.01"]), ["2.02", "9.01"]);
  assert.deepEqual(parseItemCodes(["2.02,9.01"]), ["2.02", "9.01"]);
  assert.deepEqual(parseItemCodes(""), []);
  assert.deepEqual(parseItemCodes(null), []);
  assert.deepEqual(parseItemCodes(undefined), []);
  assert.deepEqual(parseItemCodes("junk, 1, 2.2, 99.99x"), []);
  assert.deepEqual(parseItemCodes(42), []);
});

test("itemHeadline: SEC standard titles, unknown codes keep the code only", () => {
  assert.deepEqual(itemHeadline("2.02"), { code: "2.02", title: "Results of Operations and Financial Condition", headline: "Item 2.02 — Results of Operations and Financial Condition" });
  assert.equal(itemHeadline("8.01").title, "Other Events");
  assert.deepEqual(itemHeadline("99.99"), { code: "99.99", title: null, headline: "Item 99.99" });
});

test("eightKUrl: archive path with and without a primary document", () => {
  assert.equal(eightKUrl("0000320193", "0000320193-26-000024", "aapl.htm"), "https://www.sec.gov/Archives/edgar/data/320193/000032019326000024/aapl.htm");
  assert.equal(eightKUrl("320193", "0000320193-26-000024"), "https://www.sec.gov/Archives/edgar/data/320193/000032019326000024/");
});

function filing(form, filingDate, accessionNumber, items, primaryDocument = "doc.htm") {
  return { form, filingDate, accessionNumber, primaryDocument, items };
}

test("extractEightKEvents: 8-Ks only, inside the window, newest first", () => {
  const events = extractEightKEvents([
    filing("8-K", "2026-11-02", "0000320193-26-000024", "2.02,9.01"),
    filing("8-K", "2026-11-09", "0001140361-26-042798", "8.01,9.01"),
    filing("10-Q", "2026-11-09", "0000320193-26-000030", ""),
    filing("8-K", "2026-09-01", "0000320193-26-000010", "2.02"), // outside 90 days from 2026-12-27
    filing("8-K", "2027-01-05", "0000320193-26-000031", "2.02"), // future-dated
  ], { now: NOW, cik: "0000320193" });
  assert.equal(events.length, 2);
  assert.equal(events[0].filingDate, "2026-11-09");
  assert.equal(events[0].items[0].headline, "Item 8.01 — Other Events");
  assert.equal(events[1].items[0].headline, "Item 2.02 — Results of Operations and Financial Condition");
  assert.match(events[0].url, /\/320193\/000114036126042798\/doc\.htm/);
});

test("extractEightKEvents: an 8-K with no item codes is kept with items []", () => {
  const events = extractEightKEvents([filing("8-K", "2026-12-20", "0000320193-26-000040", "")], { now: NOW });
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].items, []);
});

test("extractEightKEvents: limit caps the list, non-array input is empty", () => {
  const many = Array.from({ length: 5 }, (_, i) => filing("8-K", `2026-12-${20 - i}`, `0000320193-26-0000${40 + i}`, "8.01"));
  assert.equal(extractEightKEvents(many, { now: NOW, limit: 2 }).length, 2);
  assert.deepEqual(extractEightKEvents(null, { now: NOW }), []);
  assert.deepEqual(extractEightKEvents(undefined, { now: NOW }), []);
});
