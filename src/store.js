/**
 * State: one SQLite file (node:sqlite). Solicitations, the documents read for
 * them, fit scores, proposal drafts, the human intervention queue, CoinPay
 * accounts and sessions. On c0mpute Apps it lives in /data, which is
 * snapshotted and restored on redeploy or failover.
 */
import { DatabaseSync } from 'node:sqlite';
import { EventEmitter } from 'node:events';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { matchBest } from './niche.js';

let db;

export function openDb(path = process.env.DB_PATH || './data/gov-contracts.db') {
  if (db) return db;
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(`
CREATE TABLE IF NOT EXISTS solicitations (
  id TEXT PRIMARY KEY,               -- <source>:<external id>
  source TEXT NOT NULL,
  ext_id TEXT NOT NULL,
  number TEXT,
  title TEXT NOT NULL,
  agency TEXT,
  level TEXT,                        -- federal | state | county | city
  region TEXT,
  url TEXT,
  notice_type TEXT,
  posted_at TEXT,
  due_at TEXT,                       -- ISO date or datetime
  naics TEXT,
  set_aside TEXT,
  description TEXT,
  contacts TEXT,                     -- JSON array
  prefilter INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'new', -- new | read | scored | drafted | skipped | closed | error
  fit_score INTEGER,
  fit TEXT,                          -- JSON from the fit step
  error TEXT,
  first_seen TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sol_status ON solicitations(status);
CREATE INDEX IF NOT EXISTS sol_due ON solicitations(due_at);
CREATE INDEX IF NOT EXISTS sol_fit ON solicitations(fit_score);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  solicitation_id TEXT NOT NULL REFERENCES solicitations(id) ON DELETE CASCADE,
  name TEXT,
  url TEXT,
  kind TEXT,                         -- notice | file | link
  bytes INTEGER,
  text TEXT,
  error TEXT,
  fetched_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS doc_sol ON documents(solicitation_id);

CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY,
  solicitation_id TEXT NOT NULL REFERENCES solicitations(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  body TEXT NOT NULL,                -- JSON: cover_letter, technical_approach, pricing, forms, compliance, questions
  markdown TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (solicitation_id, version)
);

CREATE TABLE IF NOT EXISTS interventions (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,          -- dedupe: kind + subject
  kind TEXT NOT NULL,                -- submit_proposal | register_vendor | sign_or_certify | set_price | decide_bid | configure_source
  solicitation_id TEXT REFERENCES solicitations(id) ON DELETE CASCADE,
  proposal_id TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,                -- markdown: why + numbered steps
  open_url TEXT,
  copy_text TEXT,
  priority INTEGER NOT NULL DEFAULT 50,
  due_at TEXT,
  status TEXT NOT NULL DEFAULT 'open', -- open | done | dismissed
  note TEXT,
  resolved_by TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS iv_status ON interventions(status, priority);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  coinpay_sub TEXT NOT NULL UNIQUE,
  name TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  solicitation_id TEXT NOT NULL REFERENCES solicitations(id) ON DELETE CASCADE,
  proposal_id TEXT,
  status TEXT NOT NULL,              -- queued | drafting | pricing | browser | registering | submitting | waiting_human | submitted | failed | cancelled
  authorized_by TEXT NOT NULL,       -- the operator whose click authorized it (CoinPay sub or 'api-key')
  authorized_at TEXT NOT NULL,
  price TEXT,                        -- JSON: total, lines, basis, set_by
  rental_id TEXT,
  watch_url TEXT,                    -- c0mpute.com/browse watch-only link
  takeover_url TEXT,                 -- c0mpute.com/browse control link (operators only)
  human_reason TEXT,                 -- what a person must do while waiting_human
  human_reply TEXT,
  confirmation TEXT,
  error TEXT,
  log TEXT NOT NULL DEFAULT '[]',    -- JSON steps
  final_markdown TEXT,
  shot TEXT,                         -- last screenshot (base64 jpeg)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sub_sol ON submissions(solicitation_id, created_at);
CREATE TABLE IF NOT EXISTS registrations (
  portal TEXT PRIMARY KEY,           -- vendorPortals() key: sam.gov, lacounty, caleprocure, buyer:<name>
  status TEXT NOT NULL,              -- registered | pending
  vendor_id TEXT,                    -- UEI, vendor number, supplier ID
  note TEXT,
  submission_id TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job TEXT NOT NULL,
  ok INTEGER NOT NULL,
  detail TEXT,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,              -- e.g. 'autopilot'
  value TEXT NOT NULL,              -- JSON
  updated_at TEXT NOT NULL
);
`);
  // 0.2.0: niche match per solicitation (niche.js), refreshed when the profile changes.
  const cols = new Set(db.prepare('PRAGMA table_info(solicitations)').all().map((c) => c.name));
  if (!cols.has('niche_score')) db.exec('ALTER TABLE solicitations ADD COLUMN niche_score INTEGER');
  if (!cols.has('niches')) db.exec("ALTER TABLE solicitations ADD COLUMN niches TEXT");
  // 0.4.0: which organization a bid belongs to (the best niche match; orgs.js).
  if (!cols.has('org_id')) db.exec('ALTER TABLE solicitations ADD COLUMN org_id TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS sol_niche ON solicitations(niche_score)');
  return db;
}

