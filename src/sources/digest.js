/**
 * Bid digests forwarded by email (MyGovWatch weekly digests and the like).
 * Optional source: an operator POSTs the plain-text body (or the CLI reads a
 * file / stdin) and every listed solicitation is queued. Tracking links in the
 * digest are never stored or opened; the buyer's own page is found by a person.
 *
 * MyGovWatch's layout is parsed deterministically. Any other digest goes to a
 * model with a fixed JSON shape (when one is configured).
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { prefilter } from '../fit.js';

export const ID = 'email.digest';

const clean = (s) => String(s || '').replace(/\s+/g, ' ').replace(/^[*\s]+|[*\s]+$/g, '').trim();
const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 20);

/** "12/09/2026" -> "2026-12-09" */
const usDate = (v) => {
  const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(v || ''));
  return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null;
};

/** Federal / state / county / city from a buyer line like "Yolo County, CA" or "State of California". */
export function levelOf(buyer) {
  const b = String(buyer).toLowerCase();
  if (/\b(state of|department of|california state|caltrans|calpers)\b/.test(b) || /^state\b/.test(b)) return 'state';
  if (/\bcounty\b/.test(b)) return 'county';
  if (/\b(federal|u\.s\.|united states|dept of|army|navy|air force)\b/.test(b)) return 'federal';
  return 'city';
}

const regionOf = (buyer) => (/\b(CA|California)\b/.test(buyer) ? 'CA' : null);

function solicitation(buyer, title, due, extra = {}) {
  const t = clean(title).replace(/^\W+/, '');
  const b = clean(buyer);
  const s = {
    source: 'digest',
    ext_id: hash(`${b.toLowerCase()}|${t.toLowerCase()}`),
    number: /\b(RF[PQIB]|IFB|ITB)[\s-]*[A-Z0-9][\w.-]*\d[\w.-]*/i.exec(t)?.[0] || null,
    title: t,
    agency: b,
    level: levelOf(b),
    region: regionOf(b),
    url: null,
    notice_type: /\bRFI\b/i.test(t) ? 'Request for Information' : /\bRFQ\b/i.test(t) ? 'Request for Quote' : /\bRFP\b/i.test(t) ? 'Request for Proposal' : null,
    posted_at: null,
    due_at: due,
    description: `Listed in a forwarded bid digest${extra.from ? ` (${extra.from})` : ''}. Find the solicitation on the buyer's own procurement page.`,
    ...extra.fields,
  };
  s.prefilter = prefilter(s);
  return s;
}

/**
 * MyGovWatch: a buyer line wrapped in asterisks ("* Los Angeles County, CA *"),
 * the title on the following line(s), then "* Due Date: *12/09/2026".
 */
export function parseMyGovWatch(text) {
  const lines = String(text).replace(/\r/g, '').split('\n').map((l) => l.trim());
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const buyer = /^\*\s*([^*]+?)\s*\*$/.exec(lines[i]);
    if (!buyer || /due date|notified/i.test(buyer[1])) continue;
    const titleLines = [];
    let due = null;
    let j = i + 1;
    for (; j < lines.length && j < i + 12; j++) {
      const l = lines[j];
      if (!l) { if (titleLines.length) continue; else continue; }
      const d = /due date:\s*\*?\s*(\d{1,2}\/\d{1,2}\/\d{4})/i.exec(l);
      if (d) { due = usDate(d[1]); break; }
      if (/^\*\s*[^*]+\*$/.test(l) || /^\[image|^<https?:|^https?:/i.test(l)) break;
      titleLines.push(l);
    }
    if (titleLines.length && due) {
      out.push(solicitation(buyer[1], titleLines.join(' '), due, { from: 'MyGovWatch' }));
      i = j;
    }
  }
  return out;
}

const DigestSchema = z.object({
  solicitations: z.array(z.object({ buyer: z.string(), title: z.string(), due_date: z.string().nullable().default(null), number: z.string().nullable().default(null) })),
});

/** Parse a forwarded digest. Deterministic first; a model only for unknown layouts. */
export async function parseDigest(text, { ai } = {}) {
  const body = String(text || '').replace(/https?:\/\/\S+/g, ''); // never keep tracking links
  const mgw = parseMyGovWatch(body);
  if (mgw.length) return { parser: 'mygovwatch', solicitations: mgw };
  if (!ai) return { parser: 'none', solicitations: [] };
  const r = await ai.generateObject({
    system: 'Extract every government solicitation (RFP, RFQ, RFI, bid) listed in this email. Buyer = the agency. due_date as YYYY-MM-DD or null. JSON only.',
    user: body.slice(0, 12000),
    schema: DigestSchema,
    jsonSchema: z.toJSONSchema(DigestSchema),
    name: 'digest',
    feature: 'gov-contracts:digest',
    maxTokens: 2500,
  });
  return {
    parser: 'ai',
    solicitations: r.object.solicitations
      .filter((x) => x.title && x.buyer)
      .map((x) => solicitation(x.buyer, x.title, /^\d{4}-\d{2}-\d{2}$/.test(x.due_date || '') ? x.due_date : usDate(x.due_date), { fields: x.number ? { number: x.number } : {} })),
  };
}

export async function readDocs(sol) {
  return {
    docs: [{ kind: 'notice', name: 'Digest listing', text: `${sol.title}\nBuyer: ${sol.agency}\nDue: ${sol.due_at}\n${sol.description || ''}` }],
    fields: {},
  };
}
