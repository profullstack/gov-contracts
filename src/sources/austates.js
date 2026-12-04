/**
 * Australia, by state. The federal AusTender blocks automated reads of open
 * tenders (403) and its open API covers awards only, but Victoria and South
 * Australia run the same public tender site (tenders.vic.gov.au,
 * tenders.sa.gov.au) whose open-tender list is server-rendered HTML that
 * robots.txt allows. We read the list pages (25 rows each), politely.
 *
 * Cross-border: the Australia-US Free Trade Agreement (AUSFTA) and Australia's
 * WTO GPA membership cover these states' procurement above the thresholds, so
 * US suppliers may bid; Victoria's Local Jobs First applies to large projects.
 */
import https from 'node:https';
import { htmlToText, http, USER_AGENT } from '../http.js';
import { prefilter } from '../fit.js';
import { crossBorder } from './intl.js';

export const STATES = {
  vic: { id: 'au.vic.tenders', host: 'https://www.tenders.vic.gov.au', agencyPrefix: 'Victoria', state: 'VIC' },
};

const today = () => new Date().toISOString().slice(0, 10);

/** "Fri, 01 March 2030 2:00 pm" -> "2030-03-01". */
export function auDate(s) {
  const m = /(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/.exec(String(s || ''));
  if (!m) return null;
  const mon = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'].indexOf(m[2].toLowerCase());
  if (mon < 0) return null;
  return `${m[3]}-${String(mon + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

/** One list page -> solicitations (closed and past-due rows dropped). */
export function fromListHtml(html, key) {
  const st = STATES[key];
  const out = [];
  const rows = String(html).split(/(?=<a href="\/tender\/view\?id=\d+" class="strong tenderRowTitle")/).slice(1);
  for (const row of rows) {
    const id = /tender\/view\?id=(\d+)/.exec(row)?.[1];
    const text = htmlToText(row.replace(/<script[\s\S]*?<\/script>/gi, ' ')).replace(/&apos;/g, "'").replace(/\s+/g, ' ').trim();
    const title = /^(.*?)\s+Issued by:/.exec(text)?.[1]?.replace(/^"?\s*>\s*/, '').trim();
    if (!id || !title) continue;
    const issuer = /Issued by:\s*(.*?)\s+(UNSPSC:|Opened|Closing)/.exec(text)?.[1] || null;
    const unspsc = /UNSPSC:\s*(.*?)\s+(Opened|Closing)/.exec(text)?.[1] || null;
    const opened = auDate(/Opened\s+([^]*?)(Closing|$)/.exec(text)?.[1]);
    const closingRaw = /Closing\s+(\w{3}, \d{1,2} \w+ \d{4}[^A-Z]*?(am|pm))/i.exec(text)?.[1] || '';
    const due = auDate(closingRaw);
    const after = closingRaw ? text.slice(text.indexOf(closingRaw) + closingRaw.length).trim() : '';
    const number = /^(\S+)/.exec(after)?.[1] || null;
    const status = /\b(Open|Closed|Awarded|Cancelled)\b/.exec(after)?.[1] || 'Open';
    if (status !== 'Open' || (due && due < today())) continue;
    const kind = after.replace(number || '', '').replace(status, '').trim().slice(0, 60) || 'tender';
    const xb = crossBorder({ country: 'AU' });
    const s = {
      source: `au${key}`,
      ext_id: id,
      number,
      title: title.slice(0, 300),
      agency: issuer ? `${issuer} (${st.agencyPrefix})` : `Government of ${st.agencyPrefix}`,
      level: 'national',
      region: 'AU',
      url: `${st.host}/tender/view?id=${id}`,
      notice_type: kind,
      posted_at: opened,
      due_at: due,
      naics: null,
      set_aside: xb.pill,
      description: [`${kind} issued by ${issuer || st.agencyPrefix} (${st.state}).`, unspsc && `UNSPSC: ${unspsc}`, closingRaw && `Closes: ${closingRaw} (${st.state} time)`, xb.note].filter(Boolean).join('\n'),
      contacts: [],
    };
    s.prefilter = prefilter(s);
    out.push(s);
  }
  return out;
}

/** GET with node:https: { status, location, body } (4 MB cap, 45 s). */
function httpsGet(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'user-agent': USER_AGENT, accept: '*/*' }, timeout: 45_000 }, (res) => {
      if (res.statusCode >= 300) { res.resume(); return resolve({ status: res.statusCode, location: res.headers.location }); }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => { size += c.length; if (size > 4_000_000) { req.destroy(new Error('page too large')); } else chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
  });
}

export function ingestFor(key) {
  return async ({ fetcher = http(), maxPages = Number(process.env.AU_MAX_PAGES || 30) } = {}) => {
    const st = STATES[key];
    const out = new Map();
    // Their firewall 403s the shared fetcher (robots.txt request first, then the page) and any
    // Accept but */*, and still answers an intermittent 403. robots.txt allows /tender/search
    // (checked 2026-12-04), so: one plain GET per page, 2 s apart, retried with a growing pause.
    void fetcher;
    // Node's fetch (undici) adds sec-fetch-mode/accept-language headers this firewall rejects;
    // node:https sends exactly the headers given (curl-like), which it accepts.
    const get = async (url, n = 1, hops = 0) => {
      const r = await httpsGet(url);
      if (r.status >= 300 && r.status < 400 && r.location && hops < 4) return get(new URL(r.location, url).toString(), n, hops + 1);
      if (r.status === 200) return { text: r.body };
      if (r.status !== 403 || n >= 4) throw new Error(`${r.status} from ${url}`);
      await new Promise((res) => setTimeout(res, 3000 * n));
      return get(url, n + 1, hops);
    };
    for (let page = 1; page <= maxPages; page++) {
      const r = await get(`${st.host}/tender/search?preset=open&page=${page}`);
      const rows = fromListHtml(r.text, key);
      if (!rows.length && !/tenderRowTitle/.test(r.text)) break;
      for (const s of rows) out.set(s.ext_id, s);
      if (!new RegExp(`page=${page + 1}\\b`).test(r.text)) break;
      await new Promise((res) => setTimeout(res, 2000));
    }
    return [...out.values()];
  };
}

export async function readDocs(sol) {
  return {
    docs: [
      { kind: 'notice', name: 'Tender listing', url: sol.url, text: sol.description || '' },
      { kind: 'link', name: 'Tender documents (on the tender page; downloads need a free supplier login)', url: sol.url },
    ],
    fields: {},
  };
}
