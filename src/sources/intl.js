/**
 * Cross-border bidding: can a US company (Profullstack, Inc.) bid on a tender
 * from another English-speaking government, and in what currency?
 *
 * The rule of thumb, per country (2026):
 * - United Kingdom (Procurement Act 2023): any supplier may bid. Suppliers from
 *   "treaty states" (the US is one, through the WTO GPA) have enforceable rights
 *   on covered procurements (above the thresholds, notices marked coveredBy GPA).
 *   Below-threshold contracts can be reserved for UK-based suppliers or SMEs;
 *   the notice says so. Suppliers register on the Central Digital Platform
 *   (Find a Tender) before bidding.
 * - Canada: tenders covered by the WTO GPA are open to US suppliers with
 *   enforceable rights (CUSMA has no procurement chapter between the US and
 *   Canada). Tenders covered only by the Canadian Free Trade Agreement (CFTA) or
 *   no agreement may still accept foreign bids but can favour Canadian suppliers.
 *   Bids go through CanadaBuys (SAP Business Network) or the buyer's portal.
 * - Ireland (EU directives): above-threshold notices on TED are open to GPA
 *   parties, the US included. Suppliers register on etenders.gov.ie.
 *
 * `crossBorder()` turns a notice's own signals into a short verdict shown as a
 * pill (stored in `set_aside`) and a sentence in the description, so the fit
 * step and the person both see it.
 */

export const COUNTRIES = {
  GB: { name: 'United Kingdom', currency: 'GBP' },
  CA: { name: 'Canada', currency: 'CAD' },
  IE: { name: 'Ireland', currency: 'EUR' },
  AU: { name: 'Australia', currency: 'AUD' },
  NZ: { name: 'New Zealand', currency: 'NZD' },
  US: { name: 'United States', currency: 'USD' },
};

/** USD -> local, rough (override with FX_<CUR>=rate). Only used to price at our USD rate. */
const FX = { USD: 1, GBP: 0.79, CAD: 1.38, EUR: 0.92, AUD: 1.52, NZD: 1.67 };

/** The currency a solicitation is priced in: its own value's currency, else its country's. */
export function currencyFor(sol) {
  const m = /Estimated value:\s*([A-Z]{3})\b/.exec(sol?.description || '');
  if (m) return m[1];
  return COUNTRIES[sol?.region]?.currency || 'USD';
}

export function fxRate(currency, env = process.env) {
  const v = Number(env[`FX_${currency}`]);
  return Number.isFinite(v) && v > 0 ? v : FX[currency] || 1;
}

/** "GBP 533,000" (whole units). */
export function formatMoney(n, currency = 'USD') {
  const v = Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
  return currency === 'USD' ? `$${v}` : `${currency} ${v}`;
}

/**
 * The verdict for a US supplier.
 * signals: { country, agreements: [names], gpa: bool, ukOnly: bool, sme: bool, aboveThreshold: bool }
 * Returns { ok: 'yes'|'likely'|'check', pill, note }.
 */
export function crossBorder({ country, agreements = [], gpa, ukOnly, sme, aboveThreshold } = {}) {
  const hasGpa = gpa ?? agreements.some((a) => /WTO|GPA|Government Procurement/i.test(a));
  if (country === 'GB') {
    if (ukOnly) return { ok: 'check', pill: 'UK suppliers may be favoured', note: 'Cross-border: this notice may reserve the contract for UK-based suppliers or SMEs; read the eligibility section before bidding.' };
    if (hasGpa || aboveThreshold) return { ok: 'yes', pill: 'Open to US suppliers (GPA)', note: 'Cross-border: covered by the WTO GPA, so a US supplier has the same rights as a UK one. Register on the Central Digital Platform (Find a Tender) first.' };
    return { ok: 'likely', pill: 'Open to any supplier', note: `Cross-border: UK law lets any supplier bid${sme ? ' (flagged suitable for SMEs)' : ''}; below-threshold, so no treaty rights, and the buyer may prefer local suppliers.` };
  }
  if (country === 'CA') {
    if (hasGpa) return { ok: 'yes', pill: 'Open to US suppliers (GPA)', note: 'Cross-border: covered by the WTO GPA, so US suppliers may bid with full rights. Register on CanadaBuys (SAP Business Network).' };
    const domestic = agreements.some((a) => /CFTA|Canadian Free Trade/i.test(a));
    return { ok: 'check', pill: domestic ? 'Canadian suppliers may be favoured' : 'Check eligibility', note: `Cross-border: covered by ${agreements.join(', ') || 'no trade agreement'} only; foreign bids are not guaranteed equal treatment. Read the eligibility and Canadian-content clauses.` };
  }
  if (country === 'AU') {
    return { ok: 'yes', pill: 'Open to US suppliers (AUSFTA)', note: 'Cross-border: the Australia-US Free Trade Agreement and the WTO GPA cover state procurement above the thresholds, so US suppliers may bid. Large Victorian projects add Local Jobs First requirements. Register on the state tenders site.' };
  }
  if (country === 'IE') {
    return { ok: 'yes', pill: 'Open to US suppliers (EU/GPA)', note: 'Cross-border: an above-threshold EU tender (TED), open to WTO GPA parties including the US. Register on etenders.gov.ie.' };
  }
  return { ok: 'check', pill: 'Check eligibility', note: 'Cross-border: check whether foreign suppliers may bid.' };
}
