import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { parseChallenge, solveChallenge, verifyWithStooq } from "../src/sources/stooq-verify.js";

const CHALLENGE_HTML = `<script nonce="x">(async()=>{const c="AAAAAGsr9TestToken",d=4,t="0".repeat(d),e=new TextEncoder;let n=0;while(1){const h=await crypto.subtle.digest("SHA-256",e.encode(c+n)),x=Array.from(new Uint8Array(h)).map(b=>b.toString(16).padStart(2,"0")).join("");if(x.startsWith(t))break;n++}const r=await fetch("/__verify",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:"c="+encodeURIComponent(c)+"&n="+n,credentials:"same-origin"});if(r.ok)location.reload()})();</script>`;

test("parseChallenge extracts token and difficulty", () => {
  assert.deepEqual(parseChallenge(CHALLENGE_HTML), { c: "AAAAAGsr9TestToken", difficulty: 4 });
});

test("parseChallenge rejects CSV, empty and non-string input", () => {
  assert.equal(parseChallenge("Date,Open,High,Low,Close,Volume\n"), null);
  assert.equal(parseChallenge(""), null);
  assert.equal(parseChallenge(null), null);
  assert.equal(parseChallenge(undefined), null);
});

test("parseChallenge rejects a zero or missing difficulty", () => {
  assert.equal(parseChallenge('const c="abc",d=0'), null);
  assert.equal(parseChallenge('const c="abc"'), null);
});

test("solveChallenge returns a nonce whose hash has the required zero prefix", async () => {
  const nonce = await solveChallenge({ c: "AAAAAGsr9TestToken", difficulty: 1 });
  assert.equal(typeof nonce, "number");
  const hex = createHash("sha256").update(`AAAAAGsr9TestToken${nonce}`).digest("hex");
  assert.ok(hex.startsWith("0"), `expected hash starting with 0, got ${hex}`);
});

test("solveChallenge uses the first nonce that satisfies a fake hash", async () => {
  const seen = [];
  const hashFn = async (input) => { seen.push(input); return input === "tok2" ? "0abc" : "fdef"; };
  const nonce = await solveChallenge({ c: "tok", difficulty: 1 }, hashFn);
  assert.equal(nonce, 2);
  assert.deepEqual(seen, ["tok0", "tok1", "tok2"]);
});

test("solveChallenge returns null for a malformed challenge", async () => {
  assert.equal(await solveChallenge(null), null);
  assert.equal(await solveChallenge({}), null);
  assert.equal(await solveChallenge({ c: "x", difficulty: 0 }), null);
});

test("verifyWithStooq posts c and n and reports ok", async () => {
  const calls = [];
  const fetchFn = async (url, init) => { calls.push([url, init]); return { ok: true, status: 200 }; };
  assert.equal(await verifyWithStooq({ c: "tok en", difficulty: 4 }, 42, fetchFn), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "https://stooq.com/__verify");
  assert.equal(calls[0][1].method, "POST");
  assert.equal(calls[0][1].body, "c=tok%20en&n=42");
  assert.equal(calls[0][1].credentials, "include");
});

test("verifyWithStooq returns false on failure or missing nonce", async () => {
  assert.equal(await verifyWithStooq({ c: "x" }, null, async () => ({ ok: true })), false);
  assert.equal(await verifyWithStooq({ c: "x" }, 1, async () => ({ ok: false, status: 403 })), false);
  assert.equal(await verifyWithStooq({ c: "x" }, 1, async () => { throw new Error("down"); }), false);
});

test("solveChallenge gives up instead of mining forever", async () => {
  let attempts = 0;
  const nonce = await solveChallenge({ c: "tok", difficulty: 1 }, async () => { attempts += 1; return "fdef"; });
  assert.equal(nonce, null);
  // 8x the expected 16^1 = 16 hashes, then stop — never an unbounded loop.
  assert.equal(attempts, 128);
});

