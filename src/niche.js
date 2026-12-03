/**
 * Niche matching: what the bidder actually does, as named niches with
 * keywords, plus NAICS codes and things that are never a fit.
 *
 * A profile is derived from the bidder's own website (see profile.js: crawl,
 * index, then a model names the niches) and can be edited by an operator. This
 * module is pure: it compiles a profile into regexes and scores a solicitation
 * against it. The active profile is set by profile.js; until a site has been
 * read, DEFAULT_PROFILE (Profullstack's hand-written one) is used.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** Niches a website is checked against when no model answers. Each keyword is a regex fragment, matched as whole words. */
export const NICHE_LIBRARY = [
  { name: 'Custom software development', naics: ['541511'], keywords: ['software development', 'custom software', 'application development', 'app development', 'web application', 'web app', 'software engineering', 'full[ -]stack', 'saas', 'pwa', 'progressive web app', 'desktop app\\w*', 'software',
    // How agencies title a software build.
    'case management (system|software|solution|platform)s?', 'system (implementation|replacement|modernization|development)', 'systems (implementation|replacement|modernization|development)', 'apis?'] },
  { name: 'Software consulting', naics: ['541512', '541519', '541690'], keywords: ['software consult\\w*', 'it consult\\w*', 'technology consult\\w*', 'technical consult\\w*', 'it staff augmentation', 'staff augmentation', 'fractional cto', 'technical advisory', 'it services', 'information technology services', 'information technology', '(it|technology) modernization', 'systems integrator', 'solutions integrator'] },
  { name: 'Agentic engineering', naics: ['541511', '541715'], keywords: ['agentic', 'ai agents?', 'autonomous agents?', 'llm', 'large language models?', 'generative ai', 'artificial intelligence', 'machine learning', 'chatbots?', 'model context protocol', 'conversational ai', 'natural language processing', 'ai'] },
  { name: 'Business process automation', naics: ['541511', '541512'], keywords: ['automation', 'workflow automation', 'process automation', 'robotic process automation', 'rpa', 'workflow', 'document processing', 'integrations?', 'system integration', 'data pipelines?', 'etl'] },
  { name: 'Cybersecurity', naics: ['541512', '541519'], keywords: ['cybersecurity', 'cyber security', 'information security', 'penetration test(ing)?', 'pentest\\w*', 'vulnerability (assessment|scanning|management)', 'security assessment', 'threat (monitoring|detection|intelligence)', 'siem', 'incident response', 'application security', 'web application firewall', 'security operations center'] },
  { name: 'Web and mobile apps', naics: ['541511'], keywords: ['website', 'web portal', 'web design', 'web development', 'mobile apps?', 'mobile application', 'ios', 'android', 'content management system'] },
  { name: 'Case management and CRM systems', naics: ['541512', '541511'], keywords: ['case management (system|software|solution|platform)s?', 'crm', 'customer relationship management', 'permit(ting)? (management|system|software)', 'licensing system', 'records management', 'erp', 'servicenow', 'salesforce'] },
  { name: 'Cloud, hosting and DevOps', naics: ['518210', '541513'], keywords: ['cloud', 'hosting', 'devops', 'kubernetes', 'aws', 'azure', 'google cloud', 'infrastructure as code', 'site reliability', 'managed services', 'it support', 'it modernization', 'cloud migration'] },
  { name: 'Data and analytics', naics: ['518210', '541512'], keywords: ['data analytics', 'data platform', 'data warehouse', 'business intelligence', 'dashboards?', 'data engineering', 'data science', 'reporting system'] },
  { name: 'GPU and compute rental', naics: ['518210', '532420'], keywords: ['gpu', 'high performance computing', 'hpc', 'compute (capacity|rental|resources)', 'bare metal', 'server rental', 'ai inference'] },
  { name: 'Sales and lead generation', naics: ['541613', '561422', '541810'], keywords: ['lead generation', 'sales leads?', 'lead (qualification|nurturing)', 'appointment setting', 'telemarketing', 'outbound (sales|calling|marketing)', 'call cent(er|re)', 'contact cent(er|re)', 'business development services', 'customer acquisition', 'marketing automation', 'email marketing', 'digital marketing', 'outreach (services|campaigns?)', 'sales (outsourcing|enablement|development)', 'crm'] },
  { name: 'Blockchain and payments', naics: ['541511'], keywords: ['blockchain', 'cryptocurrenc\\w*', 'payment (gateway|processing|platform)', 'digital wallets?', 'web3'] },
];

