/**
 * Organizations: who is bidding. One instance can bid as several (a software
 * firm, a sales lead generation firm, a client's company), each with
 *
 *   - a niche profile (niche.js; read from its website by profile.js), and
 *   - company details: legal name, EIN, UEI, CAGE, address, contact,
 *     certifications. Forms and portals ask for these; the agents type the
 *     sensitive ones as placeholders and a model never sees them (submit.js).
 *
 * There is no OpenOrg spec; the house convention for a business is an
 * OpenProfile.md with `Kind: organization` (logicsrc.com/openprofile), whose
 * identity block keeps keys it does not know. An org here imports from and
 * exports to that file: /orgs/<id>/openprofile.md.
 *
 * The default org also reads GOV_COMPANY (JSON env) underneath what is saved,
 * so details already kept in the vault keep working.
 */
import { identityMap, kindOf, makeOpenProfile, parseOpenProfile, renderOpenProfile } from '@profullstack/openprofile';
import { DEFAULT_ORG_ID, DEFAULT_PROFILE, normalizeProfile, orgById, orgProfiles, setOrgProfiles } from './niche.js';
import { now, openDb } from './store.js';

/** Company fields, in the order the form shows them. `sensitive` ones are never shown to a model or to the public. */
export const COMPANY_FIELDS = [
  { key: 'legal_name', label: 'Legal name', group: 'Identity', placeholder: 'Profullstack, Inc.' },
  { key: 'dba', label: 'DBA / trade name', group: 'Identity' },
  { key: 'entity_type', label: 'Entity type', group: 'Identity', placeholder: 'C corporation, LLC, sole proprietor' },
  { key: 'state_of_incorporation', label: 'State of incorporation', group: 'Identity', placeholder: 'CA' },
  { key: 'year_founded', label: 'Year founded', group: 'Identity' },
  { key: 'employees', label: 'Employees', group: 'Identity' },
  { key: 'ein', label: 'EIN (federal tax ID)', group: 'Registrations', sensitive: true, placeholder: '12-3456789' },
  { key: 'uei', label: 'SAM.gov UEI', group: 'Registrations', placeholder: '12 characters' },
  { key: 'cage', label: 'CAGE code', group: 'Registrations', placeholder: '5 characters' },
  { key: 'duns', label: 'DUNS (legacy)', group: 'Registrations', sensitive: true },
  { key: 'state_entity_number', label: 'State entity number', group: 'Registrations', placeholder: 'Secretary of State file number' },
  { key: 'state_vendor_ids', label: 'State / local vendor IDs', group: 'Registrations', placeholder: 'Cal eProcure 123456, LA County WebVen 987654' },
  { key: 'certifications', label: 'Certifications', group: 'Registrations', placeholder: 'SB, WOSB, SDVOSB, 8(a), HUBZone, DVBE, MBE' },
  { key: 'small_business', label: 'Small business', group: 'Registrations', type: 'bool' },
  { key: 'gross_revenue', label: 'Annual gross revenue', group: 'Tax and ownership', placeholder: '100,001-500,000 or an amount' },
  { key: 'independently_owned', label: 'Independently owned and operated', group: 'Tax and ownership', placeholder: 'Yes / No' },
  { key: 'requires_1099', label: '1099 required', group: 'Tax and ownership', placeholder: 'Yes / No (corporations: No)' },
  { key: 'sales_tax_permit', label: "State sales tax / seller's permit number", group: 'Tax and ownership', placeholder: 'number, or "none"' },
  { key: 'facts', label: 'Other answers for forms (one per line; answers you give the agents are added here)', group: 'Tax and ownership', type: 'text' },
  { key: 'street', label: 'Street address', group: 'Address', sensitive: true },
  { key: 'city', label: 'City', group: 'Address' },
  { key: 'state', label: 'State', group: 'Address', placeholder: 'CA' },
  { key: 'zip', label: 'ZIP', group: 'Address', sensitive: true },
  { key: 'country', label: 'Country', group: 'Address', placeholder: 'US' },
  { key: 'contact_name', label: 'Contact name', group: 'Contact' },
  { key: 'contact_title', label: 'Contact title', group: 'Contact' },
  { key: 'contact_email', label: 'Contact email', group: 'Contact' },
  { key: 'phone', label: 'Phone', group: 'Contact', sensitive: true },
  { key: 'website', label: 'Website', group: 'Contact' },
  { key: 'tagline', label: 'One-line description (letterhead)', group: 'Letterhead', placeholder: 'Agentic engineering firm' },
  { key: 'boilerplate', label: 'About paragraph (cover letters)', group: 'Letterhead', type: 'text' },
];
const KEYS = new Set(COMPANY_FIELDS.map((f) => f.key));
/** Older GOV_COMPANY key names. */
const ALIASES = { ca_sos_entity_number: 'state_entity_number', sos_entity_number: 'state_entity_number', tin: 'ein', email: 'contact_email', address: 'street', name: 'legal_name' };
/** What anyone may read about an org. */
export const PUBLIC_COMPANY = ['legal_name', 'dba', 'entity_type', 'city', 'state', 'country', 'website', 'uei', 'cage', 'certifications', 'small_business', 'tagline'];

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

