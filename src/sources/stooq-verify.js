// src/sources/stooq-verify.js — Stooq's browser-verification challenge.
// Automated clients now get a proof-of-work page instead of CSV: find n such
// that SHA-256(c + n) starts with `difficulty` hex zeros, POST c and n to
// /__verify, and the server sets a 7-day `auth` cookie. This module does
// exactly what the inline script on that page does. The cookie only sticks
// when callers fetch with credentials: "include" (see price-source.js).
export function parseChallenge(html) {
  if (typeof html !== "string") return null;
  const c = html.match(/const c="([^"]+)"/)?.[1];
  const difficulty = Number(html.match(/\bd=(\d+)\b/)?.[1]);
  if (!c || !Number.isInteger(difficulty) || difficulty < 1 || difficulty > 8) return null;
  return { c, difficulty };
}

async function subtleHashHex(input) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function solveChallenge(challenge, hashFn = subtleHashHex) {
  const { c, difficulty } = challenge ?? {};
  if (!c || !Number.isInteger(difficulty) || difficulty < 1) return null;
  const prefix = "0".repeat(difficulty);
  // Expected work is 16^difficulty hashes; allow 8x headroom but never mine
  // forever — an absurd difficulty would otherwise freeze the main thread
  // (each hash is an awaited crypto.subtle call) and stall the whole page.
  // Giving up falls through to the Yahoo fallback, which is the right outcome.
  const maxAttempts = 2 ** (4 * difficulty + 3);
  for (let n = 0; n < maxAttempts; n += 1) {
    if ((await hashFn(c + n)).startsWith(prefix)) return n;
  }
  return null;
}

export async function verifyWithStooq(challenge, nonce, fetchFn) {
  if (!challenge?.c || nonce === null || nonce === undefined || typeof fetchFn !== "function") return false;
  try {
    const response = await fetchFn("https://stooq.com/__verify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `c=${encodeURIComponent(challenge.c)}&n=${nonce}`,
      credentials: "include",
    });
    return Boolean(response?.ok);
  } catch {
    return false;
  }
}
