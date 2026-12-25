# Equity Lens — Live Demo Video Script

Target length: **about 4 minutes 15 seconds**. Narrate in real time while clicking — short
sentences, pause on every number. If a panel does not match "Expected on screen", stop and
use the fallback line rather than improvising.

## Pre-record checklist (2 minutes, off camera)

1. Reload the extension in `chrome://extensions` and confirm version **1.1.0**.
2. Settings: **Demo mode OFF**, benchmark `SPY`.
3. **Pre-warm NVDA once** (load it, wait for the banner). Prices are cached 6h and SEC
   data 12–24h, so the recorded take loads instantly.
4. Zoom the browser to **110%**, close unrelated tabs, mute notifications.
5. Start the recording (see Recording below) *before* the hook line. Count "three, two, one"
   silently, then begin.

## Recording

- **Screen:** 1920×1080, 30 fps. Use OBS (free) or Windows Game Bar (`Win + Alt + R`).
  Record the Chrome window only, not the whole desktop.
- **Voice:** narrate live into the headset mic. Keep the generated `demo/voiceover.mp3`
  handy as a backup track — if a take goes wrong mid-way, re-record from that scene and
  splice, or use the MP3 as narration over a clean silent screen capture.
- **Fallback on camera:** if the price banner shows a failure, pause, say the fallback
  line below, open https://stooq.com once, and retry. If it still fails, switch to
  **Demo mode → AAPL** and finish the demo on sample data, saying so.

## Shot list & narration

### 0:00 — Hook (popup)
**Do:** Click the Equity Lens toolbar icon. Hover the ticker field, then click **NVDA**.
**Say:**
> "Most stock tools ask you to trust a black box. Equity Lens shows you the filings, the
> prices, and the math — live, in your browser. No AI, no servers, no login."

### 0:25 — Load NVDA (banner + header)
**Do:** Wait for the load. Point at the banner and the company header.
**Say:**
> "One click loads NVIDIA. Fundamentals come from SEC filings. Prices come from Stooq —
> and if Stooq challenges automated clients, prices fall back to Yahoo Finance, and the
> banner tells you exactly which source served them."

**Expected:** Banner `Live data loaded for NVDA.` or `… — prices via Yahoo Finance
fallback (Stooq was unavailable)`. Header meta: `SEC EDGAR · Stooq` or `SEC EDGAR · Yahoo
Finance prices (fallback)`.

**Fallback line:** "If both price sources are down, the banner names both failures — I'll
clear the browser check and retry."

### 0:55 — Fundamentals & Health
**Do:** Stay on the Fundamentals tab. Scroll through the metric cards, then the Health
score.
**Say:**
> "Ten metrics, each traced to a specific SEC tag, with a documented fallback chain. If a
> metric is missing, you see 'Unavailable' — never a fabricated zero. And the health
> score grades six rules against real numbers — growth, margins, cash flow, leverage."

**Expected:** Real SEC figures (revenue, margins, free cash flow), Health score with an
actual value on every criterion — **not 0/6**.

### 1:35 — Returns & Technicals
**Do:** Click **Returns**. Scroll the yearly table, then the monthly heatmap. Point at a
grey cell, then at the technicals (RSI, moving averages).
**Say:**
> "Returns are computed from daily candles — yearly, and a monthly seasonality heatmap.
> Grey cells mean no trading data for that month. Below, technicals: RSI with Wilder
> smoothing, moving averages, and momentum — all labelled with the exact thresholds used."

**Expected:** Yearly return rows, a heatmap with some grey/null cells, RSI and averages.

### 2:15 — Valuation (DCF)
**Do:** Click **Valuation**. Leave the pre-filled inputs, then change the discount rate
once and watch the fair value move. Point at margin of safety and the sensitivity grid.
**Say:**
> "The DCF is seeded from the latest fiscal year — free cash flow, shares, net debt —
> then you stress-test it. Years one to five grow, six to ten fade, and a Gordon terminal
> value closes the model. Change the discount rate and every scenario and sensitivity
> cell recalculates instantly."

**Expected:** DCF pre-filled from NVDA's latest FY, fair value and margin of safety shown,
sensitivity grid populated.

### 2:55 — Peers
**Do:** Click **Peers**. Point at the comparison table.
**Say:**
> "Peers are curated by hand — AMD, Intel, Microsoft, Apple for NVIDIA — not guessed from
> an industry code. Same metrics, same rules, side by side, so the comparison is honest."

**Expected:** Table with AMD, INTC, MSFT, AAPL plus NVDA.

### 3:25 — Portfolio
**Do:** Click **Portfolio**, add NVDA (e.g. 10 shares at today's price), and show the
totals and benchmark line.
**Say:**
> "Finally, your own holdings — entered by hand, valued against live prices, tracked
> against the SPY benchmark. A holding with no price is flagged as missing, never silently
> dropped from the totals."

**Expected:** Holding row with live value, totals, benchmark SPY.

### 3:55 — Close
**Do:** Return to the dashboard home view; let the footer sources line sit on screen.
**Say:**
> "Equity Lens: deterministic research, straight from SEC filings and daily prices,
> running entirely in your browser. For education only — not investment advice. Thanks
> for watching."

## Publishing notes

- **Title:** Equity Lens — live SEC + price research in a Chrome extension (no AI)
- **Description:** first lines = hook + "Load any US ticker. Fundamentals from SEC XBRL,
  prices from Stooq with a Yahoo fallback, returns, technicals, two-stage DCF, curated
  peers, and a local portfolio." Add the repo link and the education-only disclaimer.
- **First 15 seconds decide retention:** keep the hook tight and load NVDA immediately.