/**
 * Clean company details from a form, the API or the env. Unknown keys are
 * dropped, empty values removed, identifiers checked and formatted. Throws a
 * 400 with the field name on a malformed identifier.
 */
export function normalizeCompany(input = {}, { strict = true } = {}) {
  const out = {};
  for (const [k0, v0] of Object.entries(input || {})) {
    const k = ALIASES[k0] || k0;
    if (!KEYS.has(k)) continue;
    if (k === 'small_business') { if (v0 !== '' && v0 != null) out[k] = v0 === true || /^(true|yes|on|1)$/i.test(String(v0)); continue; }
    let v = String(v0 ?? '').trim().slice(0, k === 'boilerplate' ? 1500 : k === 'facts' ? 3000 : 200);
    if (!v) continue;
    const fail = (why) => { if (strict) throw bad(`${COMPANY_FIELDS.find((f) => f.key === k).label}: ${why}`); v = ''; };
    if (k === 'ein') { const d = v.replace(/\D/g, ''); if (d.length !== 9) fail('an EIN has 9 digits (12-3456789)'); else v = `${d.slice(0, 2)}-${d.slice(2)}`; }
    else if (k === 'uei') { v = v.toUpperCase().replace(/[\s-]/g, ''); if (!/^[A-Z0-9]{12}$/.test(v)) fail('a UEI is 12 letters and digits'); }
    else if (k === 'cage') { v = v.toUpperCase().replace(/\s/g, ''); if (!/^[A-Z0-9]{5}$/.test(v)) fail('a CAGE code is 5 letters and digits'); }
    else if (k === 'duns') { v = v.replace(/\D/g, ''); if (v.length !== 9) fail('a DUNS number has 9 digits'); }
    else if (k === 'independently_owned' || k === 'requires_1099') { v = /^(y|yes|true|1|on)$/i.test(v) ? 'Yes' : /^(n|no|false|0|off)$/i.test(v) ? 'No' : fail('answer Yes or No') || v; }
    else if (k === 'state' || k === 'state_of_incorporation') { if (/^[a-z]{2}$/i.test(v)) v = v.toUpperCase(); }
    else if (k === 'contact_email') { if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) fail('not an email address'); }
    else if (k === 'website') v = v.replace(/^https?:\/\//i, '').replace(/\/$/, '');
    else if (k === 'year_founded') { if (!/^(18|19|20)\d\d$/.test(v)) fail('a 4-digit year'); }
    if (v) out[k] = v;
  }
  return out;
}

/* ------------------------------------------------------------------ storage -- */

