/**
 * The bidder's niche profile, derived from its own website.
 *
 *   crawl (spider.js, c0mpute crawl.fetch first) -> index the pages (SQLite
 *   FTS5) -> a model names the niches, keywords, NAICS and non-fits from what
 *   the pages say (c0mpute first, OpenAI/Claude fallback) -> save as the active
 *   profile -> re-screen every open solicitation against it.
 *
 * Without a model, niches come from NICHE_LIBRARY: a niche is kept when the
 * site's own text uses its keywords. An operator can edit the result.
 */
import { z } from 'zod';
import { makeAi } from './ai.js';
import { DEFAULT_PROFILE, NICHE_LIBRARY, BASE_NEGATIVE, activeProfile, keywordFragment, matchBest, normalizeProfile } from './niche.js';
import { defaultOrg, getOrg, loadOrgs, saveOrgProfile } from './orgs.js';
import { crawlSite } from './spider.js';
import { logRun, now, openDb } from './store.js';

/* ------------------------------------------------------------------ storage -- */

let ready = false;
function db() {
  const d = openDb();
  if (ready) return d;
  d.exec(`
CREATE TABLE IF NOT EXISTS profile (
  id TEXT PRIMARY KEY,               -- 'active'
  domain TEXT,
  data TEXT NOT NULL,                -- JSON profile (niche.js normalizeProfile)
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS profile_pages (
  url TEXT PRIMARY KEY,
  domain TEXT NOT NULL,
  title TEXT,
  description TEXT,
  headings TEXT,                     -- JSON array
  text TEXT,
  via TEXT,                          -- c0mpute:bridge | c0mpute:cli | direct | pushed
  fetched_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS pp_domain ON profile_pages(domain);
CREATE VIRTUAL TABLE IF NOT EXISTS profile_pages_fts USING fts5(url UNINDEXED, title, headings, text, tokenize = 'porter');
`);
  ready = true;
  return d;
}

const pj = (v, d) => { try { return JSON.parse(v); } catch { return d; } };
const hostOf = (domain) => String(domain).replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/^www\./, '').toLowerCase();

/** Load every org's saved profile into niche.js. Called at start. Returns the default org's. */
export function loadProfile() {
  db();
  loadOrgs();
  return activeProfile();
}

/** Save an org's niche profile (the default org without an id). Returns it. */
export function saveProfile(p, orgId) {
  return saveOrgProfile(normalizeProfile(p), orgId).profile;
}

/** An org's niche profile (the default org without an id), with its org and page count. */
export function getProfile(orgId) {
  const o = getOrg(orgId) || defaultOrg();
  const p = o.profile;
  const pages = db().prepare('SELECT COUNT(*) AS n FROM profile_pages WHERE domain = ?').get(hostOf(o.domain || p.domain || '')).n;
  return { ...p, domain: o.domain || p.domain, org_id: o.id, org_name: o.name, indexed_pages: pages };
}

/** Replace a domain's indexed pages. */
export function indexPages(domain, pages) {
  const d = db();
  const host = hostOf(domain);
  const old = d.prepare('SELECT url FROM profile_pages WHERE domain = ?').all(host).map((r) => r.url);
  const delFts = d.prepare('DELETE FROM profile_pages_fts WHERE url = ?');
  for (const u of old) delFts.run(u);
  d.prepare('DELETE FROM profile_pages WHERE domain = ?').run(host);
  const ins = d.prepare('INSERT OR REPLACE INTO profile_pages (url, domain, title, description, headings, text, via, fetched_at) VALUES (?,?,?,?,?,?,?,?)');
  const fts = d.prepare('INSERT INTO profile_pages_fts (url, title, headings, text) VALUES (?,?,?,?)');
  const t = now();
  for (const p of pages) {
    const headings = Array.isArray(p.headings) ? p.headings.slice(0, 30).map((x) => String(x).slice(0, 200)) : [];
    const text = String(p.text || '').slice(0, 12_000);
    ins.run(String(p.url).slice(0, 2000), host, String(p.title || '').slice(0, 200), String(p.description || '').slice(0, 500), JSON.stringify(headings), text, String(p.via || 'pushed').slice(0, 40), t);
    fts.run(String(p.url).slice(0, 2000), String(p.title || ''), headings.join('\n'), text);
  }
  return pages.length;
}

