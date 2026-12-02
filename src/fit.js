/**
 * Fit: how well a solicitation matches what the bidder actually does.
 *
 * Two passes. `prefilter` is a free keyword pass over the title and summary so
 * a county's 200 gift-card and janitorial bids never reach a model. Anything
 * that passes goes to `scoreFit`, where the model reads the notice and the RFP
 * documents and answers in a fixed JSON shape; without a model the keyword
 * score stands in, marked as such.
 */
import { z } from 'zod';

/** Profullstack's capabilities (niche focus: software, security, automation, hardware rental). */
export const PROFILE = {
  company: 'Profullstack, Inc.',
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
  naics: ['541511', '541512', '541513', '541519', '518210', '541690', '541715', '532420'],
  not_a_fit: [
    'construction, facilities, janitorial, landscaping, food, vehicles, medical or clinical services',
    'physical goods resale that requires an authorized manufacturer reseller agreement the bidder does not hold',
    'staffing-only contracts requiring on-site cleared personnel',
  ],
};

const STRONG = [
  'software', 'saas', 'application development', 'app development', 'web application', 'mobile app', 'mobile application', 'apis?', 'system integration', 'integrations?',
  'cybersecurity', 'cyber security', 'information security', 'penetration test(ing)?', 'pentest', 'vulnerability', 'security assessment', 'web application firewall', 'siem',
  'automation', 'artificial intelligence', 'ai', 'machine learning', 'data analytics', 'data platform', 'chatbot',
  'case management', 'permit(ting)? (management|system|software)', 'crm', 'licensing system', 'workflow',
  'it services', 'information technology', 'it modernization', 'systems integrator', 'solutions integrator', 'devops', 'cloud', 'hosting', 'website', 'web portal',
  'gpu', 'high performance computing', 'hpc', 'servicenow', 'erp', 'it support',
];
const WEAK = ['computer', 'servers?', 'storage', 'network(ing)?', 'license', 'subscription', 'digital', 'database', 'technology', 'it'];
const NEGATIVE = [
  'construction', 'janitorial', 'custodial', 'landscap\\w*', 'roofing', 'paving', 'hvac', 'plumbing', 'electrical contractor', 'food', 'catering',
  'vehicles?', 'tires', 'fuel', 'uniforms?', 'medical supplies', 'pharmacy', 'gift cards?', 'furniture', 'printing', 'asphalt', 'concrete',
  'valves?', 'gaskets?', 'ammunition', 'aircraft parts', 'nsn', 'repair parts', 'dredging', 'demolition', 'mowing', 'towing', 'airplane', 'aircraft maintenance',
  'transportation services', 'bus', 'housing', 'polygraph', 'psychiatric', 'psychological', 'sewing', 'water well', 'architectural', 'engineering services',
];
const rx = (words) => words.map((w) => new RegExp(`\\b${w}\\b`, 'i'));
const STRONG_RX = rx(STRONG);
const WEAK_RX = rx(WEAK);
const NEGATIVE_RX = rx(NEGATIVE);

/**
 * 0 = skip, higher = more likely a fit. Cheap and deterministic, whole words only.
 * Nothing passes without a strong keyword or one of our NAICS codes.
 */
export function prefilter({ title = '', description = '', naics = '' } = {}) {
  const head = String(title);
  const body = String(description).slice(0, 1500);
  const n = String(naics || '');
  const naicsHit = PROFILE.naics.some((c) => n.includes(c)) ? 4 : /^54151|^5182/.test(n) ? 3 : 0;
  const strongTitle = STRONG_RX.filter((r) => r.test(head)).length;
  const weakTitle = WEAK_RX.filter((r) => r.test(head)).length;
  const strongBody = STRONG_RX.filter((r) => !r.test(head) && r.test(body)).length;
  // Long notices carry boilerplate ("cloud", "workflow"): the body only counts when the title is about tech too.
  if (!strongTitle && !naicsHit && !(strongBody && weakTitle)) return 0;
  let score = strongTitle * 4 + strongBody * 2 + weakTitle + naicsHit;
  score -= NEGATIVE_RX.filter((r) => r.test(head)).length * 5;
  return Math.max(0, Math.min(score, 30));
}

export const FitSchema = z.object({
  score: z.number().min(0).max(100),
  verdict: z.enum(['bid', 'maybe', 'no_bid']),
  summary: z.string(),
  why: z.array(z.string()).default([]),
  risks: z.array(z.string()).default([]),
  requirements: z.array(z.string()).default([]),
  forms: z.array(z.string()).default([]),
  vendor_registration: z.array(z.string()).default([]),
  set_aside_ok: z.boolean().nullable().default(null),
});

