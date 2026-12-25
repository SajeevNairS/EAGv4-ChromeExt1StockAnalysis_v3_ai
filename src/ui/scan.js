// Article scan page: takes the article captured from the active tab (stored
// by the popup as "el:pendingScan"), runs the validated local scan, and
// renders companies with their verbatim evidence sentences.
import { escapeHtml } from "../lib/format.js";
import { getSettings } from "../sources/settings.js";
import { scanArticle } from "../llm/scan-article.js";
import { makeStreamingTransport } from "../llm/client.js";
import { isUsableArticleText, truncateArticle } from "../lib/article-text.js";

const $ = (id) => document.getElementById(id);
const root = $("scanRoot");
let abort = null;

function show(html) { root.innerHTML = html; }

function renderScan(scan, meta) {
  const rows = (Array.isArray(scan.companies) ? scan.companies : []).map((c) => `<tr>
    <td><b>${escapeHtml(c.name)}</b></td>
    <td>${c.ticker === "unlisted" ? `<span class="muted">unlisted</span>` : `<a href="${chrome.runtime.getURL(`src/ui/dashboard.html?ticker=${encodeURIComponent(c.ticker)}`)}">${escapeHtml(c.ticker)}</a>`}</td>
    <td class="conf">${Math.round((Number(c.confidence) || 0) * 100)}%</td>
    <td class="evidence"><span class="quote">“${escapeHtml(c.sentence)}”</span></td>
  </tr>`).join("");
  show(`<h2 style="margin-top:0">Article scan</h2>
    <p class="meta">${escapeHtml(meta.title || "Untitled article")} · <a href="${escapeHtml(meta.url)}" target="_blank" rel="noopener">${escapeHtml(meta.url)}</a></p>
    <p>${escapeHtml(scan.summary || "")}</p>
    ${rows ? `<table><thead><tr><th>Company</th><th>Ticker</th><th>Confidence</th><th>Evidence (verbatim from the article)</th></tr></thead><tbody>${rows}</tbody></table>`
      : `<p class="muted">No companies were identified in this article.</p>`}
    <div class="actions"><button class="btn primary" type="button" id="scanAgain">↻ Scan again</button></div>`);
  $("scanAgain")?.addEventListener("click", () => run(meta));
}

async function run(meta) {
  const settings = await getSettings();
  if (!settings.model) {
    show(`<h2 style="margin-top:0">Article scan</h2>
      <p class="warning">No local model is configured. Open <b>Settings</b>, set a model name (and endpoint if it is not the Ollama default) and make sure the server is running.</p>`);
    return;
  }
  const articleText = truncateArticle(meta.text);
  abort?.abort();
  abort = new AbortController();
  show(`<h2 style="margin-top:0">Article scan</h2>
    <p class="meta" id="scanStatus">Contacting ${escapeHtml(settings.model)}…</p>
    <pre class="stream" id="scanStream" aria-live="polite"></pre>
    <div class="actions"><button class="btn" type="button" id="scanCancel">Cancel</button></div>`);
  $("scanCancel")?.addEventListener("click", () => abort?.abort());
  let buffer = "";
  const transport = makeStreamingTransport({ settings });
  const result = await scanArticle({
    articleText,
    url: meta.url,
    transport,
    signal: abort.signal,
    onAttempt: (n) => { const el = $("scanStatus"); if (el) el.textContent = `Attempt ${n} — streaming…`; },
    onRetry: (errors) => { const el = $("scanStatus"); if (el) el.textContent = `First reply failed validation (${errors.length} issue${errors.length === 1 ? "" : "s"}); retrying once with the errors…`; },
    onDelta: (delta) => {
      buffer += delta;
      const el = $("scanStream");
      if (el) { el.textContent = buffer; el.scrollTop = el.scrollHeight; }
    },
  });
  if (abort?.signal.aborted) {
    show(`<h2 style="margin-top:0">Article scan</h2><p class="muted">Scan cancelled.</p>
      <div class="actions"><button class="btn primary" type="button" id="scanAgain">↻ Scan again</button></div>`);
    $("scanAgain")?.addEventListener("click", () => run(meta));
    return;
  }
  if (!result.ok) {
    show(`<h2 style="margin-top:0">Article scan</h2>
      <p class="warning">The model did not produce a valid scan after ${result.attempts} attempt${result.attempts === 1 ? "" : "s"}. Nothing was shown.</p>
      <div class="errors"><strong>Validation errors</strong><ul>${(result.errors ?? []).map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul></div>
      <div class="actions"><button class="btn primary" type="button" id="scanAgain">Try again</button></div>`);
    $("scanAgain")?.addEventListener("click", () => run(meta));
    return;
  }
  renderScan(result.scan, meta);
}

async function init() {
  $("openDashboard").addEventListener("click", () => chrome.tabs.create({ url: chrome.runtime.getURL("src/ui/dashboard.html") }));
  $("openSettings").addEventListener("click", () => chrome.runtime.openOptionsPage());
  let pending = null;
  try {
    const stored = await chrome.storage.local.get("el:pendingScan");
    pending = stored?.["el:pendingScan"] ?? null;
    if (pending) await chrome.storage.local.remove("el:pendingScan");
  } catch { /* storage unavailable: fall through to the empty state */ }
  if (!pending?.text || !isUsableArticleText(pending.text)) {
    show(`<h2 style="margin-top:0">Article scan</h2>
      <p class="muted">No usable article was captured. Open a news article, click the Equity Lens popup and choose <b>🔍 Scan this article</b>.</p>`);
    return;
  }
  run({ title: pending.title ?? "", url: pending.url ?? "", text: pending.text });
}

init();
