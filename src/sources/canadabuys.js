/**
 * Canada (federal): CanadaBuys open tender notices, a free open-data CSV
 * (Open Government Licence - Canada), refreshed daily. ~1,000 rows, ~6 MB, so
 * one plain GET per run (the shared fetcher caps at 4 MB). Bilingual columns;
 * we read the English ones. Trade agreements per notice decide whether a US
 * supplier is covered (sources/intl.js).
 */
import { htmlToText, USER_AGENT } from '../http.js';
import { prefilter } from '../fit.js';
import { parseCsv } from './lacounty.js';
import { crossBorder } from './intl.js';

export const ID = 'ca.canadabuys';
export const CSV_URL = 'https://canadabuys.canada.ca/opendata/pub/openTenderNotice-ouvertAvisAppelOffres.csv';
export const LIST_URL = 'https://canadabuys.canada.ca/en/tender-opportunities';

const today = () => new Date().toISOString().slice(0, 10);
const list = (v) => String(v || '').split(/\n|\*/).map((x) => x.trim()).filter(Boolean);

export function fromCsv(text) {
  const rows = parseCsv(text);
  const head = rows.shift() || [];
  const col = (prefix) => head.findIndex((h) => h.replace(/^﻿/, '').startsWith(prefix));
  const c = {
    title: col('title-titre-eng'), ref: col('referenceNumber'), sol: col('solicitationNumber'), pub: col('publicationDate'),
    close: col('tenderClosingDate'), status: col('tenderStatus-appelOffresStatut-eng'), gsin: col('gsinDescription-nibsDescription-eng'),
    unspsc: col('unspscDescription-eng'), cat: col('procurementCategory'), type: col('noticeType-avisType-eng'), method: col('procurementMethod-methodeApprovisionnement-eng'),
    trade: col('tradeAgreements-accordsCommerciaux-eng'), region: col('regionsOfDelivery-regionsLivraison-eng'), entity: col('contractingEntityName-nomEntitContractante-eng'),
    cname: col('contactInfoName'), cemail: col('contactInfoEmail'), cphone: col('contactInfoPhone'), url: col('noticeURL-URLavis-eng'), desc: col('tenderDescription-descriptionAppelOffres-eng'),
  };
  if (c.title < 0 || c.ref < 0) throw new Error('CanadaBuys CSV columns changed');
  const out = [];
  for (const r of rows) {
    const get = (k) => (c[k] >= 0 ? String(r[c[k]] ?? '').trim() : '');
    if (get('status') && !/open/i.test(get('status'))) continue;
    const due = get('close').slice(0, 10) || null;
    if (due && due < today()) continue;
    const agreements = list(get('trade')).filter((a) => !/refer to tender/i.test(a));
    const xb = crossBorder({ country: 'CA', agreements });
    const s = {
      source: 'canadabuys',
      ext_id: get('ref'),
      number: get('sol') || get('ref'),
      title: get('title').slice(0, 300),
      agency: get('entity') || 'Government of Canada',
      level: 'national',
      region: 'CA',
      url: get('url') || `${LIST_URL}?search_filter=${encodeURIComponent(get('sol') || get('ref'))}`,
      notice_type: get('type') || get('method') || 'tender',
      posted_at: get('pub').slice(0, 10) || null,
      due_at: due,
      naics: null,
      set_aside: xb.pill,
      description: [
        htmlToText(get('desc')).slice(0, 6000),
        get('gsin') && `GSIN: ${get('gsin')}`,
        get('unspsc') && `UNSPSC: ${get('unspsc')}`,
        get('region') && `Delivery: ${list(get('region')).join(', ')}`,
        agreements.length && `Trade agreements: ${agreements.join('; ')}`,
        xb.note,
      ].filter(Boolean).join('\n'),
      contacts: get('cname') || get('cemail') ? [{ name: get('cname'), email: get('cemail'), phone: get('cphone'), role: 'buyer' }] : [],
    };
    if (!s.ext_id || !s.title) continue;
    s.prefilter = prefilter(s);
    out.push(s);
  }
  return out;
}

export async function ingest() {
  const r = await fetch(CSV_URL, { headers: { 'user-agent': USER_AGENT, accept: 'text/csv,*/*' }, signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`CanadaBuys CSV: ${r.status}`);
  return fromCsv(await r.text());
}

export async function readDocs(sol) {
  return {
    docs: [
      { kind: 'notice', name: 'CanadaBuys notice', url: sol.url, text: sol.description || '' },
      { kind: 'link', name: 'Tender documents (CanadaBuys or the linked buyer portal)', url: sol.url },
    ],
    fields: {},
  };
}
