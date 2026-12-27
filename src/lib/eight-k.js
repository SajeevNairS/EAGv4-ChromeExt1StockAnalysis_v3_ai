// src/lib/eight-k.js — SEC Form 8-K item headlines, pure.
// EDGAR's submissions JSON carries each 8-K's item codes (a comma-joined
// string such as "2.02,9.01"); the titles below are the SEC's standard
// item titles from Item 103 of Regulation S-K. No network, no chrome —
// the extractors work on the `filings` array fetchSubmissions returns.
// Missing or unrecognized data is never invented: an unknown code keeps
// its code and gets a null title.
export const EIGHT_K_WINDOW_DAYS = 90;
export const EIGHT_K_LIMIT = 10;

// SEC standard item titles (Item 103 of Regulation S-K). Reserved codes
// have no operative title; they are listed so a headline still renders.
export const EIGHT_K_ITEM_TITLES = Object.freeze({
  "1.01": "Entry into a Material Definitive Agreement",
  "1.02": "Termination of a Material Definitive Agreement",
  "1.03": "Submission of Matters to a Vote of Security Holders",
  "1.04": "Reserved",
  "2.01": "Completion of Acquisition or Disposition of Assets",
  "2.02": "Results of Operations and Financial Condition",
  "2.03": "Creation of a Direct Financial Obligation or an Obligation under an Off-Balance Sheet Arrangement of a Registrant",
  "2.04": "Triggering Events That Accelerate or Increase a Direct Financial Obligation or an Obligation under an Off-Balance Sheet Arrangement",
  "2.05": "Costs Associated with Exit or Disposal Activities",
  "2.06": "Material Impairments",
  "2.07": "Disclosure of Information Required by Article 8 of Regulation S-K",
  "2.08": "Regulation FD Disclosure",
  "2.09": "Financial Statements and Exhibits",
  "3.01": "Notice of Delisting or Failure to Satisfy a Continued Listing Rule or Standard",
  "3.02": "Unregistered Sales of Equity Securities",
  "3.03": "Material Modification to Rights of Security Holders",
  "4.01": "Changes in Registrant's Certifying Accountant",
  "4.02": "Non-Reliance on Previously Issued Financial Statements",
  "5.01": "Changes in Control of Registrant",
  "5.02": "Departure of Directors or Certain Officers; Election of Directors; Appointment of Certain Officers",
  "5.03": "Material Modifications to Bylaws of Registrant",
  "5.04": "Submission of Matters to a Vote of Security Holders",
  "5.05": "Amendments to the Registrant's Code of Ethics, or Waiver of a Provision of the Code of Ethics",
  "5.06": "Submission of Nominees for Election as Directors",
  "5.07": "Submission of a Material Proposal by Security Holders",
  "5.08": "Shareholder Director Nominations",
  "6.01": "Reserved",
  "6.02": "Reserved",
  "6.03": "Reserved",
  "7.01": "Regulation FD Disclosure",
  "8.01": "Other Events",
  "9.01": "Financial Statements and Exhibits",
});

// Normalize an EDGAR `items` entry to an array of item-code strings.
// Accepts the live comma-joined string ("8.01,9.01"), an array of codes
// (or of comma-joined strings), or anything else (which becomes []).
export function parseItemCodes(value) {
  const raw = Array.isArray(value)
    ? value.flatMap((entry) => String(entry ?? "").split(","))
    : typeof value === "string"
      ? value.split(",")
      : [];
  const seen = new Set();
  const codes = [];
  for (const part of raw) {
    const code = part.trim();
    if (/^\d{1,2}\.\d{2}$/.test(code) && !seen.has(code)) {
      seen.add(code);
      codes.push(code);
    }
  }
  return codes;
}

// One item as a headline: "Item 2.02 — Results of Operations and
// Financial Condition". Unknown codes keep the code only.
export function itemHeadline(code) {
  const normalized = String(code ?? "").trim();
  const title = EIGHT_K_ITEM_TITLES[normalized] ?? null;
  return { code: normalized, title, headline: title ? `Item ${normalized} — ${title}` : `Item ${normalized}` };
}

// SEC archive URL for a filing document (same format alerts.filingUrl uses).
export function eightKUrl(cik, accession, primaryDocument) {
  const digits = String(cik ?? "").replace(/\D/g, "").replace(/^0+/, "") || "0";
  const accessionPath = String(accession ?? "").replace(/-/g, "");
  const base = `https://www.sec.gov/Archives/edgar/data/${digits}/${accessionPath}/`;
  return primaryDocument ? `${base}${primaryDocument}` : base;
}

function cutoffDate(now, windowDays) {
  return new Date(now - windowDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// Recent 8-K filings with their item headlines, newest first. Filings
// outside the window, without an accession number, or not form "8-K"
// are excluded; an 8-K whose item codes are unavailable still appears
// (items: []) rather than disappearing.
export function extractEightKEvents(filings, { now = Date.now(), windowDays = EIGHT_K_WINDOW_DAYS, limit = EIGHT_K_LIMIT, cik = null } = {}) {
  const cutoff = cutoffDate(now, windowDays);
  const today = new Date(now).toISOString().slice(0, 10);
  const cap = Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : EIGHT_K_LIMIT;
  return (Array.isArray(filings) ? filings : [])
    .filter((f) => f && f.form === "8-K" && typeof f.filingDate === "string" && f.filingDate >= cutoff && f.filingDate <= today && f.accessionNumber)
    .map((f) => ({
      filingDate: f.filingDate,
      accessionNumber: f.accessionNumber,
      primaryDocument: f.primaryDocument ?? null,
      url: eightKUrl(cik, f.accessionNumber, f.primaryDocument),
      items: parseItemCodes(f.items).map(itemHeadline),
    }))
    .sort((a, b) => (a.filingDate === b.filingDate
      ? String(b.accessionNumber).localeCompare(String(a.accessionNumber))
      : b.filingDate < a.filingDate ? -1 : 1))
    .slice(0, cap);
}