export function pagesFor(domain, { withText = false } = {}) {
  const cols = withText ? '*' : 'url, title, description, via, fetched_at, length(text) AS text_chars';
  return db().prepare(`SELECT ${cols} FROM profile_pages WHERE domain = ? ORDER BY url`).all(hostOf(domain)).map((r) => (r.headings ? { ...r, headings: pj(r.headings, []) } : r));
}

/** Full-text search over the indexed site (FTS5 query built from plain words). */
export function searchPages(q, { limit = 10 } = {}) {
  const words = String(q || '').toLowerCase().match(/[a-z0-9]{2,}/g) || [];
  if (!words.length) return [];
  const match = words.slice(0, 8).map((w) => `"${w}"`).join(' OR ');
  return db().prepare(`SELECT url, title, snippet(profile_pages_fts, 3, '[', ']', ' ... ', 16) AS snippet, bm25(profile_pages_fts) AS rank
    FROM profile_pages_fts WHERE profile_pages_fts MATCH ? ORDER BY rank LIMIT ?`).all(match, Math.min(Number(limit) || 10, 50));
}

/* ----------------------------------------------------------------- deriving -- */

const siteText = (pages) => pages.map((p) => [p.title, p.description, ...(p.headings || []), p.text].join('\n')).join('\n\n');

/** Niches from the library whose keywords the site uses, strongest first. */
export function libraryNiches(pages) {
  const text = siteText(pages);
  const head = pages.map((p) => [p.title, p.description, ...(p.headings || [])].join('\n')).join('\n');
  const out = [];
  for (const n of NICHE_LIBRARY) {
    let hits = 0;
    const used = [];
    for (const k of n.keywords) {
      const r = new RegExp(`(?<![\\w-])${k}(?![\\w-])`, 'gi');
      const c = (text.match(r) || []).length + 2 * (head.match(r) || []).length;
      if (c) { hits += c; used.push(k); }
    }
    if (hits >= 3) out.push({ ...n, hits, evidence: `site uses: ${used.slice(0, 6).join(', ')}` });
  }
  return out.sort((a, b) => b.hits - a.hits).map(({ hits, ...n }) => ({ ...n, enabled: true }));
}

const squash = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * A library niche with the same name as a model niche ("Cybersecurity" and
 * "Cyber security") is folded into it, keywords added. Every other library
 * niche the site supports is kept under its own name, so a well-known niche
 * ("Software consulting", "Agentic engineering") is never renamed after a
 * model's wording; two niches covering the same bid only add a second label.
 */
export function mergeLibrary(modelNiches, lib) {
  const out = modelNiches.map((n) => ({ ...n, keywords: [...n.keywords] }));
  for (const l of lib) {
    const twin = out.find((n) => { const a = squash(n.name); const b = squash(l.name); return a === b || (a.length > 6 && b.includes(a)) || (b.length > 6 && a.includes(b)); });
    if (twin) {
      twin.keywords = [...new Set([...twin.keywords, ...l.keywords])];
      twin.libName = l.name;
    } else out.push(l);
  }
  return out;
}

export const DerivedSchema = z.object({
  company: z.string(),
  summary: z.string(),
  niches: z.array(z.object({
    name: z.string(),
    keywords: z.array(z.string()).default([]),
    evidence: z.string().default(''),
  })).default([]),
  capabilities: z.array(z.string()).default([]),
  naics: z.array(z.string()).default([]),
  not_a_fit: z.array(z.string()).default([]),
});

const SYSTEM = `You read a company's own website and write its government-contracting niche profile.
Name 3 to 8 niches the company clearly sells (for example "Software consulting", "Agentic engineering", "Cybersecurity"), each with 4 to 12 short keywords or phrases a government solicitation TITLE would use for that work (lowercase, 1 to 4 words; "case management system", "penetration testing", "ai agents").
Only niches the pages actually support; quote the evidence briefly. List capabilities as short sentences, the 6-digit NAICS codes that fit (541511, 541512, 541519, 518210 and the like), and what the company should never bid on.
Answer with JSON only.`;

