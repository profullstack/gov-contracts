/**
 * United Kingdom: two free, keyless OCDS feeds.
 *
 * - Contracts Finder (England, all values; below-threshold included):
 *   /Published/Notices/OCDS/Search?stages=tender&publishedFrom=&publishedTo=&size=100
 *   (100 a page, no cursor: we walk 2-day windows).
 * - Find a Tender (whole UK, above threshold, Procurement Act notices):
 *   /api/1.0/ocdsReleasePackages?stages=tender&updatedFrom=&limit=100, following links.next.
 *
 * Both say whether a US supplier can bid (sources/intl.js): Find a Tender marks
 * treaty coverage (`coveredBy` GPA); Contracts Finder marks SME suitability.
 */
import { htmlToText, http } from '../http.js';
import { prefilter } from '../fit.js';
import { crossBorder } from './intl.js';

export const CF_ID = 'gb.contractsfinder';
export const FTS_ID = 'gb.findatender';
const CF = 'https://www.contractsfinder.service.gov.uk/Published/Notices/OCDS/Search';
const FTS = 'https://www.find-tender.service.gov.uk/api/1.0/ocdsReleasePackages';

const today = () => new Date().toISOString().slice(0, 10);
const day = (n) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);

function valueLine(v) {
  const amt = v?.amount ?? v?.amountGross;
  return amt ? `Estimated value: ${v.currency || 'GBP'} ${Number(amt).toLocaleString('en-US')}` : null;
}

/** One OCDS tender release -> a solicitation (or null if closed/not a tender). */
export function fromRelease(r, source) {
  const t = r?.tender;
  if (!t?.title) return null;
  if (t.status && !['active', 'planned', 'planning'].includes(t.status)) return null;
  const due = t.tenderPeriod?.endDate ? String(t.tenderPeriod.endDate).slice(0, 10) : null;
  if (due && due < today()) return null;
  const buyer = (r.parties || []).find((p) => p.roles?.includes('buyer')) || r.buyer || {};
  const contact = buyer.contactPoint || {};
  const covered = [].concat(t.coveredBy || []).map(String);
  const sme = !!(t.suitability?.sme);
  const xb = crossBorder({
    country: 'GB',
    agreements: covered,
    gpa: covered.some((c) => /GPA/i.test(c)),
    aboveThreshold: source === 'ukfts' && covered.length > 0,
    ukOnly: /reserved for (uk|united kingdom)|uk[- ]based suppliers only|local suppliers only/i.test(`${t.description || ''} ${t.procurementMethodDetails || ''}`),
    sme,
  });
  const noticeUrl = source === 'ukcf'
    ? (t.documents || []).map((d) => d.url).find((u) => /contractsfinder.*\/Notice\//i.test(u || '')) || `https://www.contractsfinder.service.gov.uk/Notice/${String(r.id || '').replace(/-\d+$/, '')}`
    : `https://www.find-tender.service.gov.uk/Notice/${r.id}`;
  const cpv = t.classification?.id ? `${t.classification.id} ${t.classification.description || ''}`.trim() : null;
  const s = {
    source,
    ext_id: String(r.ocid || r.id),
    number: t.id && t.id !== r.ocid ? String(t.id) : null,
    title: String(t.title).slice(0, 300),
    agency: buyer.name || null,
    level: 'national',
    region: 'GB',
    url: noticeUrl,
    notice_type: t.procurementMethodDetails || t.procurementMethod || 'tender',
    posted_at: (t.datePublished || r.date || '').slice(0, 10) || null,
    due_at: due,
    naics: null,
    set_aside: xb.pill,
    description: [
      htmlToText(t.description || '').slice(0, 6000),
      valueLine(t.value),
      cpv && `CPV: ${cpv}`,
      t.submissionMethodDetails && `Submit via: ${t.submissionMethodDetails}`,
      sme && 'Suitable for SMEs.',
      covered.length && `Covered by: ${covered.join(', ')}`,
      xb.note,
    ].filter(Boolean).join('\n'),
    contacts: contact.email || contact.name ? [{ name: contact.name || '', email: contact.email || '', phone: contact.telephone || '', role: 'buyer' }] : [],
  };
  s.prefilter = prefilter(s);
  return s;
}

/**
 * Contracts Finder returns nothing when publishedTo is given, and at most 100
 * releases (~a week of tenders). Every 6 h we read the last CF_DAYS (7) days;
 * older notices stay in our store from earlier runs.
 */
export async function ingestContractsFinder({ fetcher = http(), days = Number(process.env.CF_DAYS || 7) } = {}) {
  const out = new Map();
  const doc = await fetcher.json(`${CF}?stages=tender&publishedFrom=${day(days)}&size=100`);
  for (const r of doc?.releases || []) {
    const s = fromRelease(r, 'ukcf');
    if (s) out.set(s.ext_id, s);
  }
  return [...out.values()];
}

export async function ingestFindATender({ fetcher = http(), days = Number(process.env.UK_DAYS || 14), maxPages = 20 } = {}) {
  const out = new Map();
  let url = `${FTS}?stages=tender&updatedFrom=${day(days)}T00:00:00&limit=100`;
  for (let p = 0; url && p < maxPages; p++) {
    const doc = await fetcher.json(url);
    for (const r of doc?.releases || []) {
      const s = fromRelease(r, 'ukfts');
      if (s) out.set(s.ext_id, s);
    }
    url = doc?.links?.next || null;
  }
  return [...out.values()];
}

export async function readDocs(sol) {
  return {
    docs: [
      { kind: 'notice', name: 'Notice', url: sol.url, text: sol.description || '' },
      { kind: 'link', name: 'Tender documents (on the notice page or the buyer\'s e-tendering portal)', url: sol.url },
    ],
    fields: {},
  };
}
