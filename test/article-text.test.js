import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeWhitespace, splitSentences, isUsableArticleText, truncateArticle } from "../src/lib/article-text.js";

test("normalizeWhitespace collapses runs and trims", () => {
  assert.equal(normalizeWhitespace("  a \n\t b  "), "a b");
  assert.equal(normalizeWhitespace(null), "");
});

test("splitSentences keeps terminators and keeps decimals intact", () => {
  assert.deepEqual(
    splitSentences("Shares rose 12.5% on Tuesday. Apple Inc. said demand held. It added: \"We are pleased.\""),
    ["Shares rose 12.5% on Tuesday.", "Apple Inc. said demand held.", "It added: \"We are pleased.\""],
  );
});

test("splitSentences keeps a trailing fragment", () => {
  assert.deepEqual(splitSentences("First sentence here. Trailing fragment"), ["First sentence here.", "Trailing fragment"]);
  assert.deepEqual(splitSentences(""), []);
});

test("isUsableArticleText requires enough characters and sentences", () => {
  assert.equal(isUsableArticleText("Short."), false);
  assert.equal(isUsableArticleText("One. Two. Three. ".repeat(20)), true);
  assert.equal(isUsableArticleText("Only one long sentence here with plenty of characters to pass the length gate easily."), false);
  assert.equal(isUsableArticleText(null), false);
});

test("truncateArticle cuts on a sentence boundary", () => {
  const text = "First sentence here. Second sentence here. Third sentence here. Fourth sentence here.";
  const out = truncateArticle(text, 40);
  assert.ok(out.length <= 40, `got ${out.length}`);
  assert.ok(out.endsWith("."));
  assert.equal(out, "First sentence here.");
});

test("truncateArticle leaves short text alone and hard-cuts a single long sentence", () => {
  assert.equal(truncateArticle("Short text."), "Short text.");
  const long = "A".repeat(100) + ".";
  assert.equal(truncateArticle(long, 10).length, 10);
});