let ready = false;
function db() {
  const d = openDb();
  if (ready) return d;
  d.exec(`
CREATE TABLE IF NOT EXISTS orgs (
  id TEXT PRIMARY KEY,               -- slug
  name TEXT NOT NULL,
  domain TEXT,
  profile TEXT NOT NULL,             -- JSON niche profile (niche.js normalizeProfile)
  company TEXT NOT NULL DEFAULT '{}',-- JSON company details (normalizeCompany)
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);`);
  ready = true;
  return d;
}
const pj = (v, d) => { try { return JSON.parse(v); } catch { return d; } };
export const slug = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const hostOf = (domain) => String(domain || '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/^www\./, '').toLowerCase();

function envCompany(env = process.env) {
  const v = pj(env.GOV_COMPANY || '{}', {});
  return normalizeCompany(typeof v === 'string' ? pj(v, {}) : v, { strict: false });
}

const rowToOrg = (r) => {
  const profile = normalizeProfile(pj(r.profile, {}));
  const saved = pj(r.company, {});
  // The default org keeps reading the vault's GOV_COMPANY underneath what was saved here.
  const company = r.is_default ? { ...envCompany(), ...saved } : saved;
  return { id: r.id, name: r.name, domain: r.domain || profile.domain || null, profile, company, saved_company: saved, isDefault: !!r.is_default, created_at: r.created_at, updated_at: r.updated_at };
};

/** Read every org into niche.js. Called at start and after each write. A pre-0.4 `profile` row becomes the default org. */
export function loadOrgs() {
  const d = db();
  let rows = d.prepare('SELECT * FROM orgs ORDER BY is_default DESC, created_at').all();
  if (!rows.length) {
    let legacy = null;
    try { legacy = d.prepare("SELECT data FROM profile WHERE id = 'active'").get(); } catch { /* no legacy table */ }
    if (legacy) {
      const p = normalizeProfile(pj(legacy.data, {}));
      d.prepare('INSERT INTO orgs (id, name, domain, profile, company, is_default, created_at, updated_at) VALUES (?,?,?,?,?,1,?,?)')
        .run(DEFAULT_ORG_ID, p.company, p.domain ?? null, JSON.stringify(p), '{}', now(), now());
      rows = d.prepare('SELECT * FROM orgs ORDER BY is_default DESC, created_at').all();
    }
  }
  if (!rows.length) {
    // Nothing saved yet: the hand-written default, in memory only.
    const p = normalizeProfile({ ...DEFAULT_PROFILE, source: 'default' });
    return setOrgProfiles([{ id: DEFAULT_ORG_ID, name: p.company, domain: p.domain, profile: p, company: envCompany(), saved_company: {}, isDefault: true }]);
  }
  return setOrgProfiles(rows.map(rowToOrg));
}

export const listOrgs = () => orgProfiles();
export const getOrg = (id) => (id ? orgById(id) : orgProfiles()[0]);
export const defaultOrg = () => orgProfiles()[0];

function write(org) {
  const t = now();
  db().prepare(`INSERT INTO orgs (id, name, domain, profile, company, is_default, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT (id) DO UPDATE SET name = excluded.name, domain = excluded.domain, profile = excluded.profile, company = excluded.company, is_default = excluded.is_default, updated_at = excluded.updated_at`)
    .run(org.id, org.name, org.domain ?? null, JSON.stringify(org.profile), JSON.stringify(org.saved_company || {}), org.isDefault ? 1 : 0, org.created_at || t, t);
  loadOrgs();
  return orgById(org.id);
}

/** Save an org's niche profile (the default org when no id is given). */
export function saveOrgProfile(profile, id) {
  const cur = getOrg(id) || defaultOrg();
  const p = normalizeProfile(profile);
  return write({ ...cur, name: cur.isDefault && cur.profile.source === 'default' ? p.company : cur.name, domain: p.domain || cur.domain, profile: p });
}

/** Merge company details into an org. A key sent as '' is removed. */
export function saveCompany(id, patch) {
  const cur = getOrg(id);
  if (!cur) throw bad('no such organization');
  const clean = normalizeCompany(patch);
  const saved = { ...(cur.saved_company || {}) };
  for (const k0 of Object.keys(patch || {})) {
    const k = ALIASES[k0] || k0;
    if (!KEYS.has(k)) continue;
    if (clean[k] === undefined) delete saved[k]; else saved[k] = clean[k];
  }
  const name = saved.legal_name && !cur.isDefault ? saved.legal_name : cur.name;
  return write({ ...cur, name, saved_company: saved });
}

/**
 * Remember an answer a person gave the agents (a fact a form asked for that the
 * profile did not have), so no later run asks again. Kept in the org's `facts`.
 */
export function rememberAnswer(id, question, answer) {
  const cur = getOrg(id);
  const a = String(answer || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const q = String(question || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  if (!cur || !a || /^(done|ok|okay|continue|yes|no)[.!]?$/i.test(a)) return null;
  const lines = String(cur.company?.facts || '').split('\n').filter(Boolean);
  const line = `${new Date().toISOString().slice(0, 10)} asked: ${q} -> answered: ${a}`;
  if (lines.some((l) => l.endsWith(`-> answered: ${a}`) && l.includes(q.slice(0, 60)))) return null;
  // Newest kept when the field is full.
  let all = [...lines, line];
  while (all.join('\n').length > 3000 && all.length > 1) all = all.slice(1);
  return saveCompany(cur.id, { facts: all.join('\n') });
}

/**
 * A new org. Its niches start from `niches` (library names) or, with a domain,
 * from the website once it has been read; until then it matches nothing.
 */
export function createOrg({ name, domain, niches = [], company = {} } = {}, { library = [] } = {}) {
  const n = String(name || '').trim().slice(0, 120);
  if (!n) throw bad('name required');
  let id = slug(n) || 'org';
  if (orgById(id)) { let i = 2; while (orgById(`${id}-${i}`)) i++; id = `${id}-${i}`; }
  if (orgProfiles().length >= 25) throw bad('25 organizations at most');
  const host = hostOf(domain) || null;
  const picked = library.filter((l) => niches.some((x) => String(x).toLowerCase() === l.name.toLowerCase())).map((l) => ({ ...l, enabled: true }));
  const profile = normalizeProfile({
    company: n, domain: host, summary: company.boilerplate || `${n}${host ? ` (${host})` : ''}.`,
    capabilities: picked.map((p) => p.name),
    // normalizeProfile falls back to the default niches when given none: a placeholder that matches nothing until the site is read.
    niches: picked.length ? picked : [{ name: 'Not set yet', keywords: ['zzz-no-niche-set-yet'], enabled: false }],
    naics: [...new Set(picked.flatMap((p) => p.naics || []))].length ? [...new Set(picked.flatMap((p) => p.naics || []))] : ['000000'],
    source: 'new',
  });
  // First org saved while only the in-memory default exists: persist the default too, so it stays the default.
  const d = db();
  if (!d.prepare('SELECT COUNT(*) AS n FROM orgs').get().n) write({ ...defaultOrg(), saved_company: defaultOrg().saved_company || {} });
  return write({ id, name: n, domain: host, profile, saved_company: normalizeCompany({ legal_name: n, website: host || '', ...company }), isDefault: false });
}

export function renameOrg(id, { name, domain } = {}) {
  const cur = getOrg(id);
  if (!cur) throw bad('no such organization');
  const host = domain === undefined ? cur.domain : hostOf(domain) || null;
  return write({ ...cur, name: String(name || cur.name).trim().slice(0, 120), domain: host, profile: { ...cur.profile, domain: host || cur.profile.domain } });
}

export function setDefaultOrg(id) {
  if (!orgById(id)) throw bad('no such organization');
  const d = db();
  if (!d.prepare('SELECT COUNT(*) AS n FROM orgs').get().n) write(defaultOrg());
  d.prepare('UPDATE orgs SET is_default = (id = ?)').run(id);
  loadOrgs();
  return orgById(id);
}

/** Remove an org (never the default). Its bids are re-matched by the caller's rescreen. */
export function deleteOrg(id) {
  const cur = orgById(id);
  if (!cur) return false;
  if (cur.isDefault) throw bad('the default organization cannot be removed; make another one the default first');
  db().prepare('DELETE FROM orgs WHERE id = ?').run(id);
  loadOrgs();
  return true;
}

/* ---------------------------------------------------------------- views -- */

/** An org for the API: company details only for operators. */
export function publicOrg(o, isOperator = false) {
  if (!o) return null;
  const company = isOperator ? o.company : Object.fromEntries(Object.entries(o.company || {}).filter(([k]) => PUBLIC_COMPANY.includes(k)));
  return {
    id: o.id, name: o.name, domain: o.domain, default: o.isDefault,
    niches: o.profile.niches.filter((n) => n.enabled !== false).map((n) => n.name),
    naics: o.profile.naics, summary: o.profile.summary, source: o.profile.source,
    company,
    ...(isOperator ? { missing: missingForBids(o) } : {}),
  };
}

/** What most portals and forms ask for that this org has not filled in. */
export function missingForBids(o) {
  const c = o.company || {};
  const need = [['legal_name', 'legal name'], ['ein', 'EIN'], ['street', 'street address'], ['city', 'city'], ['state', 'state'], ['zip', 'ZIP'], ['contact_name', 'contact name'], ['contact_email', 'contact email'], ['phone', 'phone'], ['uei', 'SAM.gov UEI (federal bids)']];
  return need.filter(([k]) => !c[k]).map(([, label]) => label);
}

/* ----------------------------------------------------------- OpenProfile -- */

/** The org as an OpenProfile.md (Kind: organization). Public fields only unless `all`. */
export function orgToOpenProfile(o, { all = false, site = '' } = {}) {
  const c = o.company || {};
  const pub = (k) => (all || PUBLIC_COMPANY.includes(k) ? c[k] : undefined);
  const where = [pub('street'), [c.city, [c.state, pub('zip')].filter(Boolean).join(' ')].filter(Boolean).join(', '), c.country].filter(Boolean).join(', ');
  const identity = [
    ['Kind', 'organization'],
    ['Handle', o.id],
    ['Web', o.domain ? `https://${o.domain}` : c.website ? `https://${c.website}` : ''],
    ['Email', all ? c.contact_email : ''],
    ['Phone', pub('phone')],
    ['Address', where],
    ['Legal name', c.legal_name || o.name],
    ['Entity type', c.entity_type],
    ['EIN', pub('ein')],
    ['UEI', c.uei],
    ['CAGE', c.cage],
    ['NAICS', o.profile.naics.filter((x) => x !== '000000').join(', ')],
    ['Certifications', c.certifications],
    ['Small business', c.small_business === undefined ? '' : c.small_business ? 'yes' : 'no'],
  ].filter(([, v]) => v).map(([key, value]) => ({ key, value: String(value) }));
  const niches = o.profile.niches.filter((n) => n.enabled !== false);
  const sections = [
    niches.length ? { title: 'Services', body: niches.map((n) => `- ${n.name}`).join('\n') } : null,
    { title: 'About', body: c.boilerplate || o.profile.summary },
    site ? { title: 'Links', body: `- Bids in our niches: ${site}solicitations?org=${encodeURIComponent(o.id)}` } : null,
  ].filter(Boolean);
  return renderOpenProfile(makeOpenProfile({ name: c.legal_name || o.name, identity, headline: c.tagline || niches.slice(0, 3).map((n) => n.name).join(', '), sections }));
}

/** Company details found in an OpenProfile.md (Kind organization, or no Kind). Never the EIN: a public file is not where that comes from. */
export function companyFromOpenProfile(md) {
  let p;
  try { p = parseOpenProfile(String(md || '')); } catch { return {}; }
  if (!p?.name) return {};
  const kind = kindOf(p);
  if (kind && kind !== 'organization') return {};
  const id = Object.fromEntries(Object.entries(identityMap(p) || {}).map(([k, v]) => [String(k).toLowerCase(), v]));
  const addr = String(id.address || '');
  const m = /^(.*?),\s*([^,]+),\s*([A-Za-z]{2})\s+(\d{5}(?:-\d{4})?)(?:,\s*(.+))?$/.exec(addr);
  return normalizeCompany({
    legal_name: id['legal name'] || p.name,
    website: id.web, contact_email: id.email, phone: id.phone,
    ...(m ? { street: m[1], city: m[2], state: m[3], zip: m[4], country: m[5] } : {}),
    entity_type: id['entity type'], uei: id.uei, cage: id.cage, certifications: id.certifications,
    tagline: p.headline,
  }, { strict: false });
}
