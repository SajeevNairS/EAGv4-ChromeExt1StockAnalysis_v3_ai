// src/ui/extract-article.js — runs INSIDE the active tab via
// chrome.scripting.executeScript (no persistent content script). Prefers
// <article>, then <main>, then <body>; boilerplate elements are skipped.
// Must stay self-contained: executeScript injects only this function, so
// nothing may live in module scope.
export function extractPageText(doc = globalThis.document) {
  const SKIP_SELECTOR = "script, style, nav, header, footer, aside, form, noscript, [hidden], [aria-hidden='true']";
  if (!doc || !doc.body) return { title: "", url: "", text: "" };
  const clean = (root) => {
    const clone = root.cloneNode(true);
    clone.querySelectorAll(SKIP_SELECTOR).forEach((el) => el.remove());
    return clone.innerText ?? clone.textContent ?? "";
  };
  const article = doc.querySelector("article") ?? doc.querySelector("main") ?? doc.body;
  const text = (clean(article) || "").replace(/\s+/g, " ").trim();
  return {
    title: doc.title ?? "",
    url: globalThis.location?.href ?? "",
    text,
  };
}
