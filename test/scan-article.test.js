import { test } from "node:test";
import assert from "node:assert/strict";
import { scanArticle } from "../src/llm/scan-article.js";
import { buildValidScan, SAMPLE_ARTICLE } from "./factories.js";

test("valid first reply: one attempt, tickers normalised", async () => {
  const scan = buildValidScan();
  scan.companies[0].ticker = "acme";
  const result = await scanArticle({
    articleText: SAMPLE_ARTICLE,
    url: "https://example.com/a",
    transport: async () => JSON.stringify(scan),
  });
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 1);
  assert.equal(result.scan.companies[0].ticker, "ACME");
});

test("invented sentence triggers exactly one retry", async () => {
  let calls = 0;
  const bad = buildValidScan();
  bad.companies[0].sentence = "Acme Corp said revenue fell sharply this quarter.";
  const result = await scanArticle({
    articleText: SAMPLE_ARTICLE,
    url: "https://example.com/a",
    transport: async (messages) => {
      calls += 1;
      if (calls === 1) return JSON.stringify(bad);
      assert.match(messages.at(-1).content, /quoted sentence does not appear in the article/);
      return JSON.stringify(buildValidScan());
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 2);
});

test("two invalid replies fail", async () => {
  const result = await scanArticle({ articleText: SAMPLE_ARTICLE, url: "", transport: async () => "{}" });
  assert.equal(result.ok, false);
  assert.equal(result.attempts, 2);
});
