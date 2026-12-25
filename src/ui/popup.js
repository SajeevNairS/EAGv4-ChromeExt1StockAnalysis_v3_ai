// Popup: quick ticker entry → full dashboard. No data fetching here.
import { getSettings } from "../sources/demo.js";
import { loadPortfolio } from "../sources/portfolio-store.js";
import { fetchAlerts, newSinceLastCheck } from "../sources/alerts.js";

const $ = (id) => document.getElementById(id);
function openDashboard(ticker) {
  const url = chrome.runtime.getURL(`src/ui/dashboard.html${ticker ? `?ticker=${encodeURIComponent(ticker)}` : ""}`);
  chrome.tabs.create({ url });
  window.close();
}
$("searchForm").addEventListener("submit", (event) => {
  event.preventDefault();
  openDashboard($("ticker").value.trim().toUpperCase());
});
document.querySelectorAll("[data-quick]").forEach((btn) => btn.addEventListener("click", () => openDashboard(btn.dataset.quick)));
$("scanArticle").addEventListener("click", async () => {
  const status = $("scanStatus");
  const btn = $("scanArticle");
  btn.disabled = true;
  status.textContent = "Extracting article from the active tab…";
  try {
    const result = await chrome.runtime.sendMessage({ type: "extract-active-tab" });
    if (!result?.ok) {
      status.textContent = result?.error ?? "Could not extract this page.";
      return;
    }
    await chrome.storage.local.set({ "el:pendingScan": { title: result.title, url: result.url, text: result.text, at: Date.now() } });
    chrome.tabs.create({ url: chrome.runtime.getURL("src/ui/scan.html") });
    window.close();
  } catch (err) {
    status.textContent = err?.message ?? "Could not extract this page.";
  } finally {
    btn.disabled = false;
  }
});
$("researchArticle").addEventListener("click", async () => {
  const status = $("scanStatus");
  const btn = $("researchArticle");
  btn.disabled = true;
  status.textContent = "Extracting article from the active tab…";
  try {
    const result = await chrome.runtime.sendMessage({ type: "extract-active-tab" });
    if (!result?.ok) {
      status.textContent = result?.error ?? "Could not extract this page.";
      return;
    }
    const found = new Set();
    for (const match of String(result.text ?? "").matchAll(/\b[A-Z]{1,5}\b/g)) found.add(match[0]);
    const tickers = [...found].filter((t) => !["THE", "AND", "FOR", "WITH", "THAT", "THIS", "FROM", "UP", "IN", "ON", "AT", "TO", "OF", "IS", "IT", "AS", "BY", "BE", "ARE", "WAS", "US", "SEC", "AI", "CEO", "CFO", "IPO", "GDP"].includes(t));
    if (!tickers.length) {
      status.textContent = "No company tickers found in this article.";
      return;
    }
    const question = `Research these companies from the article: ${tickers.join(", ")}. Compare fundamentals and valuation, and say which looks best supported.`;
    await chrome.storage.local.set({ "el:pendingScan": { title: result.title, url: result.url, text: result.text, at: Date.now(), question } });
    chrome.tabs.create({ url: chrome.runtime.getURL("src/ui/dashboard.html?tab=agent") });
    window.close();
  } catch (err) {
    status.textContent = err?.message ?? "Could not extract this page.";
  } finally {
    btn.disabled = false;
  }
});
$("openDashboard").addEventListener("click", () => openDashboard());
$("openSettings").addEventListener("click", () => chrome.runtime.openOptionsPage());
(async () => {
  const settings = await getSettings();
  $("demoBadge").classList.toggle("hidden", !settings.demoMode);
  const holdings = await loadPortfolio();
  $("portfolioLine").textContent = `Portfolio: ${holdings.length} holding${holdings.length === 1 ? "" : "s"} · Benchmark ${settings.benchmark}`;
  if (holdings.length) {
    try {
      const res = await fetchAlerts(holdings);
      if (res.ok) {
        const fresh = await newSinceLastCheck(res.alerts);
        if (fresh.length) {
          $("alertsCount").textContent = String(fresh.length);
          const list = $("alertsList");
          list.replaceChildren();
          for (const alert of fresh) {
            const li = document.createElement("li");
            const link = document.createElement("a");
            link.href = alert.url;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            link.textContent = `${alert.ticker} · ${alert.form} · ${alert.filingDate}`;
            li.appendChild(link);
            list.appendChild(li);
          }
          $("alertsSection").classList.remove("hidden");
        }
      }
    } catch { /* alerts are best-effort; the popup stays usable without them */ }
  }

})();