const clip = (s, n) => (s && s.length > n ? `${s.slice(0, n)}\n[...]` : s || '');

export function derivePrompt(domain, pages) {
  const ranked = [...pages].sort((a, b) => (/(service|about|solution|capabilit|consult|agentic|\bai\b)/i.test(b.url) ? 1 : 0) - (/(service|about|solution|capabilit|consult|agentic|\bai\b)/i.test(a.url) ? 1 : 0));
  let budget = 9000;
  const parts = [];
  for (const p of ranked) {
    const block = `--- ${p.url}\n${p.title}\n${p.description || ''}\n${(p.headings || []).join(' | ')}\n${clip(p.text, 900)}`;
    if (block.length > budget) break;
    budget -= block.length;
    parts.push(block);
  }
  return `Website: ${domain}\nPages read: ${pages.length}\n\n${parts.join('\n\n')}`;
}

/**
 * Pages -> profile. A model answer is checked against the site text: a niche
 * whose keywords never appear on the site is dropped. Library niches the site
 * uses heavily are added when the model missed them.
 */
export async function deriveProfile(domain, pages, { ai = makeAi() } = {}) {
  const host = hostOf(domain);
  const lib = libraryNiches(pages);
  const text = siteText(pages).toLowerCase();
  let derived = null;
  let method = 'library';
  let provider = null;
  let aiError = null;
  if (ai && pages.length) {
    try {
      const r = await ai.generateObject({
        system: SYSTEM, user: derivePrompt(host, pages), schema: DerivedSchema, jsonSchema: z.toJSONSchema(DerivedSchema),
        name: 'profile', feature: 'gov-contracts:profile', maxTokens: 2000, temperature: 0.2,
      });
      derived = r.object;
      method = 'ai';
      provider = r.provider;
    } catch (e) {
      aiError = String(e?.message || e).slice(0, 300);
    }
  }
  let niches = lib;
  if (derived) {
    const grounded = derived.niches
      .map((n) => {
        const kws = [...new Set(n.keywords.map((k) => String(k).toLowerCase().trim()).filter((k) => k.length >= 2 && k.length <= 60))];
        const onSite = kws.filter((k) => new RegExp(`(?<![\\w-])${keywordFragment(k)}(?![\\w-])`, 'i').test(text));
        const libTwin = NICHE_LIBRARY.find((l) => l.name.toLowerCase() === n.name.toLowerCase());
        return { name: n.name, keywords: [...new Set([...kws, ...(libTwin?.keywords || [])])], evidence: n.evidence, enabled: true, grounded: onSite.length };
      })
      .filter((n) => n.grounded > 0 && n.keywords.length)
      .map(({ grounded, ...n }) => n);
    niches = mergeLibrary(grounded, lib);
  }
  const libNaics = niches.flatMap((n) => NICHE_LIBRARY.find((l) => l.name === n.libName || l.name === n.name)?.naics || []);
  const naics = [...new Set([...(derived?.naics || []).map((c) => String(c).replace(/\D/g, '')).filter((c) => /^\d{6}$/.test(c)), ...libNaics])];
  return normalizeProfile({
    company: derived?.company || pages.find((p) => p.title)?.title?.split(/[|\-:]/)[0]?.trim() || host,
    domain: host,
    summary: derived?.summary || pages.find((p) => p.description)?.description || `Read from ${host}.`,
    capabilities: derived?.capabilities?.length ? derived.capabilities : niches.map((n) => n.name),
    niches: niches.length ? niches : DEFAULT_PROFILE.niches,
    negative_keywords: BASE_NEGATIVE,
    naics: naics.length ? naics : DEFAULT_PROFILE.naics,
    not_a_fit: derived?.not_a_fit?.length ? derived.not_a_fit : DEFAULT_PROFILE.not_a_fit,
    source: `site:${host}`,
    method: method === 'ai' ? `ai${provider ? `:${provider}` : ''}` : 'library',
    crawled_at: now(),
    pages: pages.length,
    ...(aiError ? { ai_error: aiError } : {}),
  });
}

