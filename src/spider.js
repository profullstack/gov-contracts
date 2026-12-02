/**
 * Spider: read a bidder's own website so the niche profile comes from what the
 * company says it does, not a hand-written list.
 *
 * Pages are fetched through c0mpute's `crawl.fetch` workload first (house
 * rule), either through a `c0mpute jobs serve` bridge (C0MPUTE_JOBS_URL +
 * C0MPUTE_JOBS_TOKEN) or the local `c0mpute crawl fetch` CLI
 * (C0MPUTE_CRAWL_CLI=1). When the network has no free crawl worker, or neither
 * is configured, the page is read directly with the polite fetcher (robots.txt,
 * public addresses only, one request at a time per host). Every page records
 * which path read it.
 *
 * Same host only, sitemap first, then links, service/about pages first.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { http, htmlToText } from './http.js';

const run = promisify(execFile);

export const DEFAULT_MAX_PAGES = 40;
const SKIP_EXT = /\.(png|jpe?g|gif|webp|avif|svg|ico|css|js|mjs|json|xml|rss|atom|pdf|zip|gz|tgz|mp3|mp4|webm|mov|woff2?|ttf|eot|txt|wasm)$/i;
const SKIP_PATH = /\/(api|auth|login|signin|signup|register|logout|signout|cart|checkout|account|admin|wp-admin|wp-json|feed|tag|tags|cdn-cgi)(\/|$)/i;
const PRIORITY = /(service|solution|about|capabilit|expertise|what-we-do|work|case-stud|portfolio|industr|consult|agentic|\bai\b|security|automation|product|offering|stack|team|company|government|public-sector|hire)/i;

/** "profullstack.com", "https://profullstack.com/x" -> https://profullstack.com/ */
export function siteRoot(domain) {
  const raw = String(domain || '').trim();
  if (!raw) throw new Error('domain required');
  const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname)) throw new Error(`not a public domain: ${u.hostname}`);
  return new URL(`${u.protocol}//${u.host}/`);
}

const sameSite = (a, b) => a.replace(/^www\./, '') === b.replace(/^www\./, '');

/** Canonical form for de-duplication: no hash, no tracking query, no trailing slash. */
export function canonical(url) {
  const u = new URL(url);
  u.hash = '';
  for (const k of [...u.searchParams.keys()]) if (/^(utm_|ref$|fbclid|gclid|mc_)/i.test(k)) u.searchParams.delete(k);
  let s = u.toString();
  if (s.endsWith('/') && u.pathname !== '/') s = s.slice(0, -1);
  return s;
}

/** Same-site page links in an HTML document. */
export function extractLinks(html, base) {
  const root = new URL(base);
  const out = new Set();
  for (const m of String(html || '').matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1/gi)) {
    const href = m[2].trim();
    if (!href || /^(mailto|tel|javascript|data):/i.test(href) || href.startsWith('#')) continue;
    let u;
    try { u = new URL(href, root); } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || !sameSite(u.hostname, root.hostname)) continue;
    if (SKIP_EXT.test(u.pathname) || SKIP_PATH.test(u.pathname)) continue;
    if ([...u.searchParams.keys()].length > 2) continue;
    out.add(canonical(u.toString()));
  }
  return [...out];
}

/** <loc> entries of a sitemap (or sitemap index). */
export function parseSitemap(xml) {
  return [...String(xml || '').matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, '&'));
}

const tag = (html, re) => (re.exec(html)?.[1] || '').replace(/\s+/g, ' ').trim();

/** What the profile step needs from a page: title, description, headings, text. */
export function pageSummary(url, html) {
  const title = htmlToText(tag(html, /<title[^>]*>([\s\S]*?)<\/title>/i)).slice(0, 200);
  const description = htmlToText(
    tag(html, /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i) || tag(html, /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']*)["']/i),
  ).slice(0, 500);
  const headings = [...String(html).matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi)].map((m) => htmlToText(m[1]).replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 30);
  const main = /<main[\s\S]*?<\/main>/i.exec(html)?.[0] || String(html).replace(/<(nav|header|footer)[\s\S]*?<\/\1>/gi, ' ');
  const text = htmlToText(main).slice(0, 12_000);
  return { url, title, description, headings, text };
}

/* ------------------------------------------------------------ page fetchers -- */

/** crawl.fetch through a `c0mpute jobs serve` bridge. */
async function viaBridge(url, env) {
  const timeoutMs = Number(env.C0MPUTE_CRAWL_TIMEOUT_MS || 25_000);
  const r = await fetch(`${env.C0MPUTE_JOBS_URL.replace(/\/$/, '')}/v1/jobs`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.C0MPUTE_JOBS_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ workload: 'crawl.fetch', spec: { v: 1, url, timeout_ms: Math.min(timeoutMs, 20_000) }, max_price: Number(env.C0MPUTE_CRAWL_MAX_PRICE || 0.01), timeout_ms: timeoutMs }),
    signal: AbortSignal.timeout(timeoutMs + 5_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `bridge HTTP ${r.status}`), { busy: j.error === 'network_busy' || r.status === 503 });
  const res = j.result || {};
  if (!res.ok) throw new Error(res.error || 'crawl.fetch failed');
  return { status: res.output?.status, body: typeof res.output?.body === 'string' ? res.output.body : '', worker: j.worker };
}

