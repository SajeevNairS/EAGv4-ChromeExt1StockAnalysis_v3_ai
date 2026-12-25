import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeWatchlist, addWatchlistItem, removeWatchlistItem, parseWatchlistCsv, mergeWatchlistCsv, watchlistQuote, sparklineSvg } from "../src/lib/watchlist.js";

const candles = (closes) => closes.map((close, i) => ({ date: `2026-01-${String(i + 1).padStart(2, "0")}`, close }));

test("normalizeWatchlist uppercases, dedupes and drops junk", () => {
  assert.deepEqual(normalizeWatchlist(["aapl", "MSFT", "AAPL", "", 42, "9BAD"]), ["AAPL", "MSFT"]);
  assert.deepEqual(normalizeWatchlist("AAPL"), []);
});
test("addWatchlistItem adds once and rejects duplicates/invalid", () => {
  const r = addWatchlistItem([], "aapl");
  assert.equal(r.ok, true);
  assert.deepEqual(r.list, ["AAPL"]);
  assert.equal(addWatchlistItem(r.list, "AAPL").ok, false);
  assert.equal(addWatchlistItem([], "  ").ok, false);
});
test("removeWatchlistItem removes and reports unknown tickers", () => {
  assert.deepEqual(removeWatchlistItem(["AAPL", "MSFT"], "msft").list, ["AAPL"]);
  assert.equal(removeWatchlistItem(["AAPL"], "MSFT").ok, false);
});
test("parses a ticker-header file, a headerless file, and an export with extra columns", () => {
  assert.deepEqual(parseWatchlistCsv("ticker\nAAPL\nMSFT\n").tickers, ["AAPL", "MSFT"]);
  assert.deepEqual(parseWatchlistCsv("AAPL\nMSFT\n").tickers, ["AAPL", "MSFT"]);
  assert.deepEqual(parseWatchlistCsv('Symbol,Name,Price\nAAPL,"Apple, Inc.",155.40\nMSFT,Microsoft,420.50\n').tickers, ["AAPL", "MSFT"]);
});
test("watchlist CSV skips invalid and duplicate rows, fails when nothing valid", () => {
  const r = parseWatchlistCsv("ticker\nAAPL\n9BAD\nAAPL\n\nMSFT\n");
  assert.equal(r.ok, true);
  assert.deepEqual(r.tickers, ["AAPL", "MSFT"]);
  assert.equal(r.skipped.length, 2);
  assert.equal(parseWatchlistCsv("ticker\n9BAD\n").ok, false);
  assert.equal(parseWatchlistCsv("").ok, false);
});
test("mergeWatchlistCsv adds only new tickers and reports duplicates", () => {
  const r = mergeWatchlistCsv(["AAPL"], "ticker\nAAPL\nMSFT\nNVDA\n");
  assert.equal(r.ok, true);
  assert.equal(r.added, 2);
  assert.deepEqual(r.duplicates, ["AAPL"]);
  assert.deepEqual(r.list, ["AAPL", "MSFT", "NVDA"]);
  const bad = mergeWatchlistCsv(["AAPL"], "");
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.list, ["AAPL"]);
});
test("watchlistQuote: latest vs previous close and last 7 spark closes", () => {
  const q = watchlistQuote(candles([100, 101, 99, 102, 103, 104, 105, 106, 107.5, 110]));
  assert.equal(q.available, true);
  assert.equal(q.last, 110);
  assert.equal(q.prev, 107.5);
  assert.equal(q.change, 2.5);
  assert.ok(Math.abs(q.changePct - (2.5 / 107.5) * 100) < 1e-9);
  assert.equal(q.date, "2026-01-10");
  assert.deepEqual(q.sparkCloses, [102, 103, 104, 105, 106, 107.5, 110]);
  assert.equal(q.sparkCloses.length, 7);
});
test("watchlistQuote handles empty, single and unsorted input safely", () => {
  assert.equal(watchlistQuote([]).available, false);
  assert.equal(watchlistQuote(null).available, false);
  const single = watchlistQuote(candles([42]));
  assert.equal(single.last, 42);
  assert.equal(single.change, null);
  assert.equal(single.changePct, null);
  const unsorted = watchlistQuote([{ date: "2026-01-02", close: 110 }, { date: "2026-01-01", close: 100 }]);
  assert.equal(unsorted.last, 110);
  assert.equal(unsorted.prev, 100);
});
test("sparklineSvg colours by direction and stays flat for flat series", () => {
  assert.match(sparklineSvg([1, 2, 3]), /stroke="#15803d"/);
  assert.match(sparklineSvg([3, 2, 1]), /stroke="#b91c1c"/);
  const flat = sparklineSvg([5, 5, 5]);
  assert.match(flat, /<polyline/);
  assert.doesNotMatch(flat, /NaN/);
  assert.match(sparklineSvg([5]), /spark-na/);
  assert.match(sparklineSvg([]), /spark-na/);
  assert.match(sparklineSvg([1, 2]), /stroke-dasharray="2 3"/);
});