const SYSTEM = `You are a capture manager deciding whether a small company should bid on a government solicitation.
Company profile:
${PROFILE.summary}
Capabilities:
- ${PROFILE.capabilities.join('\n- ')}
Not a fit: ${PROFILE.not_a_fit.join('; ')}.
Read the solicitation and documents. Be strict. Renewing or reselling a named product's licenses or maintenance needs an authorized reseller: score those under 40. Score 70+ only when the work is clearly something the company does and it can legally bid (set-asides, reseller authorizations, clearances, on-site requirements).
List the mandatory requirements, every form or certification the buyer requires (ONLY names written in the text; never invent form names or numbers), and any vendor registration needed to bid (for example SAM.gov UEI, Cal eProcure supplier ID, the county's own vendor portal).
Answer with JSON only.`;

const clip = (s, n) => (s && s.length > n ? `${s.slice(0, n)}\n[...truncated]` : s || '');

export function fitPrompt(sol, docs = []) {
  const docText = docs
    .filter((d) => d.text)
    .map((d) => `--- ${d.kind === 'notice' ? 'Notice' : 'Document'}: ${d.name || d.url}\n${clip(d.text, 3000)}`)
    .join('\n\n');
  return clip(
    `Solicitation: ${sol.title}
Number: ${sol.number || 'n/a'}
Buyer: ${sol.agency || 'n/a'} (${sol.level || 'n/a'}${sol.region ? ', ' + sol.region : ''})
Type: ${sol.notice_type || 'n/a'}
Due: ${sol.due_at || 'n/a'}
NAICS: ${sol.naics || 'n/a'}  Set-aside: ${sol.set_aside || 'none stated'}
Link: ${sol.url || 'n/a'}

${clip(sol.description, 2500)}

${docText}`,
    7000,
  );
}

const RESALE = /\b(renewal|subscriptions?|maintenance|licens(e|es|ing)|brand[ -](only|specific|name)|support renewal|accelerators?)\b/i;
const SERVICE_WORK = /\b(develop\w*|implement\w*|integrat\w*|moderniz\w*|replacement|solution|configuration|enhancement|services? (rfp|request)|case management|on-call it|consult\w*|sustainment|operations)\b/i;

/**
 * Buying a named product's licenses, renewal or maintenance needs an authorized
 * reseller, which the bidder is not by default: cap the score and say why.
 * Small models rate these as "software, so a fit" every time.
 */
export function capResale(sol, fit) {
  const t = String(sol.title || '');
  if (!RESALE.test(t) || SERVICE_WORK.test(t)) return fit;
  if (fit.score <= 45) return fit;
  return {
    ...fit,
    score: 45,
    verdict: fit.verdict === 'bid' ? 'maybe' : fit.verdict,
    risks: [...(fit.risks || []), 'Looks like a license/renewal/maintenance buy of a named product: usually needs an authorized reseller agreement. Capped at 45.'],
    capped: 'resale',
  };
}

/** Keyword-only fit, used when no model answered. */
export function keywordFit(sol) {
  const p = sol.prefilter ?? prefilter(sol);
  const score = Math.min(60, p * 4);
  return {
    score,
    verdict: score >= 40 ? 'maybe' : 'no_bid',
    summary: 'Keyword match only (no AI read yet). Read the solicitation before deciding.',
    why: [],
    risks: ['Not read by a model; score is keyword based.'],
    requirements: [],
    forms: [],
    vendor_registration: [],
    set_aside_ok: null,
    method: 'keywords',
  };
}

/**
 * Score one solicitation. `ai` is an object with generateObject (an AiRouter or
 * the module); without it, or when every provider fails, the keyword fit is used.
 */
export async function scoreFit(sol, docs, { ai, timeoutMs } = {}) {
  if (!ai) return keywordFit(sol);
  try {
    const r = await ai.generateObject({
      system: SYSTEM,
      user: fitPrompt(sol, docs),
      schema: FitSchema,
      jsonSchema: z.toJSONSchema(FitSchema),
      name: 'fit',
      feature: 'gov-contracts:fit',
      maxTokens: 1800,
      temperature: 0.2,
      ...(timeoutMs ? { timeoutMs } : {}),
    });
    return capResale(sol, { ...r.object, score: Math.round(r.object.score), method: 'ai', provider: r.provider, model: r.model });
  } catch (e) {
    return { ...keywordFit(sol), ai_error: String(e?.message || e).slice(0, 300) };
  }
}
