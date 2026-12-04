/**
 * Proposal drafts and the human queue.
 *
 * A draft has a cover letter, a technical approach mapped to the RFP's
 * requirements, a pricing SECTION with every number left blank, the required
 * forms checklist and a compliance matrix. It is never sent anywhere. Each
 * draft queues the cards a person must work: price it, sign/certify the forms,
 * register on the buyer's portal if not yet done, and finally review and
 * submit it themselves.
 */
import { z } from 'zod';
import { DRAFT_BANNER } from './safety.js';
import { brand } from './brand.js';
import { PROFILE, fitPrompt } from './fit.js';
import { latestProposal, queueIntervention, saveProposal, setSolicitation } from './store.js';

export const ProposalSchema = z.object({
  cover_letter: z.string(),
  executive_summary: z.string(),
  technical_approach: z.string(),
  management_and_staffing: z.string().default(''),
  schedule: z.string().default(''),
  compliance_matrix: z.array(z.object({ requirement: z.string(), response: z.string(), section: z.string().default('') })).default([]),
  forms_checklist: z.array(z.object({ form: z.string(), action: z.enum(['fill', 'sign', 'notarize', 'certify', 'attach', 'register']).default('fill'), note: z.string().default('') })).default([]),
  pricing_structure: z.array(z.object({ item: z.string(), unit: z.string().default('') })).default([]),
  questions_for_buyer: z.array(z.string()).default([]),
});

const system = () => `You write government proposal DRAFTS for ${PROFILE.company} for a person to review. ${PROFILE.summary}
Rules:
- Respond to the buyer's actual requirements; reuse their section names and requirement wording in the compliance matrix.
- NEVER state a price, rate, discount or total. Pricing is only the structure (line items and units); a person fills in numbers.
- NEVER claim certifications, past contracts, clearances, insurance or staff that are not given to you. Where the RFP needs them, write [TO CONFIRM: ...].
- NEVER sign, certify or attest. List every form the buyer requires in forms_checklist with the action a person must take.
- The due date is when the PROPOSAL is due, not when work is delivered. Never promise a delivery date; schedules are relative to award (\"week 1-4 after award\").
- Plain, specific language. No marketing filler. No em dashes.
Answer with JSON only.`;

/** Portals a bidder must be registered on to bid, by source and buyer. */
export function vendorPortals(sol) {
  if (sol.source === 'sam' || sol.level === 'federal') {
    return [{ key: 'sam.gov', name: 'SAM.gov entity registration (UEI)', url: 'https://sam.gov/entity-registration', steps: ['Sign in to SAM.gov with Login.gov.', 'Register the entity (Profullstack, Inc.) to get a Unique Entity ID; choose "all awards".', 'Add NAICS 541511, 541512, 541519, 518210 and the small-business representations.', 'Registration is free; it takes 7-10 business days to activate. Record the UEI and CAGE code here when done.'] }];
  }
  if (sol.source === 'lacounty') {
    return [{ key: 'lacounty', name: 'LA County vendor registration (WebVen)', url: 'https://camisvr.co.la.ca.us/WebVen/', steps: ['Open WebVen and register Profullstack, Inc. as a vendor.', 'Commodity codes: search ONE word at a time in capitals (SOFTWARE, then COMPUTER, then DATA PROCESSING) and select up to four codes that fit software or IT services. Two software codes are enough: if a search finds nothing, do not retry it, save and go to the next step. Codes can be changed after registration.', 'Complete every numbered step (business info, address and contact, W-9 or tax form, commodities, user account) and submit.', 'Record the vendor number here when done.'] }];
  }
  // Abroad (level 'national'; region is the country code, so 'CA' here is Canada, not California).
  if (sol.level === 'national' && sol.region === 'GB') {
    return [{ key: 'uk.cdp', name: 'UK Central Digital Platform supplier registration (Find a Tender)', url: 'https://www.find-tender.service.gov.uk/', steps: ['Create a supplier account on Find a Tender (GOV.UK One Login).', 'Register Profullstack, Inc. on the Central Digital Platform as a non-UK supplier (US, a WTO GPA treaty state) and share the supplier information with buyers.', 'Record the organisation identifier here when done. Each buyer then runs its own e-tendering portal (Delta, Atamis, Jaggaer, In-Tend...): register there from the notice.'] }];
  }
  if (sol.level === 'national' && sol.region === 'CA') {
    return [{ key: 'ca.canadabuys', name: 'CanadaBuys supplier registration (SAP Business Network)', url: 'https://canadabuys.canada.ca/en/how-procurement-works/register-supplier', steps: ['Register on CanadaBuys and the SAP Business Network as a foreign (US) supplier.', 'Optional: Procurement Business Number (PBN) for Canadian federal buyers.', 'Tenders that need security clearance (Contract Security Program) are not open to us without a Canadian sponsor.', 'Record the supplier number here when done.'] }];
  }
  if (sol.level === 'national' && sol.region === 'AU') {
    return [{ key: 'au.vic', name: 'Victorian Government tenders supplier registration', url: 'https://www.tenders.vic.gov.au/', steps: ['Register Profullstack, Inc. as a supplier on tenders.vic.gov.au (free; overseas suppliers can register).', 'Download the tender documents and lodge the response through the tender page before the closing time (Melbourne time).', 'Record the supplier login/ID here when done.'] }];
  }
  if (sol.level === 'national' && sol.region === 'IE') {
    return [{ key: 'ie.etenders', name: 'Ireland eTenders supplier registration', url: 'https://www.etenders.gov.ie/', steps: ['Register Profullstack, Inc. on etenders.gov.ie (free).', 'Responses are uploaded there before the deadline; ESPD (European Single Procurement Document) self-declaration is usually required.', 'Record the eTenders supplier ID here when done.'] }];
  }
  if (sol.level === 'state' && sol.region === 'CA') {
    return [{ key: 'caleprocure', name: 'Cal eProcure supplier registration (Supplier ID)', url: 'https://caleprocure.ca.gov/pages/index.aspx', steps: ['Open Cal eProcure and register as a supplier.', 'Optional: apply for Small Business (SB/DVBE) certification; it scores bid preference.', 'Record the Supplier ID here when done.'] }];
  }
  const buyer = sol.agency || 'the buyer';
  return [{ key: `buyer:${buyer.toLowerCase()}`, name: `${buyer} vendor portal`, url: null, steps: [`Find ${buyer}'s procurement page (search "${buyer} bid opportunities").`, 'Register as a vendor there (most cities use PlanetBids, OpenGov, Bonfire or BidNet).', 'Download the solicitation documents and attach them on this card (paste the link in the note).'] }];
}

