// Options page: benchmark + demo mode + local-model settings
// (chrome.storage.sync) and cache controls.
import { getSettings, saveSettings } from "../sources/settings.js";
import { cacheStats, clearCache } from "../sources/cache.js";
import { streamChat } from "../llm/client.js";

const $ = (id) => document.getElementById(id);

function showModelError(message) {
  const el = $("modelError");
  el.textContent = message;
  el.hidden = !message;
}

async function refreshCacheStats() {
  const stats = await cacheStats().catch(() => ({ count: 0 }));
  $("cacheStats").textContent = `${stats.count} cached ${stats.count === 1 ? "entry" : "entries"}`;
}

async function init() {
  const settings = await getSettings();
  $("benchmark").value = settings.benchmark || "SPY";
  $("demoMode").checked = Boolean(settings.demoMode);
  $("baseUrl").value = settings.baseUrl || "";
  $("model").value = settings.model || "";
  $("temperature").value = Number.isFinite(settings.temperature) ? settings.temperature : 0;
  $("maxTokens").value = Number.isFinite(settings.maxTokens) ? settings.maxTokens : 32768;
  await refreshCacheStats();

  $("settingsForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const baseUrl = $("baseUrl").value.trim();
    const temperature = Number($("temperature").value);
    const maxTokens = Number($("maxTokens").value);
    if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 131072) {
      showModelError("Max tokens must be a whole number between 1 and 131072 (default 32768).");
      return;
    }
    if (!baseUrl.startsWith("http://") && !baseUrl.startsWith("https://")) {
      showModelError("The endpoint URL must start with http:// (for example http://localhost:8000/v1/ — the /chat/completions path is added automatically).");
      return;
    }
    if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
      showModelError("Temperature must be a number between 0 and 2.");
      return;
    }
    showModelError("");
    const saved = await saveSettings({
      benchmark: $("benchmark").value.trim() || "SPY",
      demoMode: $("demoMode").checked,
      baseUrl,
      model: $("model").value.trim(),
      temperature,
      maxTokens,
    });
    $("status").textContent = saved ? "Settings saved." : "Settings could not be saved (storage unavailable).";
  });

  // Test the values currently in the form (not just the saved ones), so a
  // typo can be caught before it is saved. The real error text is shown.
  $("testModel").addEventListener("click", async () => {
    const status = $("modelTestStatus");
    const baseUrl = $("baseUrl").value.trim();
    const model = $("model").value.trim();
    const temperature = Number($("temperature").value);
    const maxTokens = Number($("maxTokens").value);
    if (!model) {
      status.textContent = "Enter a model name first.";
      return;
    }
    status.textContent = "Testing…";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    await streamChat({
      messages: [{ role: "user", content: "Reply with JSON only: {\"ok\":true}" }],
      settings: { baseUrl, model, temperature: Number.isFinite(temperature) ? temperature : 0, maxTokens: Number.isInteger(maxTokens) && maxTokens > 0 ? maxTokens : 32768 },
      fetchFn: (url, options) => fetch(url, options),
      signal: controller.signal,
      onDone: () => { clearTimeout(timer); status.textContent = "Connection works — the local model replied."; },
      onError: (err) => { clearTimeout(timer); status.textContent = `Connection failed: ${err.message}`; },
    });
  });

  $("clearCache").addEventListener("click", async () => {
    await clearCache();
    await refreshCacheStats();
    $("status").textContent = "Cache cleared.";
  });
}
init();