/* --------------------------------------------------------------- re-screen -- */

/**
 * Score every open solicitation against the active profile. Bids that left
 * the niche stop at 'skipped' (if not read yet) and their open bid/no-bid
 * card is hidden by the niche filter; bids that entered it go back to 'new'
 * so they are read and scored. Scored, drafted and resolved work is kept.
 */
export function rescreen() {
  const d = openDb();
  const rows = d.prepare("SELECT id, title, description, naics, status FROM solicitations WHERE due_at IS NULL OR due_at >= ?").all(now().slice(0, 10));
  const upd = d.prepare('UPDATE solicitations SET prefilter = ?, niche_score = ?, niches = ?, org_id = ?, status = ? WHERE id = ?');
  const counts = { checked: rows.length, in_niche: 0, entered: 0, left: 0 };
  d.exec('BEGIN');
  try {
    for (const r of rows) {
      const m = matchBest(r);
      let status = r.status;
      if (m.score > 0 && r.status === 'skipped') { status = 'new'; counts.entered++; }
      else if (m.score === 0 && (r.status === 'new' || r.status === 'read')) { status = 'skipped'; counts.left++; }
      if (m.score > 0) counts.in_niche++;
      upd.run(m.score, m.score, JSON.stringify(m.niches), m.org_id, status, r.id);
    }
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
  logRun('rescreen', true, counts);
  return counts;
}

/* ----------------------------------------------------------------- the job -- */

let running = null;
export const crawlRunning = () => running;

/** Crawl a domain, index it, derive the profile, make it active, re-screen. One at a time. */
export async function buildProfile(domain, { maxPages, fetchPage, fetchSitemap, ai, orgId } = {}) {
  if (running) return { status: 'already running', domain: running };
  const org = getOrg(orgId) || defaultOrg();
  const host = hostOf(domain || org.domain || org.profile.domain || DEFAULT_PROFILE.domain);
  running = host;
  try {
    const crawl = await crawlSite(host, { maxPages, ...(fetchPage ? { fetchPage } : {}), ...(fetchSitemap ? { fetchSitemap } : {}) });
    if (!crawl.pages.length) throw new Error(`no readable pages on ${host}: ${crawl.errors.map((e) => e.error).slice(0, 3).join('; ') || 'nothing fetched'}`);
    return await applyPages(host, crawl.pages, { ai, crawl, orgId: org.id });
  } catch (e) {
    logRun('profile', false, String(e?.message || e).slice(0, 300));
    throw e;
  } finally {
    running = null;
  }
}

/** Pages read elsewhere (the CLI's local c0mpute spider) -> index, derive, activate, re-screen. */
export async function applyPages(domain, pages, { ai = makeAi(), crawl = null, orgId } = {}) {
  const host = hostOf(domain);
  indexPages(host, pages);
  const org = getOrg(orgId) || defaultOrg();
  const prev = org.profile;
  const derived = await deriveProfile(host, pages, { ai });
  // A second org keeps the name it was given; only the niches come from the site.
  if (!org.isDefault || org.saved_company?.legal_name) derived.company = org.saved_company?.legal_name || org.name;
  // Operator edits survive a re-crawl: niches they switched off stay off.
  const off = new Set(prev.niches.filter((n) => n.enabled === false).map((n) => n.name.toLowerCase()));
  derived.niches = derived.niches.map((n) => (off.has(n.name.toLowerCase()) ? { ...n, enabled: false } : n));
  const profile = saveProfile(derived, org.id);
  const screened = rescreen();
  const via = crawl?.via || pages.reduce((a, p) => ({ ...a, [p.via || 'pushed']: (a[p.via || 'pushed'] || 0) + 1 }), {});
  const result = { org: org.id, domain: host, pages: pages.length, via, method: profile.method, niches: profile.niches.map((n) => n.name), screened, notes: crawl?.notes || [] };
  logRun('profile', true, result);
  return result;
}