/** Words that sink a solicitation for a software/IT shop, whatever the website says. */
export const BASE_NEGATIVE = [
  'construction', 'janitorial', 'custodial', 'landscap\\w*', 'roofing', 'paving', 'hvac', 'plumbing', 'electrical contractor', 'food', 'catering',
  'vehicles?', 'tires', 'fuel', 'uniforms?', 'medical supplies', 'pharmacy', 'gift cards?', 'furniture', 'printing', 'asphalt', 'concrete',
  'valves?', 'gaskets?', 'ammunition', 'aircraft parts', 'nsn', 'repair parts', 'dredging', 'demolition', 'mowing', 'towing', 'airplane', 'aircraft maintenance',
  'transportation services', 'bus', 'housing', 'polygraph', 'psychiatric', 'psychological', 'sewing', 'water well', 'architectural', 'engineering services',
];

/** Weak words: only count with a tech title, never alone. */
export const WEAK = ['computer', 'servers?', 'storage', 'network(ing)?', 'license', 'subscription', 'digital', 'database', 'technology', 'it'];

/** Profullstack's hand-written profile, used until the website has been read. */
export const DEFAULT_PROFILE = {
  company: 'Profullstack, Inc.',
  domain: 'profullstack.com',
  summary:
    'Profullstack builds and operates custom software, web/mobile apps, APIs and AI agents; runs security work (vulnerability scanning, pentest support, threat monitoring via ThreatCrush); automates business processes (workflow and agentic automation, data pipelines, integrations); and rents compute (GPU and server capacity on the c0mpute network). Small business, California based, remote delivery.',
  capabilities: [
    'Custom software development (web, mobile, PWA, desktop), API and integration work',
    'Case management, permitting, CRM and workflow systems: build, configure, integrate, migrate',
    'Cybersecurity: vulnerability assessment, application security review, monitoring, incident response support',
    'Automation: business process automation, AI agents, data pipelines, document processing',
    'Cloud and hosting operations, DevOps, software maintenance and support',
    'Hardware and compute rental: GPU and server capacity, on-demand',
  ],
  niches: NICHE_LIBRARY.filter((n) => !/blockchain|lead generation/i.test(n.name)).map((n) => ({ ...n, enabled: true })),
  negative_keywords: BASE_NEGATIVE,
  naics: ['541511', '541512', '541513', '541519', '518210', '541690', '541715', '532420'],
  not_a_fit: [
    'construction, facilities, janitorial, landscaping, food, vehicles, medical or clinical services',
    'physical goods resale that requires an authorized manufacturer reseller agreement the bidder does not hold',
    'staffing-only contracts requiring on-site cleared personnel',
  ],
  source: 'default',
};

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A keyword as typed by a person or a model -> a safe regex fragment. Library
 * keywords are already fragments; anything else is escaped and lowercased.
 */
export function keywordFragment(k, { trusted = false } = {}) {
  const s = String(k || '').trim().toLowerCase().slice(0, 80);
  if (!s) return null;
  if (trusted) return s;
  return esc(s).replace(/\s+/g, '\\s+');
}

const toRx = (frag) => {
  try { return new RegExp(`(?<![\\w-])${frag}(?![\\w-])`, 'i'); } catch { return null; }
};

const LIB_KEYS = new Set(NICHE_LIBRARY.flatMap((n) => n.keywords));

/** One-word keywords that would match nearly every solicitation. Dropped unless they come from the library. */
export const GENERIC = new Set(['services', 'service', 'solutions', 'solution', 'support', 'management', 'consulting', 'consultant', 'development', 'design', 'systems', 'system',
  'technology', 'technologies', 'digital', 'data', 'platform', 'platforms', 'products', 'product', 'program', 'programs', 'operations', 'maintenance', 'training', 'engineering',
  'project', 'projects', 'professional', 'business', 'enterprise', 'modern', 'innovation', 'custom', 'web', 'online', 'it', 'tech', 'apps', 'tools', 'network', 'security']);
