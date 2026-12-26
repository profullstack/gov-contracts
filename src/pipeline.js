/**
 * The pipeline: ingest -> read the RFP -> score the fit -> draft -> queue.
 * Scheduled by @profullstack/scraper-daemon (local engine, run records in the
 * app's own SQLite: one process, no Redis on c0mpute Apps).
 */
import { createDaemon, sqliteStore } from '@profullstack/scraper-daemon';
import { makeAi } from './ai.js';
import { ADAPTERS, adapterFor } from './sources/index.js';
import { parseDigest } from './sources/digest.js';
import { draftProposal, queueDecision } from './propose.js';
import { scoreFit } from './fit.js';
import { buildProfile, loadProfile, rescreen } from './profile.js';
import { listOrgs } from './orgs.js';
import { withOrg } from './niche.js';
import { autosubmitTick } from './autopilot.js';
import { USER_AGENT } from './http.js';
import {
  documentsFor, dueFor, findFeedTwin, getSolicitation, logRun, openDb, saveDocument, setSolicitation, upsertSolicitation,
} from './store.js';

export const DRAFT_MIN = () => Number(process.env.DRAFT_MIN_FIT || 60);
export const DECIDE_MIN = () => Number(process.env.DECIDE_MIN_FIT || 40);

/** Store a batch of solicitations; counts of new/updated/same. */
export function store(list) {
  const counts = { new: 0, updated: 0, same: 0 };
  for (const s of list) counts[upsertSolicitation(s)]++;
  return counts;
}

export async function ingestSource(name) {
  const a = adapterFor(name);
  if (!a?.ingest) throw new Error(`no scheduled ingest for ${name}`);
  try {
    const list = await a.ingest();
    const counts = store(list);
    logRun(`ingest:${name}`, true, { seen: list.length, ...counts });
    return { source: name, seen: list.length, ...counts };
  } catch (e) {
    logRun(`ingest:${name}`, false, String(e?.message || e).slice(0, 300));
    throw e;
  }
}

/** Forwarded digest text -> solicitations. */
export async function ingestDigest(text, { ai = makeAi() } = {}) {
  const { parser, solicitations } = await parseDigest(text, { ai });
  // A bid we already read from the buyer's own feed is not added twice.
  const twins = solicitations.map((s) => findFeedTwin(s.title)?.id).filter(Boolean);
  const fresh = solicitations.filter((s) => !findFeedTwin(s.title));
  const counts = store(fresh);
  logRun('ingest:digest', true, { parser, seen: solicitations.length, already_in_feeds: twins.length, ...counts });
  return { parser, seen: solicitations.length, already_in_feeds: twins.length, ...counts, ids: [...fresh.map((s) => `${s.source}:${s.ext_id}`), ...twins] };
}

/** Read one solicitation's documents. */
export async function readOne(sol) {
  const a = adapterFor(sol.source);
  const { docs, fields } = await a.readDocs(sol);
  for (const d of docs) saveDocument(sol.id, d);
  setSolicitation(sol.id, { ...fields, status: 'read', error: null });
}

/** Score one solicitation; drafts or asks a person depending on the score. */
export async function scoreOne(sol, { ai = makeAi() } = {}) {
  // Out of our niche (the profile changed since it was read): no model call, no card.
  if (!(sol.niche_score > 0) && sol.niche_score != null) {
    setSolicitation(sol.id, { status: 'skipped' });
    return null;
  }
  const docs = documentsFor(sol.id);
  // Scored as the organization the bid belongs to.
  const fit = await withOrg(sol.org_id, () => scoreFit(sol, docs, { ai }));
  setSolicitation(sol.id, { fit, fit_score: fit.score, status: 'scored' });
  const fresh = getSolicitation(sol.id);
  if (fit.method === 'ai' && fit.score >= DECIDE_MIN() && fit.score < DRAFT_MIN()) queueDecision(fresh);
  if (fit.method !== 'ai' && fit.score >= DECIDE_MIN()) queueDecision(fresh);
  return fit;
}

export async function draftOne(sol, { ai = makeAi() } = {}) {
  return withOrg(sol.org_id, () => draftProposal(sol, documentsFor(sol.id), { ai }));
}

