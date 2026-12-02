/**
 * County of Los Angeles open solicitations (LACoBids). The county publishes a
 * CSV of every open solicitation, linked from its public bid list; one GET per
 * run, every six hours. Bid documents sit behind the county's bid detail page
 * (a session form), so they stay a link for a person to open.
 */
import { http } from '../http.js';
import { prefilter } from '../fit.js';

export const ID = 'us.ca.lacounty.bids';
export const CSV_URL = 'https://camisvr.co.la.ca.us/LACoBids/Download/Rpt_Listing/OpenBidList.csv';
export const LIST_URL = 'https://camisvr.co.la.ca.us/LACoBids/BidLookUp/OpenBidList';

/** RFC 4180 CSV (quoted fields, doubled quotes, newlines inside quotes). */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); if (row.some((c) => c !== '')) rows.push(row); }
  return rows;
}

/** "12/09/2026 12:00PM" -> "2026-12-09". */
export function usDate(v) {
  const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(v || ''));
  return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null;
}

export function fromCsv(text) {
  const rows = parseCsv(text);
  const head = rows.shift() || [];
  const col = (name) => head.findIndex((h) => h.trim().toLowerCase() === name);
  const c = {
    url: col('bid url'), number: col('bid number'), title: col('bid title'), type: col('bid type'), dept: col('department'),
    desc: col('bid description'), comm: col('commodity description'), open: col('open date'), close: col('closing date'),
    cname: col('contact name'), cphone: col('contact phone'), cemail: col('contact email'),
  };
  if (c.number < 0 || c.title < 0) throw new Error('LA County CSV columns changed');
  const today = new Date().toISOString().slice(0, 10);
  const out = [];
  for (const r of rows) {
    const get = (k) => (c[k] >= 0 ? String(r[c[k]] ?? '').trim() : '');
    const url = get('url');
    const ext = /biddocidi=(\d+)/i.exec(url)?.[1] || get('number');
    const due = usDate(get('close'));
    if (!ext || !get('title') || (due && due < today)) continue;
    const commodity = get('comm');
    const s = {
      source: 'lacounty',
      ext_id: ext,
      number: get('number') || null,
      title: get('title'),
      agency: `County of Los Angeles${get('dept') ? ' / ' + get('dept') : ''}`,
      level: 'county',
      region: 'CA',
      url: url || LIST_URL,
      notice_type: get('type') || null,
      posted_at: usDate(get('open')),
      due_at: due,
      description: [get('desc'), commodity && `Commodity: ${commodity}`, get('close') && `Closes: ${get('close')} (Pacific)`].filter(Boolean).join('\n'),
      contacts: get('cname') || get('cemail') ? [{ name: get('cname'), email: get('cemail'), phone: get('cphone'), role: 'buyer' }] : [],
    };
    s.prefilter = prefilter(s);
    out.push(s);
  }
  return out;
}

export async function ingest({ fetcher = http() } = {}) {
  const r = await fetcher.text(CSV_URL);
  return fromCsv(r.text);
}

/** The CSV already carries the description and contact; the documents need a person on the county site. */
export async function readDocs(sol) {
  return {
    docs: [
      { kind: 'notice', name: 'County listing', url: sol.url, text: sol.description || '' },
      { kind: 'link', name: 'Bid documents (LACoBids bid page: attachments open there)', url: sol.url },
    ],
    fields: {},
  };
}
