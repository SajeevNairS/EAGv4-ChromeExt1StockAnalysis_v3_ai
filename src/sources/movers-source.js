// src/sources/movers-source.js — fetch daily closes for the movers
// universe in bounded batches and rank them. Individual failures are
// isolated (mapBatched), and onSettled re-ranks the entries collected so
// far so the UI can fill in progressively instead of waiting for all
// ~40 tickers.
import { mapBatched } from "../lib/batch.js";
import { MOVERS_UNIVERSE, moverFromCandles, rankMovers } from "../lib/movers.js";
import { fetchPrices } from "./price-source.js";

export async function fetchMovers({ useCache = true, concurrency = 5, onSettled, fetchFn = fetchPrices } = {}) {
  const entries = [];
  await mapBatched(MOVERS_UNIVERSE, async (ticker) => {
    try {
      const res = await fetchFn(ticker, { useCache });
      const entry = res?.ok && Array.isArray(res.candles) ? moverFromCandles(ticker, res.candles) : null;
      if (entry) entries.push(entry);
      return entry;
    } catch {
      return null;
    }
  }, {
    concurrency,
    onSettled: () => {
      if (typeof onSettled === "function") onSettled(rankMovers(entries));
    },
  });
  return rankMovers(entries);
}