/** Solicitations scored high enough by a model, not drafted yet. */
function readyToDraft(limit) {
  return openDb().prepare(`SELECT id FROM solicitations WHERE status = 'scored' AND fit_score >= ? AND json_extract(fit, '$.method') = 'ai' AND niche_score > 0
    AND (due_at IS NULL OR due_at >= ?) ORDER BY fit_score DESC, due_at ASC LIMIT ?`).all(DRAFT_MIN(), new Date().toISOString().slice(0, 10), limit).map((r) => getSolicitation(r.id));
}

/** One pass of the work loop: read a few, score one, draft one, then let Autopilot submit. */
export async function workTick({ read = 3, score = 1, draft = 1 } = {}) {
  const done = { read: 0, scored: 0, drafted: 0, submitted: 0, errors: 0 };
  for (const s of dueFor('new', read)) {
    try { await readOne(s); done.read++; } catch (e) { done.errors++; setSolicitation(s.id, { status: 'error', error: String(e?.message || e).slice(0, 300) }); }
  }
  const ai = makeAi();
  for (const s of dueFor('read', score)) {
    try { await scoreOne(s, { ai }); done.scored++; } catch (e) { done.errors++; setSolicitation(s.id, { error: String(e?.message || e).slice(0, 300) }); }
  }
  for (const s of readyToDraft(draft)) {
    try { await draftOne(s, { ai }); done.drafted++; } catch (e) { done.errors++; setSolicitation(s.id, { error: String(e?.message || e).slice(0, 300) }); }
  }
  // Standing authorization (off unless an operator turned it on): submit bids that clear every guardrail.
  try { const a = await autosubmitTick(); done.submitted = a.started || 0; } catch (e) { done.errors++; logRun('autopilot', false, String(e?.message || e).slice(0, 200)); }
  if (done.read || done.scored || done.drafted || done.submitted || done.errors) logRun('work', done.errors === 0, done);
  return done;
}

/** Load the saved niche profile; give solicitations saved before 0.2.0 their niche match. */
export function bootProfile() {
  const p = loadProfile();
  const missing = openDb().prepare('SELECT COUNT(*) AS n FROM solicitations WHERE niche_score IS NULL OR (niche_score > 0 AND org_id IS NULL)').get().n;
  if (missing) rescreen();
  return p;
}

/** Re-read the bidder's website when the profile is older than PROFILE_EVERY (or was never read). */
export async function profileTick() {
  const domain = process.env.PROFILE_DOMAIN || 'profullstack.com';
  if (process.env.PROFILE_DISABLED === '1' || !domain) return { skipped: 'disabled' };
  const maxPages = Number(process.env.PROFILE_MAX_PAGES || 40);
  // Every org with a website, the default org first (its domain falls back to PROFILE_DOMAIN).
  const out = [];
  for (const o of listOrgs()) {
    const d = o.domain || (o.isDefault ? domain : null);
    if (!d) continue;
    try { out.push(await buildProfile(d, { maxPages, orgId: o.id })); } catch (e) { out.push({ org: o.id, error: String(e?.message || e).slice(0, 200) }); }
  }
  return out.length === 1 ? out[0] : out;
}

let daemon = null;

/** Start the scheduled updater (ingest every 6 h per source, work loop every minute). */
export function startDaemon() {
  if (daemon || process.env.DAEMON_DISABLED === '1') return daemon;
  bootProfile();
  daemon = createDaemon({
    name: 'gov-contracts',
    store: sqliteStore(openDb(), { prefix: 'daemon' }),
    concurrency: 2,
    fetch: { userAgent: USER_AGENT, delayMs: 2000 },
  });
  for (const [name, a] of Object.entries(ADAPTERS)) {
    if (!a.scheduled) continue;
    daemon.job({ name: `ingest-${name}`, every: a.every, staleAfter: '1d', run: () => ingestSource(name) });
  }
  daemon.job({ name: 'work', every: process.env.WORK_EVERY || '1m', staleAfter: '2h', run: () => workTick() });
  daemon.job({ name: 'profile', every: process.env.PROFILE_EVERY || '7d', staleAfter: '14d', run: () => profileTick() });
  daemon.start();
  return daemon;
}

export const getDaemon = () => daemon;
