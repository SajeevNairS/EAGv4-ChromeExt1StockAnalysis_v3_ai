// src/lib/batch.js — run an async worker over items with a bounded
// number of concurrent calls (a "batch"). Results keep input order and
// individual failures are captured as { status: "rejected" } entries,
// mirroring Promise.allSettled but without firing every call at once.
// The cap matters for the price sources: dozens of simultaneous Stooq /
// Yahoo requests get throttled or challenged, so the whole page stalls;
// five at a time keeps the network busy without tripping those limits.
export const DEFAULT_BATCH_SIZE = 5;

export function normalizeConcurrency(value) {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : DEFAULT_BATCH_SIZE;
}

export async function mapBatched(items, worker, { concurrency = DEFAULT_BATCH_SIZE, onSettled } = {}) {
  const list = Array.isArray(items) ? items : [];
  const results = new Array(list.length);
  let nextIndex = 0;
  async function runWorker() {
    while (nextIndex < list.length) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        results[index] = { status: "fulfilled", value: await worker(list[index], index) };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
      if (typeof onSettled === "function") {
        try { onSettled(results[index], index, list[index]); } catch { /* a render callback must not break the batch */ }
      }
    }
  }
  const workerCount = Math.min(normalizeConcurrency(concurrency), list.length);
  await Promise.all(Array.from({ length: workerCount }, runWorker));
  return results;
}