export const now = () => new Date().toISOString();
const j = (v) => (v == null ? null : JSON.stringify(v));
const pj = (v, d = null) => {
  if (v == null) return d;
  try { return JSON.parse(v); } catch { return d; }
};
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');

/* ------------------------------------------------------------ solicitations -- */

function solRow(r) {
  if (!r) return null;
  return { ...r, contacts: pj(r.contacts, []), fit: pj(r.fit), ...(r.niches !== undefined ? { niches: pj(r.niches, []) } : {}) };
}

/**
 * Insert or refresh a solicitation. Returns 'new', 'updated' or 'same'.
 * A refresh keeps the pipeline state (status, fit) unless the notice changed
 * its due date or description, which sends it back to be read again.
 */
export function upsertSolicitation(s) {
  const d = openDb();
  const id = `${s.source}:${s.ext_id}`;
  const prev = d.prepare('SELECT * FROM solicitations WHERE id = ?').get(id);
  const t = now();
  const m = matchBest({ title: s.title, description: s.description ?? prev?.description, naics: s.naics ?? prev?.naics });
  if (!prev) {
    d.prepare(`INSERT INTO solicitations (id, source, ext_id, number, title, agency, level, region, url, notice_type, posted_at, due_at, naics, set_aside, description, contacts, prefilter, niche_score, niches, org_id, status, first_seen, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, s.source, String(s.ext_id), s.number ?? null, s.title, s.agency ?? null, s.level ?? null, s.region ?? null, s.url ?? null,
      s.notice_type ?? null, s.posted_at ?? null, s.due_at ?? null, s.naics ?? null, s.set_aside ?? null, s.description ?? null,
      j(s.contacts || []), s.prefilter ?? m.score, m.score, j(m.niches), m.org_id, (s.prefilter ?? m.score) > 0 ? 'new' : 'skipped', t, t,
    );
    return 'new';
  }
  const changed = (s.due_at ?? null) !== prev.due_at || ((s.description ?? null) !== null && s.description !== prev.description);
  if (!changed && prev.title === s.title) {
    if (prev.niche_score == null) d.prepare('UPDATE solicitations SET niche_score = ?, niches = ?, org_id = ? WHERE id = ?').run(m.score, j(m.niches), m.org_id, id);
    return 'same';
  }
  d.prepare(`UPDATE solicitations SET number = ?, title = ?, agency = ?, url = ?, notice_type = ?, due_at = ?, naics = COALESCE(?, naics), set_aside = COALESCE(?, set_aside),
      description = COALESCE(?, description), contacts = ?, prefilter = ?, niche_score = ?, niches = ?, org_id = ?, updated_at = ? WHERE id = ?`).run(
    s.number ?? prev.number, s.title, s.agency ?? prev.agency, s.url ?? prev.url, s.notice_type ?? prev.notice_type, s.due_at ?? prev.due_at,
    s.naics ?? null, s.set_aside ?? null, s.description ?? null, j(s.contacts || pj(prev.contacts, [])), s.prefilter ?? prev.prefilter, m.score, j(m.niches), m.org_id, t, id,
  );
  return 'updated';
}

/** Normalized title, for matching the same bid seen in two sources. */
export const titleKey = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** An open solicitation from a feed (not a digest) with the same title, if any. */
export function findFeedTwin(title) {
  const k = titleKey(title);
  if (!k) return null;
  const rows = openDb().prepare("SELECT id, title FROM solicitations WHERE source != 'digest' AND (due_at IS NULL OR due_at >= ?)").all(now().slice(0, 10));
  return rows.find((r) => titleKey(r.title) === k) || null;
}

export function getSolicitation(id) {
  return solRow(openDb().prepare('SELECT * FROM solicitations WHERE id = ?').get(id));
}

export function setSolicitation(id, fields) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  const vals = keys.map((k) => (k === 'fit' || k === 'contacts' ? j(fields[k]) : fields[k]));
  openDb().prepare(`UPDATE solicitations SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...vals, now(), id);
}

/** Open = not past due (or no due date). `q` matches title, agency, number and description. */
/**
 * `niche`: 'in' = any of our niches, 'out' = none, or a niche name; anything
 * else (or 'all') = no niche filter.
 */
function nicheWhere(niche, where, args, col = '') {
  if (!niche || niche === 'all') return;
  if (niche === 'in') where.push(`${col}niche_score > 0`);
  else if (niche === 'out') where.push(`COALESCE(${col}niche_score, 0) = 0`);
  else { where.push(`EXISTS (SELECT 1 FROM json_each(${col}niches) WHERE value = ?)`); args.push(String(niche).slice(0, 80)); }
}

export function searchSolicitations({ q, status, level, source, minFit, niche, org, open = true, limit = 50, offset = 0, order = 'fit' } = {}) {
  const where = [];
  const args = [];
  if (q) {
    where.push('(title LIKE ? OR agency LIKE ? OR number LIKE ? OR description LIKE ?)');
    const like = `%${String(q).slice(0, 100)}%`;
    args.push(like, like, like, like);
  }
  if (status) { where.push('status = ?'); args.push(status); }
  if (level) { where.push('level = ?'); args.push(level); }
  if (source) { where.push('source = ?'); args.push(source); }
  if (minFit != null) { where.push('fit_score >= ?'); args.push(Number(minFit)); }
  nicheWhere(niche, where, args);
  if (org) { where.push('org_id = ?'); args.push(String(org)); }
  if (open) { where.push("(due_at IS NULL OR due_at >= ?)"); args.push(now().slice(0, 10)); }
  const ord = order === 'due' ? 'due_at IS NULL, due_at ASC' : order === 'new' ? 'first_seen DESC' : order === 'niche' ? 'niche_score DESC, due_at IS NULL, due_at ASC' : 'fit_score IS NULL, fit_score DESC, niche_score DESC, prefilter DESC, due_at ASC';
  const sql = `SELECT id, source, number, title, agency, level, region, url, notice_type, due_at, naics, set_aside, prefilter, niche_score, niches, org_id, status, fit_score, fit, first_seen
    FROM solicitations ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${ord} LIMIT ? OFFSET ?`;
  const rows = openDb().prepare(sql).all(...args, Math.min(Number(limit) || 50, 200), Math.max(0, Number(offset) || 0));
  return rows.map(solRow);
}

/** Next items for a pipeline step, soonest due first. */
export function dueFor(status, limit = 5) {
  return openDb().prepare(`SELECT * FROM solicitations WHERE status = ? AND (due_at IS NULL OR due_at >= ?)
    ORDER BY prefilter DESC, due_at IS NULL, due_at ASC LIMIT ?`).all(status, now().slice(0, 10), limit).map(solRow);
}

/** Open solicitations per niche name, most first. */
export function nicheCounts(org) {
  return openDb().prepare(`SELECT value AS niche, COUNT(*) AS n FROM solicitations, json_each(solicitations.niches)
    WHERE (due_at IS NULL OR due_at >= ?) ${org ? 'AND org_id = ?' : ''} GROUP BY value ORDER BY n DESC`).all(...(org ? [now().slice(0, 10), String(org)] : [now().slice(0, 10)]));
}

/** Open in-niche solicitations per organization id. */
export function orgCounts() {
  return Object.fromEntries(openDb().prepare('SELECT org_id AS k, COUNT(*) AS n FROM solicitations WHERE niche_score > 0 AND org_id IS NOT NULL AND (due_at IS NULL OR due_at >= ?) GROUP BY org_id').all(now().slice(0, 10)).map((r) => [r.k, r.n]));
}

export function stats() {
  const d = openDb();
  const today = now().slice(0, 10);
  const by = (col) => Object.fromEntries(d.prepare(`SELECT ${col} AS k, COUNT(*) AS n FROM solicitations WHERE due_at IS NULL OR due_at >= ? GROUP BY ${col}`).all(today).map((r) => [r.k ?? 'unknown', r.n]));
  return {
    open_solicitations: d.prepare('SELECT COUNT(*) AS n FROM solicitations WHERE due_at IS NULL OR due_at >= ?').get(today).n,
    total_seen: d.prepare('SELECT COUNT(*) AS n FROM solicitations').get().n,
    by_status: by('status'),
    by_source: by('source'),
    by_level: by('level'),
    in_niche: d.prepare('SELECT COUNT(*) AS n FROM solicitations WHERE niche_score > 0 AND (due_at IS NULL OR due_at >= ?)').get(today).n,
    by_niche: Object.fromEntries(nicheCounts().map((r) => [r.niche, r.n])),
    by_org: orgCounts(),
    drafts: d.prepare('SELECT COUNT(*) AS n FROM proposals').get().n,
    interventions_open: d.prepare("SELECT COUNT(*) AS n FROM interventions WHERE status = 'open'").get().n,
    last_runs: d.prepare('SELECT job, ok, detail, at FROM runs WHERE id IN (SELECT MAX(id) FROM runs GROUP BY job) ORDER BY job').all().map((r) => ({ ...r, ok: !!r.ok, detail: pj(r.detail, r.detail) })),
  };
}

export function logRun(job, ok, detail) {
  const d = openDb();
  d.prepare('INSERT INTO runs (job, ok, detail, at) VALUES (?,?,?,?)').run(job, ok ? 1 : 0, j(detail), now());
  d.prepare('DELETE FROM runs WHERE id NOT IN (SELECT id FROM runs ORDER BY id DESC LIMIT 2000)').run();
}

/* ---------------------------------------------------------------- documents -- */

export function saveDocument(solicitationId, doc) {
  const id = sha(`${solicitationId}|${doc.kind || 'file'}|${doc.name || ''}|${doc.url || ''}`).slice(0, 24);
  openDb().prepare(`INSERT INTO documents (id, solicitation_id, name, url, kind, bytes, text, error, fetched_at) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind, bytes = excluded.bytes, text = excluded.text, error = excluded.error, fetched_at = excluded.fetched_at`).run(
    id, solicitationId, doc.name ?? null, doc.url ?? null, doc.kind ?? 'file', doc.bytes ?? null, doc.text ?? null, doc.error ?? null, now(),
  );
  return id;
}

export function documentsFor(solicitationId, { withText = true } = {}) {
  const cols = withText ? '*' : 'id, solicitation_id, name, url, kind, bytes, error, fetched_at, length(text) AS text_chars';
  return openDb().prepare(`SELECT ${cols} FROM documents WHERE solicitation_id = ? ORDER BY kind = 'notice' DESC, fetched_at`).all(solicitationId);
}

/* ---------------------------------------------------------------- proposals -- */

export function saveProposal(solicitationId, { body, markdown, provider, model }) {
  const d = openDb();
  const version = (d.prepare('SELECT MAX(version) AS v FROM proposals WHERE solicitation_id = ?').get(solicitationId).v || 0) + 1;
  const id = randomUUID();
  d.prepare('INSERT INTO proposals (id, solicitation_id, version, status, body, markdown, provider, model, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, solicitationId, version, 'draft', j(body), markdown, provider ?? null, model ?? null, now());
  return { id, version };
}

const propRow = (r) => (r ? { ...r, body: pj(r.body, {}) } : null);
export function getProposal(id) {
  return propRow(openDb().prepare('SELECT * FROM proposals WHERE id = ?').get(id));
}
export function latestProposal(solicitationId) {
  return propRow(openDb().prepare('SELECT * FROM proposals WHERE solicitation_id = ? ORDER BY version DESC LIMIT 1').get(solicitationId));
}
export function setProposalStatus(id, status) {
  openDb().prepare('UPDATE proposals SET status = ? WHERE id = ?').run(status, id);
}

/* ------------------------------------------------------------ interventions -- */

/** Queue a card once per key. A card that was dismissed stays dismissed. */
export function queueIntervention(iv) {
  const d = openDb();
  const existing = d.prepare('SELECT id, status FROM interventions WHERE key = ?').get(iv.key);
  if (existing) {
    if (existing.status === 'open') {
      d.prepare('UPDATE interventions SET title = ?, body = ?, open_url = ?, copy_text = ?, proposal_id = COALESCE(?, proposal_id), priority = ?, due_at = ? WHERE id = ?')
        .run(iv.title, iv.body, iv.open_url ?? null, iv.copy_text ?? null, iv.proposal_id ?? null, iv.priority ?? 50, iv.due_at ?? null, existing.id);
    }
    return { id: existing.id, created: false };
  }
  const id = randomUUID();
  d.prepare(`INSERT INTO interventions (id, key, kind, solicitation_id, proposal_id, title, body, open_url, copy_text, priority, due_at, status, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,'open',?)`).run(
    id, iv.key, iv.kind, iv.solicitation_id ?? null, iv.proposal_id ?? null, iv.title, iv.body, iv.open_url ?? null, iv.copy_text ?? null,
    iv.priority ?? 50, iv.due_at ?? null, now(),
  );
  return { id, created: true };
}

export function listInterventions({ status = 'open', kind, niche, org, limit = 100 } = {}) {
  const where = [];
  const args = [];
  if (status && status !== 'all') { where.push('i.status = ?'); args.push(status); }
  if (kind) { where.push('i.kind = ?'); args.push(kind); }
  // Cards with no solicitation (source setup) are always in.
  if (niche && niche !== 'all') {
    const w = [];
    nicheWhere(niche, w, args, 's.');
    where.push(`(i.solicitation_id IS NULL OR ${w[0]})`);
  }
  if (org) { where.push('(i.solicitation_id IS NULL OR s.org_id = ?)'); args.push(String(org)); }
  return openDb().prepare(`SELECT i.*, s.title AS solicitation_title, s.agency, s.number, s.fit_score, s.niche_score, s.niches, s.org_id
    FROM interventions i LEFT JOIN solicitations s ON s.id = i.solicitation_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY i.status = 'open' DESC, i.priority DESC, i.due_at IS NULL, i.due_at ASC, i.created_at ASC LIMIT ?`).all(...args, Math.min(Number(limit) || 100, 500))
    .map((r) => ({ ...r, niches: pj(r.niches, []) }));
}

export function getIntervention(id) {
  return openDb().prepare(`SELECT i.*, s.title AS solicitation_title, s.agency, s.number, s.fit_score, s.url AS solicitation_url
    FROM interventions i LEFT JOIN solicitations s ON s.id = i.solicitation_id WHERE i.id = ?`).get(id) || null;
}

/**
 * A person resolves a card. Marking a submit card done records that THEY
 * submitted it by hand (submitted_by_human); agent submissions set `submitted`.
 */
export function resolveIntervention(id, { status, note, by }) {
  if (!['done', 'dismissed', 'open'].includes(status)) throw new Error('status must be done, dismissed or open');
  const d = openDb();
  const iv = d.prepare('SELECT * FROM interventions WHERE id = ?').get(id);
  if (!iv) return null;
  d.prepare('UPDATE interventions SET status = ?, note = ?, resolved_by = ?, resolved_at = ? WHERE id = ?')
    .run(status, note ? String(note).slice(0, 2000) : null, status === 'open' ? null : by ?? null, status === 'open' ? null : now(), id);
  if (iv.proposal_id && iv.kind === 'submit_proposal') {
    // An agent submission already set 'submitted'; a person marking the card done by hand records 'submitted_by_human'.
    const cur = d.prepare('SELECT status FROM proposals WHERE id = ?').get(iv.proposal_id)?.status;
    if (!(status === 'done' && cur === 'submitted')) setProposalStatus(iv.proposal_id, status === 'done' ? 'submitted_by_human' : status === 'dismissed' ? 'declined' : 'draft');
  }
  return getIntervention(id);
}

/* ---------------------------------------------- submissions (agent runs) -- */

const subRow = (r) => (r ? { ...r, price: pj(r.price), log: pj(r.log, []) } : null);
const SUB_FIELDS = ['proposal_id', 'status', 'price', 'rental_id', 'watch_url', 'takeover_url', 'human_reason', 'human_reply', 'confirmation', 'error', 'final_markdown', 'shot'];

export function createSubmission({ solicitation_id, authorized_by, price = null }) {
  const id = randomUUID();
  const t = now();
  openDb().prepare(`INSERT INTO submissions (id, solicitation_id, status, authorized_by, authorized_at, price, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(id, solicitation_id, 'queued', String(authorized_by), t, j(price), t, t);
  return getSubmission(id);
}
export function getSubmission(id) {
  return subRow(openDb().prepare('SELECT * FROM submissions WHERE id = ?').get(id));
}
export function latestSubmission(solicitationId) {
  return subRow(openDb().prepare('SELECT * FROM submissions WHERE solicitation_id = ? ORDER BY created_at DESC LIMIT 1').get(solicitationId));
}
export function listSubmissions({ limit = 50 } = {}) {
  return openDb().prepare(`SELECT b.id, b.solicitation_id, b.status, b.confirmation, b.error, b.human_reason, b.created_at, b.updated_at, s.title, s.agency, s.due_at
    FROM submissions b JOIN solicitations s ON s.id = b.solicitation_id ORDER BY b.updated_at DESC LIMIT ?`).all(Math.min(Number(limit) || 50, 200));
}
/** Latest submission per solicitation id, for list pages. */
export function latestSubmissionsFor(ids) {
  if (!ids.length) return {};
  const rows = openDb().prepare(`SELECT id, solicitation_id, status, confirmation, created_at FROM submissions WHERE solicitation_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at`).all(...ids);
  return Object.fromEntries(rows.map((r) => [r.solicitation_id, r]));
}
/** Live updates for /submissions/:id/events: 'change' (fields) and 'step' (one log entry), per submission id. */
export const submissionEvents = new EventEmitter();
submissionEvents.setMaxListeners(200);

export function setSubmission(id, fields) {
  const keys = Object.keys(fields).filter((k) => SUB_FIELDS.includes(k));
  if (!keys.length) return getSubmission(id);
  const vals = keys.map((k) => (k === 'price' ? j(fields[k]) : fields[k] ?? null));
  openDb().prepare(`UPDATE submissions SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...vals, now(), id);
  submissionEvents.emit(id, { type: 'change', fields: Object.fromEntries(keys.map((k) => [k, fields[k] ?? null])) });
  return getSubmission(id);
}
/** Append one agent step (kept to the last 400). */
export function logSubmission(id, entry) {
  const d = openDb();
  const r = d.prepare('SELECT log FROM submissions WHERE id = ?').get(id);
  if (!r) return;
  const log = pj(r.log, []);
  const e = { at: now(), ...entry };
  log.push(e);
  d.prepare('UPDATE submissions SET log = ?, updated_at = ? WHERE id = ?').run(j(log.slice(-400)), now(), id);
  submissionEvents.emit(id, { type: 'step', step: e });
}
/** On boot: a run the process was in the middle of cannot continue. */
export function failInterruptedSubmissions() {
  return openDb().prepare(`UPDATE submissions SET status = 'failed', error = 'the app restarted during the run; click Submit again', updated_at = ?
    WHERE status NOT IN ('submitted', 'failed', 'cancelled')`).run(now()).changes;
}

export function getRegistration(portal) {
  return openDb().prepare('SELECT * FROM registrations WHERE portal = ?').get(portal) || null;
}
export function listRegistrations() {
  return openDb().prepare('SELECT * FROM registrations ORDER BY updated_at DESC').all();
}
export function setRegistration(portal, { status, vendor_id, note, submission_id }) {
  openDb().prepare(`INSERT INTO registrations (portal, status, vendor_id, note, submission_id, updated_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(portal) DO UPDATE SET status = excluded.status, vendor_id = COALESCE(excluded.vendor_id, registrations.vendor_id),
    note = excluded.note, submission_id = excluded.submission_id, updated_at = excluded.updated_at`)
    .run(portal, status, vendor_id ?? null, note ?? null, submission_id ?? null, now());
  return getRegistration(portal);
}

/* ---------------------------------------------------- accounts and sessions -- */

export function accountBySub(sub) {
  return openDb().prepare('SELECT * FROM accounts WHERE coinpay_sub = ?').get(String(sub)) || null;
}
export function createAccount(sub, name) {
  const id = randomUUID();
  openDb().prepare('INSERT INTO accounts (id, coinpay_sub, name, created_at) VALUES (?,?,?,?)').run(id, String(sub), name ?? null, now());
  return accountBySub(sub);
}
export function createSession(accountId) {
  const token = randomBytes(32).toString('base64url');
  openDb().prepare('INSERT INTO sessions (hash, account_id, created_at) VALUES (?,?,?)').run(sha(token), accountId, now());
  return token;
}
export function accountBySession(token) {
  if (!token) return null;
  return openDb().prepare('SELECT a.* FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.hash = ?').get(sha(token)) || null;
}
export function deleteSession(token) {
  if (token) openDb().prepare('DELETE FROM sessions WHERE hash = ?').run(sha(token));
}

/* --------------------------------------------------------------- settings -- */

/** A JSON setting by key, or `fallback` when unset. */
export function getSetting(key, fallback = null) {
  const r = openDb().prepare('SELECT value FROM settings WHERE key = ?').get(String(key));
  return r ? pj(r.value, fallback) : fallback;
}
/** Store a JSON setting. Returns the value. */
export function setSetting(key, value) {
  openDb().prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?,?,?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(String(key), j(value), now());
  return value;
}

/** How many submissions are mid-flight (not yet finished). Caps autopilot concurrency. */
export function activeSubmissionCount() {
  return openDb().prepare(`SELECT COUNT(*) AS n FROM submissions WHERE status NOT IN ('submitted', 'submitted_by_human', 'failed', 'cancelled', 'declined')`).get().n;
}
/** How many submissions were created on or after an ISO time (for a per-day cap). */
export function submissionsSince(iso) {
  return openDb().prepare('SELECT COUNT(*) AS n FROM submissions WHERE created_at >= ?').get(String(iso)).n;
}
/** Solicitation ids with a submission that is active or already won (never auto-submit twice). */
export function solicitationsWithSubmission() {
  return new Set(openDb().prepare(`SELECT DISTINCT solicitation_id FROM submissions
    WHERE status NOT IN ('failed', 'cancelled', 'declined')`).all().map((r) => r.solicitation_id));
}

/** For tests. */
export function _reset() {
  const d = openDb();
  for (const t of ['submissions', 'registrations', 'interventions', 'proposals', 'documents', 'solicitations', 'sessions', 'accounts', 'runs', 'settings']) d.exec(`DELETE FROM ${t}`);
  for (const t of ['profile', 'orgs', 'profile_pages', 'profile_pages_fts']) { try { d.exec(`DELETE FROM ${t}`); } catch { /* not created yet */ } }
}
