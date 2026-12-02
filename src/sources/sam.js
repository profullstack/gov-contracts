/**
 * SAM.gov contract opportunities (federal). Datamart provider us.sam.opportunities.
 *
 * With SAM_API_KEY (a free key from a SAM.gov account) the official Get
 * Opportunities v2 API is used. Without one, the public, unauthenticated
 * search that sam.gov's own pages read (robots.txt does not disallow /api/),
 * at a few queries every six hours, one request at a time with a delay.
 * Read only: SAM.gov has no submission API and we would not use one.
 */
import { htmlToText, fetchBytes, http, pdfText } from '../http.js';
import { prefilter } from '../fit.js';

export const ID = 'us.sam.opportunities';
const SEARCH = 'https://sam.gov/api/prod/sgs/v1/search/';
const DETAIL = (id) => `https://sam.gov/api/prod/opps/v2/opportunities/${id}`;
const RESOURCES = (id) => `https://sam.gov/api/prod/opps/v3/opportunities/${id}/resources`;
const FILE = (rid) => `https://sam.gov/api/prod/opps/v3/opportunities/resources/files/${rid}/download`;
export const noticeUrl = (id) => `https://sam.gov/opp/${id}/view`;

/** Queries matching the niche focus (software, security, automation, hardware rental). */
export const QUERIES = [
  'software development',
  'cybersecurity',
  'information technology services',
  'automation artificial intelligence',
  'case management system',
  'cloud hosting',
  'GPU computing',
];

/** Notice types worth bidding on: solicitation, combined synopsis, presolicitation, sources sought, special notice. */
const KEEP_TYPES = new Set(['o', 'k', 'p', 'r', 's']);

const today = () => new Date().toISOString().slice(0, 10);

/** sam.gov answers 406 to a bare `Accept: application/json`; the browser's list works. */
const ACCEPT = { accept: 'application/json, text/plain, */*' };

function agencyFrom(org) {
  if (!Array.isArray(org)) return null;
  const names = org.map((o) => o?.name).filter(Boolean);
  if (!names.length) return null;
  return names.length > 1 ? `${names[0]} / ${names[names.length - 1]}` : names[0];
}

/** Map one public-search result to a solicitation, or null when it is not open and biddable. */
export function fromSearch(r) {
  if (!r || r.isCanceled || r.isActive === false) return null;
  if (!KEEP_TYPES.has(r.type?.code)) return null;
  const due = r.responseDate ? String(r.responseDate).slice(0, 10) : null;
  if (due && due < today()) return null;
  if (!due) {
    // Special notices and sources sought without a deadline: keep only recent ones.
    const posted = Date.parse(r.publishDate || '');
    if (!posted || Date.now() - posted > 30 * 86400_000) return null;
  }
  const description = htmlToText(r.descriptions?.[0]?.content || '').slice(0, 6000);
  const s = {
    source: 'sam',
    ext_id: r._id,
    number: r.solicitationNumber || null,
    title: String(r.title || '').trim(),
    agency: agencyFrom(r.organizationHierarchy),
    level: 'federal',
    region: 'US',
    url: noticeUrl(r._id),
    notice_type: r.type?.value || null,
    posted_at: r.publishDate || null,
    due_at: r.responseDate || null,
    description,
  };
  if (!s.title) return null;
  s.prefilter = prefilter(s);
  return s;
}

/** Map one official v2 API record. */
export function fromApi(r) {
  const due = r.responseDeadLine ? String(r.responseDeadLine).slice(0, 10) : null;
  if (r.active === 'No' || (due && due < today())) return null;
  const s = {
    source: 'sam',
    ext_id: r.noticeId,
    number: r.solicitationNumber || null,
    title: String(r.title || '').trim(),
    agency: r.fullParentPathName ? r.fullParentPathName.split('.').filter(Boolean).slice(0, 1).concat(r.fullParentPathName.split('.').slice(-1)).join(' / ') : null,
    level: 'federal',
    region: 'US',
    url: r.uiLink || noticeUrl(r.noticeId),
    notice_type: r.type || null,
    posted_at: r.postedDate || null,
    due_at: r.responseDeadLine || null,
    naics: r.naicsCode || null,
    set_aside: r.typeOfSetAsideDescription || null,
    contacts: (r.pointOfContact || []).map((c) => ({ name: c.fullName, email: c.email, phone: c.phone, role: c.type })),
    description: '',
  };
  s.prefilter = prefilter(s);
  return s.title ? s : null;
}