const md = (s) => String(s || '').trim();

export function toMarkdown(sol, p, { method } = {}) {
  const lines = [
    `> ${DRAFT_BANNER}`,
    '',
    `# Proposal draft: ${sol.title}`,
    '',
    `- Buyer: ${sol.agency || 'n/a'}`,
    `- Solicitation: ${sol.number || 'n/a'}${sol.url ? ` (${sol.url})` : ''}`,
    `- Due: ${sol.due_at || 'n/a'}`,
    `- Prepared by: ${method === 'template' ? 'template (no AI answer)' : method === 'partial' ? 'AI draft, some sections template' : 'AI draft'} for ${PROFILE.company}`,
    '',
    '## Cover letter',
    '',
    md(p.cover_letter),
    '',
    '## Executive summary',
    '',
    md(p.executive_summary),
    '',
    '## Technical approach',
    '',
    md(p.technical_approach),
  ];
  if (md(p.management_and_staffing)) lines.push('', '## Management and staffing', '', md(p.management_and_staffing));
  if (md(p.schedule)) lines.push('', '## Schedule', '', md(p.schedule));
  lines.push('', '## Pricing (a person sets every number)', '', '| Item | Unit | Price |', '|---|---|---|');
  for (const r of p.pricing_structure?.length ? p.pricing_structure : [{ item: 'Total firm-fixed price', unit: 'lot' }]) lines.push(`| ${r.item} | ${r.unit || ''} | [SET BY A PERSON] |`);
  lines.push('', '## Required forms checklist', '');
  if (p.forms_checklist?.length) for (const f of p.forms_checklist) lines.push(`- [ ] ${f.form} (${f.action}, by a person)${f.note ? `: ${f.note}` : ''}`);
  else lines.push('- [ ] Open the solicitation documents and list every required form here (none were named in the text the system could read).');
  if (p.compliance_matrix?.length) {
    lines.push('', '## Compliance matrix', '', '| Requirement | Response | Section |', '|---|---|---|');
    for (const r of p.compliance_matrix) lines.push(`| ${r.requirement.replace(/\|/g, '/')} | ${r.response.replace(/\|/g, '/')} | ${r.section || ''} |`);
  }
  if (p.questions_for_buyer?.length) {
    lines.push('', '## Questions for the buyer (for a person to send, if wanted)', '');
    for (const q of p.questions_for_buyer) lines.push(`- ${q}`);
  }
  return lines.join('\n') + '\n';
}