const usable = (k) => LIB_KEYS.has(k) || !GENERIC.has(k.toLowerCase());

/** Validate and tidy a profile from a model, a form or the DB. */
export function normalizeProfile(p = {}) {
  const base = DEFAULT_PROFILE;
  const list = (v, max = 60) => [...new Set((Array.isArray(v) ? v : String(v || '').split(/[,\n]/)).map((x) => String(x).trim()).filter(Boolean))].slice(0, max);
  const niches = (Array.isArray(p.niches) ? p.niches : base.niches)
    .map((n) => ({
      name: String(n?.name || '').trim().slice(0, 80),
      keywords: list(n?.keywords, 40).map((k) => k.slice(0, 80)).filter(usable),
      enabled: n?.enabled !== false,
      ...(n?.evidence ? { evidence: String(n.evidence).slice(0, 300) } : {}),
    }))
    .filter((n) => n.name && n.keywords.length)
    .slice(0, 20);
  return {
    company: String(p.company || base.company).slice(0, 120),
    domain: p.domain ? String(p.domain).slice(0, 253) : base.domain,
    summary: String(p.summary || base.summary).slice(0, 1500),
    capabilities: list(p.capabilities ?? base.capabilities, 20),
    niches: niches.length ? niches : base.niches,
    negative_keywords: list(p.negative_keywords ?? base.negative_keywords, 120),
    naics: list(p.naics ?? base.naics, 20).filter((c) => /^\d{2,6}$/.test(c)),
    not_a_fit: list(p.not_a_fit ?? base.not_a_fit, 12),
    source: p.source || 'custom',
    ...(p.crawled_at ? { crawled_at: p.crawled_at } : {}),
    ...(p.pages ? { pages: p.pages } : {}),
    ...(p.method ? { method: p.method } : {}),
    ...(p.ai_error ? { ai_error: String(p.ai_error).slice(0, 300) } : {}),
  };
}

/** Profile -> compiled matchers. Cached per profile object. */
const compiled = new WeakMap();
export function compile(profile) {
  let c = compiled.get(profile);
  if (c) return c;
  const frag = (k) => keywordFragment(k, { trusted: LIB_KEYS.has(k) });
  const niches = profile.niches
    .filter((n) => n.enabled !== false)
    .map((n) => ({ name: n.name, rx: n.keywords.map((k) => ({ k, r: toRx(frag(k)) })).filter((x) => x.r) }));
  c = {
    niches,
    weak: WEAK.map((w) => toRx(w)),
    negative: profile.negative_keywords.map((k) => ({ k, r: toRx(keywordFragment(k, { trusted: BASE_NEGATIVE.includes(k) })) })).filter((x) => x.r),
    naics: profile.naics,
  };
  compiled.set(profile, c);
  return c;
}

/** Label for a solicitation that matches only on one of our NAICS codes. */
export const NAICS_NICHE = 'Our NAICS codes';

/* ------------------------------------------------------------------ orgs -- */

/**
 * More than one organization can bid from the same instance (a software firm
 * and a sales lead generation firm, say). Each has its own niche profile and
 * company details (orgs.js stores them). Every solicitation is matched against
 * all of them and belongs to the best match. Work on a solicitation runs
 * inside that org's context (AsyncLocalStorage), so `activeProfile()`,
 * `currentOrg()` and everything built on them (fit prompt, proposal, company
 * block, letterhead) describe the right company even with other work in flight.
 */
export const DEFAULT_ORG_ID = 'profullstack';
const ctx = new AsyncLocalStorage();

const defaultOrgOf = (profile) => ({ id: DEFAULT_ORG_ID, name: profile.company, profile, company: {}, isDefault: true });
let active = normalizeProfile({ ...DEFAULT_PROFILE, source: 'default' });
let orgs = [defaultOrgOf(active)];