/** One ingest pass. Returns solicitations (deduped by id). */
export async function ingest({ fetcher = http(), queries = QUERIES, size = 25, apiKey = process.env.SAM_API_KEY } = {}) {
  const out = new Map();
  if (apiKey) {
    const fmt = (d) => `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
    const to = new Date();
    const from = new Date(Date.now() - 30 * 86400_000);
    for (const ncode of ['541511', '541512', '541513', '541519', '518210']) {
      const u = new URL('https://api.sam.gov/opportunities/v2/search');
      Object.entries({ api_key: apiKey, postedFrom: fmt(from), postedTo: fmt(to), ncode, limit: '200' }).forEach(([k, v]) => u.searchParams.set(k, v));
      const doc = await fetcher.json(u.toString(), ACCEPT);
      for (const r of doc.opportunitiesData || []) {
        const s = fromApi(r);
        if (s) out.set(s.ext_id, s);
      }
    }
    return [...out.values()];
  }
  for (const q of queries) {
    const u = new URL(SEARCH);
    Object.entries({ index: 'opp', page: '0', size: String(size), mode: 'search', is_active: 'true', sort: '-modifiedDate', q }).forEach(([k, v]) => u.searchParams.set(k, v));
    const doc = await fetcher.json(u.toString(), ACCEPT);
    for (const r of doc?._embedded?.results || []) {
      const s = fromSearch(r);
      if (s && !out.has(s.ext_id)) out.set(s.ext_id, s);
    }
  }
  return [...out.values()];
}

/**
 * Read a notice in full: its description, NAICS, set-aside and contacts, and the
 * text of up to `maxFiles` public PDF/text attachments.
 */
export async function readDocs(sol, { fetcher = http(), maxFiles = 3 } = {}) {
  const docs = [];
  const fields = {};
  try {
    const d = await fetcher.json(DETAIL(sol.ext_id), ACCEPT);
    const body = Array.isArray(d.description) ? d.description.map((x) => x?.body || '').join('\n') : String(d.description || '');
    const text = htmlToText(body);
    if (text) docs.push({ kind: 'notice', name: 'Notice description', url: sol.url, text: text.slice(0, 60_000), bytes: text.length });
    const n = d.data2?.naics?.[0]?.code?.[0];
    if (n) fields.naics = String(n);
    if (d.data2?.solicitation?.setAside) fields.set_aside = String(d.data2.solicitation.setAside);
    const poc = d.data2?.pointOfContact;
    if (Array.isArray(poc) && poc.length) fields.contacts = poc.map((c) => ({ name: c.fullName, email: c.email, phone: c.phone, role: c.type }));
  } catch (e) {
    docs.push({ kind: 'notice', name: 'Notice description', url: sol.url, error: String(e?.message || e).slice(0, 300) });
  }
  try {
    const r = await fetcher.json(RESOURCES(sol.ext_id), ACCEPT);
    const files = (r?._embedded?.opportunityAttachmentList || []).flatMap((l) => l.attachments || []).filter((a) => a.accessLevel === 'public');
    for (const a of files.filter((x) => x.type === 'link').slice(0, 5)) docs.push({ kind: 'link', name: a.name || 'Link', url: a.uri });
    let read = 0;
    for (const a of files.filter((x) => x.type === 'file')) {
      const name = a.name || 'attachment';
      const doc = { kind: 'file', name, url: FILE(a.resourceId), bytes: a.size || null };
      if (read >= maxFiles || !/\.(pdf|txt)$/i.test(name) || (a.size && a.size > 4_000_000)) {
        docs.push(doc);
        continue;
      }
      read++;
      try {
        const f = await fetchBytes(doc.url);
        doc.text = /\.txt$/i.test(name) ? f.bytes.toString('utf8').slice(0, 60_000) : await pdfText(f.bytes);
        doc.bytes = f.bytes.length;
      } catch (e) {
        doc.error = String(e?.message || e).slice(0, 300);
      }
      docs.push(doc);
    }
  } catch (e) {
    docs.push({ kind: 'link', name: 'Attachments', url: sol.url, error: String(e?.message || e).slice(0, 300) });
  }
  return { docs, fields };
}
