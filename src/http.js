/**
 * Polite, read-only fetching. Page and JSON reads go through
 * @profullstack/scraper-daemon's fetcher (robots.txt, one request at a time per
 * host with a delay, 429 hold-back, public addresses only, size and time caps).
 * Binary RFP files (PDFs) need bytes, which that fetcher does not return, so
 * `fetchBytes` reads them under the same rules, from READ_ONLY_HOSTS only.
 */
import { createFetcher, hostGate, isPublicAddress } from '@profullstack/scraper-daemon';
import { lookup } from 'node:dns/promises';
import { READ_ONLY_HOSTS } from './safety.js';
import { VERSION } from './version.js';

export const USER_AGENT = `gov-contracts/${VERSION} (+https://gov.procurement.pit.world; read-only)`;

const gate = hostGate({ delayMs: Number(process.env.FETCH_DELAY_MS || 2000) });
let fetcher;
export function http() {
  fetcher ??= createFetcher({ userAgent: USER_AGENT, gate, timeoutMs: 30_000, maxBytes: 4_000_000 });
  return fetcher;
}

const allowedHost = (host) => READ_ONLY_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));

/** GET a file's bytes. Follows redirects (re-checking each hop), 4 MB and 45 s caps. */
export async function fetchBytes(url, { maxBytes = 4_000_000, timeoutMs = 45_000 } = {}) {
  const deadline = AbortSignal.timeout(timeoutMs);
  let at = url;
  for (let hop = 0; hop < 5; hop++) {
    const u = new URL(at);
    if (u.protocol !== 'https:' || !allowedHost(u.hostname)) throw new Error(`not a read-only source host: ${u.hostname}`);
    const addrs = await lookup(u.hostname, { all: true });
    if (!addrs.length || !addrs.every((a) => isPublicAddress(a.address))) throw new Error(`refusing non-public address for ${u.hostname}`);
    const res = await gate.run(u.host, () => fetch(u, { redirect: 'manual', signal: deadline, headers: { 'user-agent': USER_AGENT } }));
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      res.body?.cancel().catch(() => {});
      at = new URL(res.headers.get('location'), u).toString();
      continue;
    }
    if (!res.ok) {
      res.body?.cancel().catch(() => {});
      throw new Error(`${res.status} from ${u.hostname}`);
    }
    const len = Number(res.headers.get('content-length') || 0);
    if (len > maxBytes) {
      res.body?.cancel().catch(() => {});
      throw new Error(`file too large (${len} bytes)`);
    }
    const chunks = [];
    let total = 0;
    for await (const chunk of res.body) {
      total += chunk.length;
      if (total > maxBytes) throw new Error('file too large');
      chunks.push(chunk);
    }
    return { bytes: Buffer.concat(chunks), type: res.headers.get('content-type') || '', url: at };
  }
  throw new Error('too many redirects');
}

/** Plain text from HTML: drop scripts/styles/tags, decode the common entities, squeeze whitespace. */
export function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/p>|<\/li>|<\/h\d>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&rsquo;|&lsquo;/g, "'")
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&ndash;|&mdash;/g, '-')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

/** Text from a PDF (unpdf, pure JS). Returns '' for scanned PDFs with no text layer. */
export async function pdfText(bytes, maxChars = 60_000) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: true });
  return String(text || '').replace(/[ \t]+/g, ' ').slice(0, maxChars);
}