/** All orgs, default first: [{ id, name, profile, company, isDefault }]. */
export const orgProfiles = () => orgs;
export function setOrgProfiles(list) {
  const norm = (list || []).map((o) => ({ ...o, profile: normalizeProfile(o.profile), company: o.company || {}, isDefault: !!o.isDefault }));
  if (!norm.length) norm.push(defaultOrgOf(normalizeProfile({ ...DEFAULT_PROFILE, source: 'default' })));
  if (!norm.some((o) => o.isDefault)) norm[0].isDefault = true;
  orgs = [...norm.filter((o) => o.isDefault), ...norm.filter((o) => !o.isDefault)];
  active = orgs[0].profile;
  return orgs;
}
export const orgById = (id) => orgs.find((o) => o.id === id) || null;
/** The org whose work is running, else the default org. */
export const currentOrg = () => ctx.getStore() || orgs[0];
/** Run fn as an org (unknown or missing id = the default org). */
export const withOrg = (id, fn) => ctx.run(orgById(id) || orgs[0], fn);

export const activeProfile = () => ctx.getStore()?.profile || active;
/** Replace the default org's profile (null = back to the hand-written default, one org). */
export function setActiveProfile(p) {
  if (!p) { setOrgProfiles([]); return active; }
  const n = normalizeProfile(p);
  setOrgProfiles(orgs.map((o) => (o.isDefault ? { ...o, profile: n } : o)));
  return active;
}

/** Best org for a solicitation: highest niche score, the default org on a tie. */
export function matchBest(sol) {
  let best = null;
  for (const o of orgs) {
    const m = nicheMatch(sol, o.profile);
    if (!best || m.score > best.score) best = { ...m, org_id: o.id };
  }
  return best.score > 0 ? best : { ...best, org_id: null };
}

/**
 * Which of our niches a solicitation falls in. The title leads: a long notice
 * carries boilerplate ("cloud", "workflow"), so body hits count only when the
 * title is about technology too, or the NAICS code is ours.
 * Returns { score 0-30, niches: [names], keywords: [hits], naics: bool, negative: [hits] }.
 */
export function nicheMatch({ title = '', description = '', naics = '' } = {}, profile = activeProfile()) {
  const c = compile(profile);
  const head = String(title);
  const body = String(description).slice(0, 1500);
  const n = String(naics || '');
  // A near miss on the IT service codes counts only for an org that holds one of them.
  const naicsHit = c.naics.some((code) => n.includes(code)) ? 4 : /^54151|^5182/.test(n) && c.naics.some((code) => /^54151|^5182/.test(code)) ? 3 : 0;
  const weakTitle = c.weak.filter((r) => r.test(head)).length;
  const hits = [];
  const titleNiches = new Set();
  const bodyNiches = new Set();
  let strongTitle = 0;
  let strongBody = 0;
  const seen = new Set();
  for (const nn of c.niches) {
    for (const { k, r } of nn.rx) {
      if (r.test(head)) { titleNiches.add(nn.name); if (!seen.has(k)) { seen.add(k); strongTitle++; hits.push(k); } }
      else if (r.test(body)) { bodyNiches.add(nn.name); if (!seen.has(k)) { seen.add(k); strongBody++; hits.push(k); } }
    }
  }
  const negative = c.negative.filter(({ r }) => r.test(head)).map(({ k }) => k);
  const bodyCounts = strongTitle > 0 || naicsHit > 0 || weakTitle > 0;
  const passes = strongTitle || naicsHit || (strongBody && weakTitle);
  if (!passes) return { score: 0, niches: [], keywords: [], naics: false, negative };
  let score = strongTitle * 4 + (bodyCounts ? strongBody * 2 : 0) + weakTitle + naicsHit;
  score -= negative.length * 5;
  score = Math.max(0, Math.min(score, 30));
  const niches = score > 0 ? [...titleNiches, ...(bodyCounts ? [...bodyNiches].filter((x) => !titleNiches.has(x)) : [])] : [];
  if (score > 0 && !niches.length && naicsHit) niches.push(NAICS_NICHE);
  return { score, niches, keywords: score > 0 ? hits.slice(0, 12) : [], naics: naicsHit > 0, negative };
}

/** The fit model's system prompt describes the bidder from the profile. */
export function profileBrief(p = activeProfile()) {
  const niches = p.niches.filter((n) => n.enabled !== false).map((n) => n.name);
  return `Company: ${p.company}${p.domain ? ` (${p.domain})` : ''}
${p.summary}
Niches we bid in: ${niches.join('; ')}.
Capabilities:
- ${p.capabilities.join('\n- ')}
NAICS: ${p.naics.join(', ')}
Not a fit: ${p.not_a_fit.join('; ')}.`;
}