/** A real cover letter from the brand's boilerplate (media kit), for when no model wrote one. */
export function templateCoverLetter(sol, b = brand()) {
  const ref = [sol.number, sol.title].filter(Boolean).join(', ');
  return [
    `To the ${sol.agency || 'procurement'} evaluation committee:`,
    '',
    `${b.name} is pleased to submit this proposal in response to ${ref || 'your solicitation'}.`,
    '',
    b.boilerplate,
    '',
    'The technical approach below answers each requirement of the solicitation in its own order, and the compliance matrix shows where. Pricing is firm-fixed as shown in the Price section.',
    '',
    `Point of contact: ${[b.contact_name, b.contact_title].filter(Boolean).join(', ')}, ${[b.email, b.phone].filter(Boolean).join(', ')}.`,
    '',
    'Sincerely,',
    '',
    b.contact_name,
    `${b.contact_title ? `${b.contact_title}, ` : ''}${b.name}`,
  ].join('\n');
}

export function templateSummary(sol, b = brand()) {
  return `${sol.agency || 'The buyer'} is seeking ${sol.title}. ${b.name} will deliver it with senior engineers directing AI coding agents, with every change shipped through review, tests and CI. The sections below follow the solicitation's requirements in order.`;
}

/** A skeleton when no model answered, so the card still exists and a person can write it. */
export function templateProposal(sol, fit) {
  return {
    cover_letter: templateCoverLetter(sol),
    executive_summary: templateSummary(sol),
    technical_approach: '[TO WRITE] Respond to each requirement in the solicitation, in its own order and wording.',
    management_and_staffing: '',
    schedule: '',
    compliance_matrix: (fit?.requirements || []).map((r) => ({ requirement: r, response: '[TO WRITE]', section: '' })),
    forms_checklist: [],
    pricing_structure: [],
    questions_for_buyer: [],
  };
}

/** The draft in three small parts: a 4B model answers each inside its timeout, and a part that fails falls back alone. */
const PARTS = [
  {
    name: 'letter',
    ask: 'Write cover_letter (to the buyer, under 250 words, signature block left as [NAME, TITLE]) and executive_summary (under 150 words).',
    schema: ProposalSchema.pick({ cover_letter: true, executive_summary: true }),
    maxTokens: 1500,
  },
  {
    name: 'approach',
    ask: 'Write technical_approach (markdown, one subsection per buyer requirement, in their order and wording, under 700 words), management_and_staffing and schedule (each under 150 words; roles not names).',
    schema: ProposalSchema.pick({ technical_approach: true, management_and_staffing: true, schedule: true }),
    maxTokens: 2500,
  },
  {
    name: 'compliance',
    ask: 'Write compliance_matrix (each mandatory requirement and where the proposal answers it), forms_checklist (ONLY forms named in the documents above; none if none are named), pricing_structure (line items and units, NO prices) and questions_for_buyer.',
    schema: ProposalSchema.pick({ compliance_matrix: true, forms_checklist: true, pricing_structure: true, questions_for_buyer: true }),
    maxTokens: 2000,
  },
];

