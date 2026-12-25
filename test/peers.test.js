import { test } from "node:test";
import assert from "node:assert/strict";
import { comparePeers, relativePosition, median } from "../src/lib/peers.js";

const target = { ticker: "aapl", name: "Apple", revenueGrowth: 14, netMargin: 25, operatingMargin: 40, pe: 20 };
const peers = [
  { ticker: "MSFT", name: "Microsoft", revenueGrowth: 10, netMargin: 30, operatingMargin: 45, pe: 35 },
  { ticker: "GOOGL", name: "Alphabet", revenueGrowth: 8, netMargin: 28, operatingMargin: 35, pe: 22 },
  { ticker: "AMZN", name: "Amazon", revenueGrowth: 12, netMargin: null, operatingMargin: 9, pe: null },
];

test("comparePeers marks target and normalizes ticker case", () => {
  const { rows, available } = comparePeers(target, peers);
  assert.equal(available, true);
  assert.equal(rows[0].ticker, "AAPL");
  assert.equal(rows[0].isTarget, true);
  assert.equal(rows.length, 4);
});
test("peer row with missing metric remains in output as null", () => {
  const { rows } = comparePeers(target, peers);
  const amzn = rows.find((r) => r.ticker === "AMZN");
  assert.equal(amzn.netMargin, null);
  assert.equal(amzn.pe, null);
  assert.equal(amzn.peAvailable, false);
  assert.equal(amzn.revenueGrowth, 12);
});
test("duplicate of target in peer list is dropped", () => {
  const { rows } = comparePeers(target, [...peers, { ticker: "AAPL", revenueGrowth: 1 }]);
  assert.equal(rows.filter((r) => r.ticker === "AAPL").length, 1);
});
test("relativePosition above median", () => {
  const { rows } = comparePeers(target, peers);
  assert.equal(relativePosition(target, rows, "operatingMargin"), "above median");
});
test("relativePosition below median", () => {
  const { rows } = comparePeers(target, peers);
  assert.equal(relativePosition(target, rows, "pe"), "below median");
});
test("relativePosition unavailable when target metric missing", () => {
  const { rows } = comparePeers(target, peers);
  assert.equal(relativePosition({ revenueGrowth: null }, rows, "revenueGrowth"), "unavailable");
});
test("median handles odd and even counts", () => {
  assert.equal(median([1, 2, 3]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([]), null);
});
test("comparePeers with no rows is unavailable", () => {
  assert.equal(comparePeers(null, []).available, false);
});
