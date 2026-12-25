// src/lib/peers.js — peer comparison maths. Peer sets are curated by hand
// (data/peers.json), never discovered by industry classification.
function clean(value) {
  return Number.isFinite(value) ? value : null;
}

function normalizeRow(row, isTarget) {
  if (!row || typeof row.ticker !== "string" || row.ticker === "") return null;
  return {
    ticker: row.ticker.toUpperCase(),
    name: typeof row.name === "string" && row.name !== "" ? row.name : null,
    revenueGrowth: clean(row.revenueGrowth),
    netMargin: clean(row.netMargin),
    operatingMargin: clean(row.operatingMargin),
    pe: clean(row.pe),
    peAvailable: Number.isFinite(row.pe),
    isTarget: Boolean(isTarget),
  };
}

export function comparePeers(target, peerRows) {
  const rows = [];
  const targetRow = normalizeRow(target, true);
  if (targetRow) rows.push(targetRow);
  if (Array.isArray(peerRows)) {
    for (const peer of peerRows) {
      const row = normalizeRow(peer, false);
      if (row && row.ticker !== targetRow?.ticker) rows.push(row);
    }
  }
  return { rows, available: rows.length > 0 };
}

export function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function relativePosition(target, rows, metricKey) {
  if (!Array.isArray(rows) || rows.length === 0 || typeof metricKey !== "string") return "unavailable";
  const targetValue =
    typeof target === "number" ? target
      : target && typeof target === "object" && metricKey in target ? target[metricKey]
        : rows.find((r) => r.isTarget)?.[metricKey];
  if (!Number.isFinite(targetValue)) return "unavailable";
  const med = median(rows.map((r) => r[metricKey]));
  if (med === null) return "unavailable";
  if (targetValue > med) return "above median";
  if (targetValue < med) return "below median";
  return "at median";
}