/** Keep a form only if its name (2+ words of it) shows up in what was actually read. Models invent "Form 1..6". */
export function formsInText(forms, docs) {
  const norm = (t) => ` ${String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const text = norm(docs.map((d) => d.text || '').join(' '));
  return forms.filter((f) => {
    const name = norm(String(f.form || f).replace(/^\s*(rfp|rfq|exhibit|attachment|appendix)?[\s-]*(form)?[\s-]*[a-z]?\d+[a-z]?\s*[:.)-]\s*/i, ''));
    return name.trim().length >= 4 && text.includes(name);
  });
}

/** Draft a proposal for a scored solicitation and queue its human cards. */
export async function draftProposal(sol, docs, { ai, timeoutMs } = {}) {
  const fit = sol.fit || {};
  const base = templateProposal(sol, fit);
  const body = { ...base };
  const used = [];
  if (ai) {
    const context = `${fitPrompt(sol, docs)}\n\nRequirements found: ${JSON.stringify(fit.requirements || []).slice(0, 1500)}`;
    for (const part of PARTS) {
      try {
        const r = await ai.generateObject({
          system: system(),
          user: `${context}\n\n${part.ask}`,
          schema: part.schema,
          jsonSchema: z.toJSONSchema(part.schema),
          name: `proposal_${part.name}`,
          feature: `gov-contracts:proposal:${part.name}`,
          maxTokens: part.maxTokens,
          temperature: 0.3,
          ...(timeoutMs ? { timeoutMs } : {}),
        });
        Object.assign(body, r.object);
        used.push({ part: part.name, provider: r.provider, model: r.model });
      } catch (e) {
        console.error(`proposal ${part.name} failed`, sol.id, String(e?.message || e).slice(0, 200));
      }
    }
  }
  const method = used.length === PARTS.length ? 'ai' : used.length ? 'partial' : 'template';
  // Forms: only ones named in what we read (the model's and the fit step's), else a reminder to read the documents.
  const named = formsInText([...(body.forms_checklist || []), ...(fit.forms || []).map((f) => ({ form: f, action: 'fill', note: '' }))], docs);
  const seen = new Set();
  body.forms_checklist = named.filter((f) => !seen.has(f.form.toLowerCase()) && seen.add(f.form.toLowerCase()));
  const markdown = toMarkdown(sol, body, { method });
  const provider = [...new Set(used.map((u) => u.provider))].join('+') || null;
  const model = [...new Set(used.map((u) => u.model))].join('+') || null;
  const saved = saveProposal(sol.id, { body: { ...body, method, parts: used }, markdown, provider, model });
  setSolicitation(sol.id, { status: 'drafted' });
  queueCards(sol, { id: saved.id, body, markdown });
  return { ...saved, method, provider, model };
}

const priorityFor = (sol) => {
  const days = sol.due_at ? (Date.parse(sol.due_at) - Date.now()) / 86400_000 : 60;
  return Math.round(Math.min(100, (sol.fit_score || 0) * 0.7 + Math.max(0, 30 - days)));
};

/** The cards a person works for one draft. Deduped by key, so re-drafting updates them. */
export function queueCards(sol, proposal) {
  const pri = priorityFor(sol);
  const where = sol.url ? `the solicitation page (${sol.url})` : `${sol.agency}'s procurement page`;
  const portals = vendorPortals(sol);
  for (const p of portals) {
    queueIntervention({
      key: `register_vendor:${p.key}`,
      kind: 'register_vendor',
      solicitation_id: sol.id,
      title: `Register as a vendor: ${p.name}`,
      body: `Bidding on "${sol.title}" (and others from this buyer) needs a vendor account. The system never registers or signs anything itself.\n\n${p.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`,
      open_url: p.url,
      priority: pri + 5,
      due_at: sol.due_at,
    });
  }
  queueIntervention({
    key: `set_price:${sol.id}`,
    kind: 'set_price',
    solicitation_id: sol.id,
    proposal_id: proposal.id,
    title: `Set the price: ${sol.title}`,
    body: `The draft leaves every number blank. Decide the price for each line below and put it in the proposal before submitting.\n\n${(proposal.body.pricing_structure?.length ? proposal.body.pricing_structure : [{ item: 'Total firm-fixed price', unit: 'lot' }]).map((r, i) => `${i + 1}. ${r.item}${r.unit ? ` (${r.unit})` : ''}`).join('\n')}`,
    open_url: sol.url,
    priority: pri,
    due_at: sol.due_at,
  });
  const forms = proposal.body.forms_checklist || [];
  if (forms.length) {
    queueIntervention({
      key: `sign_or_certify:${sol.id}`,
      kind: 'sign_or_certify',
      solicitation_id: sol.id,
      proposal_id: proposal.id,
      title: `Fill, sign or certify ${forms.length} form${forms.length === 1 ? '' : 's'}: ${sol.title}`,
      body: `Only an authorized person at the bidder can complete these.\n\n${forms.map((f, i) => `${i + 1}. ${f.form}: ${f.action}${f.note ? ` (${f.note})` : ''}`).join('\n')}`,
      open_url: sol.url,
      priority: pri,
      due_at: sol.due_at,
    });
  }
  queueIntervention({
    key: `submit_proposal:${sol.id}`,
    kind: 'submit_proposal',
    solicitation_id: sol.id,
    proposal_id: proposal.id,
    title: `Submit: ${sol.title}`,
    body: `Fit ${sol.fit_score ?? '?'}/100. ${sol.fit?.summary || ''}\n\nOne click: **Submit** on the solicitation page (/s/${sol.id}) has AI agents price it, register on the portal if needed and submit it on a c0mpute browser before ${sol.due_at || 'the deadline'}. They hand you the live browser only for CAPTCHAs, ID verification or codes, and close this card with the confirmation number.\n\nOr do it by hand on ${where} and mark done with the confirmation number. Dismiss if we are not bidding.`,
    open_url: sol.url,
    copy_text: proposal.markdown,
    priority: pri + 10,
    due_at: sol.due_at,
  });
}

/** A "maybe" fit: a person decides whether it is worth a draft. */
export function queueDecision(sol) {
  queueIntervention({
    key: `decide_bid:${sol.id}`,
    kind: 'decide_bid',
    solicitation_id: sol.id,
    title: `Worth a bid? ${sol.title}`,
    body: `Fit ${sol.fit_score ?? '?'}/100 (${sol.fit?.verdict || 'maybe'}). ${sol.fit?.summary || ''}\n\nRisks: ${(sol.fit?.risks || []).join('; ') || 'none listed'}\n\n1. Open the solicitation.\n2. "Draft it" queues a proposal draft; Dismiss skips it.`,
    open_url: sol.url,
    priority: Math.round((sol.fit_score || 0) * 0.6),
    due_at: sol.due_at,
  });
}

export { latestProposal };