/** crawl.fetch through the local c0mpute CLI. */
async function viaCli(url, env) {
  const secs = Math.ceil(Number(env.C0MPUTE_CRAWL_TIMEOUT_MS || 25_000) / 1000);
  try {
    const { stdout } = await run(env.C0MPUTE_BIN || 'c0mpute', ['crawl', 'fetch', url, '--max-price', String(env.C0MPUTE_CRAWL_MAX_PRICE || 0.01), '--timeout-secs', String(secs)], {
      timeout: (secs + 15) * 1000, maxBuffer: 8_000_000, env: { ...process.env, RUST_LOG: 'error' },
    });
    const j = JSON.parse(stdout);
    if (!j.ok) throw new Error(j.error || 'crawl.fetch failed');
    return { status: j.output?.status, body: typeof j.output?.body === 'string' ? j.output.body : '' };
  } catch (e) {
    const msg = String(e?.stderr || e?.message || e);
    throw Object.assign(new Error(/network_busy/.test(msg) ? 'network_busy' : msg.split('\n').filter(Boolean).pop()?.slice(0, 200) || 'c0mpute crawl failed'), { busy: /network_busy|NoPeers/.test(msg) });
  }
}

export function c0mputeCrawlMode(env = process.env) {
  if (env.C0MPUTE_CRAWL === '0') return null;
  if (env.C0MPUTE_JOBS_URL && env.C0MPUTE_JOBS_TOKEN) return 'bridge';
  if (env.C0MPUTE_CRAWL_CLI === '1') return 'cli';
  return null;
}

/**
 * A page fetcher that tries c0mpute, then reads directly. After the network
 * says it is busy twice, the rest of this crawl goes direct (each busy answer
 * costs ~45 s).
 */
export function makePageFetcher(env = process.env) {
  const mode = c0mputeCrawlMode(env);
  let busy = 0;
  const notes = [];
  async function fetchPage(url) {
    if (mode && busy < 2) {
      try {
        const r = mode === 'bridge' ? await viaBridge(url, env) : await viaCli(url, env);
        if (r.status && r.status >= 400) throw new Error(`HTTP ${r.status}`);
        busy = 0;
        return { html: r.body, via: `c0mpute:${mode}` };
      } catch (e) {
        if (e.busy) busy++;
        if (notes.length < 5) notes.push(`c0mpute ${mode}: ${String(e.message).slice(0, 160)}`);
      }
    }
    const r = await http().text(url, { accept: 'text/html,application/xhtml+xml' });
    if (r.status >= 400) throw new Error(`HTTP ${r.status}`);
    return { html: r.text, via: 'direct' };
  }
  fetchPage.mode = mode;
  fetchPage.notes = notes;
  return fetchPage;
}

/**
 * Crawl one site. Returns { root, pages: [{url, title, description, headings, text, via}], errors, via, notes }.
 * `fetchPage(url) -> {html, via}` can be passed in (tests, the CLI).
 */
const sitemapText = async (url) => {
  const r = await http().text(url, { accept: 'application/xml,text/xml' });
  return r.status < 400 ? r.text : '';
};

export async function crawlSite(domain, { maxPages = DEFAULT_MAX_PAGES, fetchPage = makePageFetcher(), fetchSitemap = sitemapText, onPage } = {}) {
  const root = siteRoot(domain);
  const cap = Math.max(1, Math.min(Number(maxPages) || DEFAULT_MAX_PAGES, 200));
  const queue = [canonical(root.toString())];
  const seen = new Set(queue);
  const pages = [];
  const errors = [];
  const push = (u) => {
    if (seen.has(u) || seen.size > cap * 6) return;
    seen.add(u);
    queue.push(u);
  };

  // Sitemap first: it lists the pages the owner thinks matter.
  try {
    const sm = await fetchSitemap(new URL('/sitemap.xml', root).toString());
    if (sm) {
      let locs = parseSitemap(sm);
      const nested = locs.filter((l) => /\.xml(\?|$)/i.test(l)).slice(0, 3);
      for (const n of nested) {
        try { locs = locs.concat(parseSitemap(await fetchSitemap(n))); } catch { /* a missing child sitemap is fine */ }
      }
      for (const l of locs) {
        try {
          const u = new URL(l);
          if (sameSite(u.hostname, root.hostname) && !SKIP_EXT.test(u.pathname) && !SKIP_PATH.test(u.pathname)) push(canonical(u.toString()));
        } catch { /* skip bad loc */ }
      }
    }
  } catch { /* no sitemap */ }

  const next = () => {
    // Service and about pages before blog posts.
    const i = queue.findIndex((u) => PRIORITY.test(new URL(u).pathname));
    return queue.splice(i >= 0 && pages.length > 0 ? i : 0, 1)[0];
  };

  while (queue.length && pages.length < cap) {
    const url = next();
    try {
      const { html, via } = await fetchPage(url);
      if (!/<html|<body|<title|<h1/i.test(html)) continue;
      const p = { ...pageSummary(url, html), via };
      if (p.text.length < 40 && !p.title) continue;
      pages.push(p);
      onPage?.(p);
      for (const l of extractLinks(html, url)) push(l);
    } catch (e) {
      errors.push({ url, error: String(e?.message || e).slice(0, 200) });
      if (errors.length > cap) break;
    }
  }
  const via = {};
  for (const p of pages) via[p.via] = (via[p.via] || 0) + 1;
  return { root: root.toString(), pages, errors: errors.slice(0, 20), via, notes: fetchPage.notes || [] };
}
