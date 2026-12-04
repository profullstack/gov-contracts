/**
 * Ireland through TED (the EU's Tenders Electronic Daily), the free anonymous
 * Search API v3. Ireland is the EU's English-speaking member, and TED carries
 * its above-threshold contract notices, which are open to WTO GPA suppliers
 * (the US included).
 *
 * The search endpoint is a POST with a JSON query, but it only reads: no key,
 * no account, nothing written. One request per page, a few pages per run.
 */
import { USER_AGENT } from '../http.js';
import { prefilter } from '../fit.js';
import { crossBorder } from './intl.js';

export const ID = 'eu.ted.ireland';
export const SEARCH = 'https://api.ted.europa.eu/v3/notices/search';
const FIELDS = ['publication-number', 'notice-title', 'buyer-name', 'deadline-receipt-tender-date-lot', 'description-proc', 'classification-cpv', 'estimated-value-proc', 'estimated-value-cur-proc', 'publication-date', 'links'];

const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
const today = () => new Date().toISOString().slice(0, 10);
const eng = (v) => (v == null ? '' : typeof v === 'string' ? v : Array.isArray(v) ? eng(v[0]) : eng(v.eng ?? v.ENG ?? Object.values(v)[0]));

export function fromNotice(n) {
  const pn = n['publication-number'];
  const title = eng(n['notice-title']).replace(/^Ireland\s+[–-]\s+/, '');
  if (!pn || !title) return null;
  const deadlines = [].concat(n['deadline-receipt-tender-date-lot'] || []).map((d) => String(d).slice(0, 10)).sort();
  const due = deadlines.find((d) => d >= today()) || null;
  if (deadlines.length && !due) return null;
  const xb = crossBorder({ country: 'IE', gpa: true });
  const cur = eng(n['estimated-value-cur-proc']) || 'EUR';
  const val = eng(n['estimated-value-proc']);
  const s = {
    source: 'ted',
    ext_id: pn,
    number: pn,
    title: title.slice(0, 300),
    agency: eng(n['buyer-name']).replace(/_\d+$/, '') || null,
    level: 'national',
    region: 'IE',
    url: n.links?.html?.ENG || `https://ted.europa.eu/en/notice/-/detail/${pn}`,
    notice_type: 'contract notice',
    posted_at: String(eng(n['publication-date']) || '').slice(0, 10) || null,
    due_at: due,
    naics: null,
    set_aside: xb.pill,
    description: [
      eng(n['description-proc']).slice(0, 6000),
      val && `Estimated value: ${cur} ${Number(val).toLocaleString('en-US')}`,
      n['classification-cpv'] && `CPV: ${[...new Set([].concat(n['classification-cpv']))].slice(0, 6).join(', ')}`,
      xb.note,
    ].filter(Boolean).join('\n'),
    contacts: [],
  };
  s.prefilter = prefilter(s);
  return s;
}

export async function ingest({ days = Number(process.env.TED_DAYS || 21), maxPages = 5 } = {}) {
  const from = ymd(new Date(Date.now() - days * 86400_000));
  const out = new Map();
  for (let page = 1; page <= maxPages; page++) {
    const r = await fetch(SEARCH, {
      method: 'POST', // read-only search; TED's API takes the query as a JSON body
      headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': USER_AGENT },
      body: JSON.stringify({ query: `buyer-country=IRL AND notice-type=cn-standard AND publication-date>=${from}`, fields: FIELDS, limit: 100, page, paginationMode: 'PAGE_NUMBER', scope: 'ACTIVE' }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!r.ok) throw new Error(`TED search: ${r.status}`);
    const j = await r.json();
    for (const n of j.notices || []) {
      const s = fromNotice(n);
      if (s) out.set(s.ext_id, s);
    }
    if ((j.notices || []).length < 100) break;
    await new Promise((res) => setTimeout(res, 2000));
  }
  return [...out.values()];
}

export async function readDocs(sol) {
  return {
    docs: [
      { kind: 'notice', name: 'TED notice', url: sol.url, text: sol.description || '' },
      { kind: 'link', name: 'Tender documents (linked from the notice; usually etenders.gov.ie)', url: sol.url },
    ],
    fields: {},
  };
}
