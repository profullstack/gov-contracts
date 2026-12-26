/**
 * One-click submit. An operator clicks Submit on a solicitation; from there AI
 * agents do the rest on a c0mpute browser (DIP 0041):
 *
 *   draft (if none) -> price -> final text + PDF -> rent a browser ->
 *   register on each vendor portal we are not on yet -> submit the bid ->
 *   record the confirmation, close the queue cards, stop the browser.
 *
 * When a page needs a person (CAPTCHA, Login.gov ID proofing, an emailed code),
 * the run pauses as `waiting_human` with a take-over link to the same live
 * browser; "Continue" on the card resumes the agent where it stopped.
 */
import { z } from 'zod';
import { makeAi } from './ai.js';
import { runAgent } from './agent.js';
import { browserConfigured, connect, rentBrowser, screenshot, stopBrowser } from './cbrowser.js';
import { PROFILE } from './fit.js';
import { currencyFor, formatMoney, fxRate } from './sources/intl.js';
import { currentOrg, withOrg } from './niche.js';
import { rememberAnswer } from './orgs.js';
import { markdownToPdf } from './pdf.js';
import { mailerConfigured, sendBidEmail } from './mailer.js';
import { brand } from './brand.js';
import { templateCoverLetter, templateSummary } from './propose.js';
import { draftOne } from './pipeline.js';
import { vendorPortals } from './propose.js';
import { DRAFT_BANNER, assertAuthorized, isAutopilotAuth } from './safety.js';
import { getAutopilot, notify } from './autopilot.js';
import {
  createSubmission, documentsFor, listSubmissions, getRegistration, getSolicitation, getSubmission, latestProposal, latestSubmission, listInterventions,
  logSubmission, queueIntervention, resolveIntervention, setProposalStatus, setRegistration, setSubmission,
} from './store.js';

const SITE_URL = (process.env.SITE_URL || 'https://gov.procurement.pit.world').replace(/\/$/, '');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ACTIVE = ['queued', 'drafting', 'pricing', 'browser', 'registering', 'submitting', 'waiting_human'];
const running = new Map(); // submission id -> promise

/* ------------------------------------------------------------------ profile -- */

/** Fields a model must never see; they are typed into pages as {{company.<key>}}. */
export const SENSITIVE = ['ein', 'tin', 'ssn', 'dob', 'bank_routing', 'bank_account', 'bank_name', 'duns', 'street', 'zip', 'phone'];

/**
 * The company as the agents present it, from GOV_COMPANY (JSON) over defaults.
 * Returns { profile } safe for a prompt, { secrets } for typing and { raw } for
 * the submitted document (never a prompt).
 */
export function companyProfile(env = process.env) {
  // The org whose bid is running (orgs.js): its saved details, over GOV_COMPANY for the default org.
  const org = currentOrg();
  let c = {};
  if (org.isDefault) {
    try { c = JSON.parse(env.GOV_COMPANY || '{}'); if (typeof c === 'string') c = JSON.parse(c); } catch { c = {}; }
  }
  const base = { legal_name: org.isDefault ? PROFILE.company : org.name, naics: PROFILE.naics.filter((x) => x !== '000000'), capabilities: PROFILE.summary, small_business: true, ...c, ...(org.company || {}) };
  delete base.boilerplate;
  delete base.tagline;
  const profile = {};
  const secrets = {};
  for (const [k, v] of Object.entries(base)) {
    if (SENSITIVE.includes(k)) { secrets[`company.${k}`] = String(v); profile[k] = `{{company.${k}}}`; } else profile[k] = v;
  }
  return { profile, secrets, raw: base };
}

/** Portal logins from GOV_PORTAL_LOGINS: {"sam.gov": {"username","password"}, "*": {...}}. */
export function portalSecrets(key, env = process.env) {
  let all = {};
  try { all = JSON.parse(env.GOV_PORTAL_LOGINS || '{}'); } catch { /* none */ }
  const l = all[key] || all['*'] || {};
  const s = {};
  if (l.username) s['portal.username'] = String(l.username);
  if (l.password) s['portal.password'] = String(l.password);
  if (env.GOV_PORTAL_NEW_PASSWORD) s['portal.new_password'] = String(env.GOV_PORTAL_NEW_PASSWORD);
  return s;
}

/* -------------------------------------------------------------------- price -- */

export const PriceSchema = z.object({
  lines: z.array(z.object({ item: z.string(), unit: z.string().default('lot'), qty: z.number().default(1), unit_price: z.number(), total: z.number() })).default([]),
  total: z.number(),
  basis: z.string().default(''),
});

/** A firm price from the pricing structure and our rate (GOV_RATE_USD_HOUR, default $150). */
export async function priceProposal(sol, proposal, { ai, env = process.env } = {}) {
  // Abroad the bid is priced in the buyer's currency: our USD rate at a rough FX rate (FX_<CUR> overrides).
  const currency = currencyFor(sol);
  const rate = Math.round(Number(env.GOV_RATE_USD_HOUR || 150) * fxRate(currency, env));
  const structure = proposal.body?.pricing_structure?.length ? proposal.body.pricing_structure : [{ item: 'Total firm-fixed price', unit: 'lot' }];
  if (ai) {
    try {
      const r = await ai.generateObject({
        system: `You price government bids for ${PROFILE.company}, a small software/security/automation firm. Blended labor rate: ${formatMoney(rate, currency)}/hour. All amounts in ${currency}. Estimate hours honestly from the scope, then price each line. Be competitive but never below cost. Answer with JSON only.`,
        user: `Solicitation: ${sol.title} (${sol.agency || ''}), due ${sol.due_at || 'n/a'}.\nScope:\n${String(sol.description || '').slice(0, 3000)}\n\nOur approach:\n${String(proposal.body?.technical_approach || '').slice(0, 2500)}\n\nSchedule: ${String(proposal.body?.schedule || '').slice(0, 800)}\n\nPrice these lines: ${JSON.stringify(structure)}\nReturn lines (item, unit, qty, unit_price, total), the grand total and a one-paragraph basis (hours by phase).`,
        schema: PriceSchema,
        jsonSchema: z.toJSONSchema(PriceSchema),
        name: 'bid_price',
        feature: 'gov-contracts:price',
        maxTokens: 1200,
        temperature: 0.2,
      });
      const p = r.object;
      const sum = p.lines.reduce((a, l) => a + (Number(l.total) || 0), 0);
      if (p.total > 0) return { ...p, total: Math.round(sum > 0 ? sum : p.total), set_by: `ai:${r.provider}`, rate, currency };
    } catch (e) {
      console.error('price failed', sol.id, String(e?.message || e).slice(0, 200));
    }
  }
  const hours = Number(env.GOV_DEFAULT_HOURS || 160);
  return { lines: [{ item: structure[0].item, unit: structure[0].unit || 'lot', qty: 1, unit_price: hours * rate, total: hours * rate }], total: hours * rate, basis: `${hours} hours at ${formatMoney(rate, currency)}/hour (default estimate; no model answer).`, set_by: 'default', rate, currency };
}

/* -------------------------------------------------------------- final text -- */

const money = (n, currency = 'USD') => formatMoney(n, currency || 'USD');

/**
 * Text that must never reach a buyer: the 0.2.0 template's instructions,
 * signature placeholders and the internal "Prepared by" line. Instructions
 * become the brand's real cover letter and summary. Also run on submissions
 * stored before this existed, when their PDF is rendered.
 */
export function cleanForBuyer(md, sol = {}, b = brand()) {
  const sign = [b.contact_name, `${b.contact_title ? `${b.contact_title}, ` : ''}${b.name}`].filter(Boolean).join('\n');
  return String(md || '')
    .split('\n')
    .filter((l) => !/^\s*[-*]\s*Prepared by:/i.test(l))
    .join('\n')
    .replace(/^[ \t]*(?:\[TO WRITE\]\s*)?Letter to .*: who we are, why we fit, point of contact\.[ \t]*$/m, templateCoverLetter(sol, b))
    .replace(/^[ \t]*(?:\[TO WRITE\]\s*)?Two or three sentences: the buyer's problem, our approach, why us\.[ \t]*$/m, templateSummary(sol, b))
    .replace(/^[ \t]*(?:\[TO WRITE\]\s*)?Respond to each requirement in the solicitation, in its own order and wording\.[ \t]*$/m, '')
    .replace(/\[\s*NAME\s*,\s*TITLE\s*\]/gi, sign)
    .replace(/\[\s*NAME\s*\]/gi, b.contact_name || '')
    .replace(/\[\s*TITLE\s*\]/gi, b.contact_title || '')
    // Internal notes that are for the operator, not the buyer.
    .replace(/^##\s+Required forms checklist\s*\n+(?:[-*]\s*\[ \]\s*Open the solicitation documents[^\n]*\n?)+/m, '')
    .replace(/^[-*]\s*\[ \]\s*Open the solicitation documents and list every required form[^\n]*\n?/gm, '')
    .replace(/\s*\((?:default estimate; )?no model answer\)/gi, '')
    .replace(/\s*\(default estimate\)/gi, '')
    // Compliance rows whose response was a placeholder point at the approach.
    .replace(/^(\|[^|\n]+\|)\s*\|([^|\n]*)\|\s*$/gm, (row, req, sec) => (/^\|\s*(Requirement|:?-+:?)\s*\|$/.test(req) ? row : `${req} See Technical approach |${sec}|`))
    .replace(/\n{3,}/g, '\n\n');
}

/** The submitted text: no draft banner, placeholders resolved or removed, prices filled in. */
export function finalMarkdown(sol, proposal, price, profile) {
  let md = cleanForBuyer(proposal.markdown, sol)
    .split('\n').filter((l) => !l.includes(DRAFT_BANNER) && !/^>\s*DRAFT/.test(l)).join('\n')
    .replace(/^# Proposal draft: /m, '# Proposal: ')
    .replace(/\[TO (?:CONFIRM|WRITE)[^\]]*\]/g, '')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  const table = `## Price\n\n| Item | Unit | Qty | Unit price | Total |\n|---|---|---|---|---|\n${price.lines.map((l) => `| ${l.item} | ${l.unit} | ${l.qty} | ${money(l.unit_price, price.currency)} | ${money(l.total, price.currency)} |`).join('\n')}\n| **Total firm-fixed price** | | | | **${money(price.total, price.currency)}** |\n\n${price.basis}`;
  const at = md.search(/^## (Pricing|Price)\b.*$/m);
  if (at >= 0) {
    const rest = md.slice(at + 3);
    const next = rest.search(/^## /m);
    md = `${md.slice(0, at)}${table}\n\n${next >= 0 ? rest.slice(next) : ''}`;
  } else md = `${md.trim()}\n\n${table}\n`;
  const addr = profile.address || [profile.street, [profile.city, [profile.state, profile.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter((x) => x && !String(x).includes('{{')).join(', ');
  const who = [profile.legal_name, addr, profile.contact_name && `${profile.contact_name}${profile.contact_title ? `, ${profile.contact_title}` : ''}`, profile.contact_email, profile.phone, profile.uei && `UEI ${profile.uei}`]
    .filter((x) => x && !String(x).startsWith('{{')).join('\n');
  return cleanForBuyer(`${md.trim()}\n\n## Submitted by\n\n${who}\n\nSolicitation ${sol.number || sol.id}, ${sol.agency || ''}.\n`, sol);
}

/* --------------------------------------------------------------------- run -- */

/**
 * Start a submission. `auth` = { by: operator id/sub, at: ISO time }: the click.
 * Returns the submission row; the work runs in the background.
 */
export function startSubmission(solicitationId, auth, { price = null } = {}) {
  assertAuthorized('submit_proposal', auth);
  const sol = getSolicitation(solicitationId);
  if (!sol) throw Object.assign(new Error('no such solicitation'), { code: 'not_found' });
  const prev = latestSubmission(solicitationId);
  if (prev && ACTIVE.includes(prev.status) && running.has(prev.id)) return prev;
  if (prev?.status === 'submitted') throw Object.assign(new Error(`already submitted (confirmation ${prev.confirmation || 'recorded'})`), { code: 'already_submitted' });
  const manual = Number(price) > 0 ? { total: Number(price), lines: [{ item: 'Total firm-fixed price', unit: 'lot', qty: 1, unit_price: Number(price), total: Number(price) }], basis: 'Price set by the operator.', set_by: 'operator', currency: currencyFor(sol) } : null;
  const sub = createSubmission({ solicitation_id: solicitationId, authorized_by: auth.by, price: manual });
  launch(sub.id);
  return getSubmission(sub.id);
}

/** Run a submission in the background (one at a time per id). */
function launch(id, opts) {
  if (running.has(id)) return;
  const p = runSubmission(id, opts).catch((e) => {
    setSubmission(id, { status: 'failed', error: String(e?.message || e).slice(0, 500) });
    logSubmission(id, { stage: 'error', result: String(e?.message || e).slice(0, 300) });
  }).finally(() => running.delete(id));
  running.set(id, p);
}

export const MAX_RESUMES = 3;

/**
 * On boot: runs a restart (a deploy) cut off carry on instead of failing. What
 * they finished is saved (proposal, price, final text, registrations), so they
 * pick up from there in a fresh browser; the old browser is released. A run
 * resumed MAX_RESUMES times fails, so a run that crashes the app cannot loop.
 */
export function resumeInterruptedSubmissions({ start = launch } = {}) {
  const out = { resumed: [], failed: [] };
  for (const b of listSubmissions({ limit: 200 }).filter((x) => ACTIVE.includes(x.status))) {
    const full = getSubmission(b.id);
    const resumes = (full.log || []).filter((e) => e.stage === 'resumed').length;
    if (full.rental_id) stopBrowser(full.rental_id).catch(() => {});
    if (resumes >= MAX_RESUMES) {
      setSubmission(b.id, { status: 'failed', error: `interrupted by restarts ${resumes + 1} times; click Submit again` });
      out.failed.push(b.id);
      continue;
    }
    logSubmission(b.id, { stage: 'resumed', result: `the app restarted (a deploy); resuming from ${full.status} (${resumes + 1} of ${MAX_RESUMES})` });
    setSubmission(b.id, { status: 'queued', rental_id: null, watch_url: null, takeover_url: null, human_reason: null });
    start(b.id);
    out.resumed.push(b.id);
  }
  return out;
}

export const isRunning = (id) => running.has(id);

/** A person finished the step the agent asked for (or typed an answer). */
export function resumeSubmission(id, reply = '') {
  const s = getSubmission(id);
  if (!s || s.status !== 'waiting_human') return s;
  return setSubmission(id, { human_reply: String(reply || 'done').slice(0, 1000), status: 'submitting' });
}

export function cancelSubmission(id) {
  const s = getSubmission(id);
  if (!s || !ACTIVE.includes(s.status)) return s;
  return setSubmission(id, { status: 'cancelled', error: 'cancelled by an operator' });
}

/** Wait for resumeSubmission/cancelSubmission (polls the row; survives nothing else). */
async function waitForHuman(id, reason, url, { maxMs } = {}) {
  const sol = getSolicitation(getSubmission(id).solicitation_id);
  const prevStatus = getSubmission(id).status;
  setSubmission(id, { status: 'waiting_human', human_reason: reason, human_reply: null });
  const sub = getSubmission(id);
  const card = queueIntervention({
    key: `browser_handoff:${id}:${Date.now()}`,
    kind: 'browser_handoff',
    solicitation_id: sol.id,
    title: `The agent needs you in the browser: ${sol.title}`,
    body: `${reason}\n\nPage: ${url}\n\n1. Open (takes over the agent's live c0mpute browser).\n2. Do the step.\n3. Continue on the submission page (/submissions/${id}); add a note if the agent needs to know something (a code, an answer).`,
    open_url: sub.takeover_url,
    priority: 95,
    due_at: sol.due_at,
  });
  // Autopilot: nobody is watching the run, so push a notification with the take-over link.
  if (isAutopilotAuth(sub.authorized_by)) {
    const cfg = getAutopilot();
    if (cfg.notify) await notify(`Autopilot needs you in the browser: ${sol.title}\n${reason}`, { url: sub.takeover_url || `${SITE_URL}/submissions/${id}` }).catch(() => {});
  }
  const end = Date.now() + (maxMs ?? Number(process.env.HANDOFF_WAIT_MS || 45 * 60_000));
  while (Date.now() < end) {
    await sleep(4000);
    const s = getSubmission(id);
    if (s.status === 'cancelled') throw new Error('cancelled by an operator');
    if (s.status !== 'waiting_human') {
      resolveIntervention(card.id, { status: 'done', note: s.human_reply || 'continued', by: s.authorized_by });
      setSubmission(id, { status: prevStatus === 'waiting_human' ? 'submitting' : prevStatus, human_reason: null });
      return s.human_reply || 'done';
    }
  }
  resolveIntervention(card.id, { status: 'dismissed', note: 'timed out', by: 'agent' });
  throw new Error(`nobody finished "${reason}" in time; click Submit again when ready`);
}

/** Run a submission as the organization its bid belongs to. */
export function runSubmission(id, opts) {
  const sub = getSubmission(id);
  const sol = sub ? getSolicitation(sub.solicitation_id) : null;
  return withOrg(sol?.org_id, () => runSubmissionAs(id, opts));
}

async function runSubmissionAs(id, { ai = makeAi({ ...process.env, C0MPUTE_TIMEOUT_MS: process.env.AGENT_C0MPUTE_TIMEOUT_MS || '20000' }) } = {}) {
  const log = (stage, result, extra = {}) => logSubmission(id, { stage, result, ...extra });
  const stage = (status) => setSubmission(id, { status });
  const cancelled = () => getSubmission(id)?.status === 'cancelled';
  let sub = getSubmission(id);
  const sol = getSolicitation(sub.solicitation_id);
  if (!ai) throw new Error('no AI provider configured (C0MPUTE_API_KEY or ANTHROPIC_API_KEY)');
  if (!browserConfigured()) throw new Error('C0MPUTE_ACCOUNT_KEY is not set, so no c0mpute browser can be rented');

  // 1. A proposal.
  let proposal = latestProposal(sol.id);
  if (!proposal) {
    stage('drafting');
    log('draft', 'no proposal yet: drafting (c0mpute first, Claude fallback)');
    const t = Date.now();
    await draftOne(sol, { ai });
    log('draft', `drafted in ${Math.round((Date.now() - t) / 1000)} s`);
    proposal = latestProposal(sol.id);
    if (!proposal) throw new Error('drafting produced no proposal');
  }
  setSubmission(id, { proposal_id: proposal.id });
  if (cancelled()) return;

  // 2. Price.
  let price = sub.price;
  if (!price) {
    stage('pricing');
    log('price', `pricing the bid at $${process.env.GOV_RATE_USD_HOUR || 150}/h (c0mpute first, Claude fallback)`);
    price = await priceProposal(sol, proposal, { ai });
    setSubmission(id, { price });
  }
  log('price', `${money(price.total, price.currency)} (${price.set_by})`);

  // 2a. Autopilot price ceiling. A standing authorization never commits to a bid
  // the agents would price above the operator's ceiling: that stays a deliberate
  // human call. (A price the operator set by hand is already their decision.)
  if (isAutopilotAuth(sub.authorized_by) && price.set_by !== 'operator') {
    const cfg = getAutopilot();
    const usdTotal = price.currency && price.currency !== 'USD' ? Math.round(Number(price.total) / (fxRate(price.currency) || 1)) : Number(price.total);
    if (cfg.max_price_usd != null && usdTotal > cfg.max_price_usd) {
      const ceiling = money(cfg.max_price_usd, 'USD');
      const priced = money(price.total, price.currency);
      log('price', `Autopilot stopped: priced ${priced} (~$${usdTotal.toLocaleString('en-US')}), above your ceiling of ${ceiling}. Left for a manual decision.`);
      queueIntervention({
        key: `autopilot_over_ceiling:${sol.id}`,
        kind: 'submit_proposal',
        solicitation_id: sol.id,
        proposal_id: proposal.id,
        title: `Autopilot stopped — over your price ceiling: ${sol.title}`,
        body: `The agents priced this bid at ${priced} (~$${usdTotal.toLocaleString('en-US')}), above your Autopilot ceiling of ${ceiling}. Autopilot does not submit above the ceiling. Review the draft and, if you want to bid, submit it from the solicitation page (/s/${encodeURIComponent(sol.id)}) or raise the ceiling in Autopilot settings.`,
        open_url: `${SITE_URL}/s/${encodeURIComponent(sol.id)}`,
        priority: 90,
        due_at: sol.due_at,
      });
      if (cfg.notify) await notify(`Autopilot stopped — ${sol.title} priced ${priced}, over your ${ceiling} ceiling. Review and submit by hand if you want it.`, { url: `${SITE_URL}/s/${encodeURIComponent(sol.id)}` }).catch(() => {});
      setSubmission(id, { status: 'cancelled', error: `Autopilot: priced ${priced} above the ${ceiling} ceiling; review and submit manually.`, human_reason: null });
      return getSubmission(id);
    }
  }

  // 3. The text and PDF that go out.
  const { profile, secrets: companySecrets, raw: company } = companyProfile();
  const orgId = currentOrg().id;
  // The document carries the real contact block (minus tax and bank numbers); prompts get `profile`.
  const md = finalMarkdown(sol, proposal, price, Object.fromEntries(Object.entries(company).filter(([k]) => !['ein', 'tin', 'ssn', 'dob', 'bank_routing', 'bank_account', 'bank_name'].includes(k))));
  setSubmission(id, { final_markdown: md });
  log('document', `final proposal ready (${md.length.toLocaleString('en-US')} characters, PDF attached)`);
  const slug = String(sol.number || sol.id).replace(/[^\w.-]+/g, '-').slice(0, 60);
  const files = {
    proposal_pdf: { name: `${(profile.legal_name || 'proposal').replace(/[^\w]+/g, '-')}-proposal-${slug}.pdf`, mime: 'application/pdf', base64: markdownToPdf(md, { title: `Proposal: ${sol.title}` }).toString('base64') },
    proposal_txt: { name: `proposal-${slug}.txt`, mime: 'text/plain', base64: Buffer.from(md).toString('base64') },
  };
  if (cancelled()) return;

  // 4. A c0mpute browser.
  stage('browser');
  log('browser', 'renting a c0mpute browser (usually 20-60 s)');
  const rental = await rentBrowser({ minutes: Number(process.env.SUBMIT_BROWSER_MINUTES || 180) });
  setSubmission(id, { rental_id: rental.id, watch_url: rental.browser.view_link, takeover_url: rental.browser.link });
  log('browser', `c0mpute browser ${rental.id} running`);
  let page;
  try {
    page = await connect(rental);
    // A screenshot after every step: the submission page shows the browser as the agent sees it.
    let shooting = false;
    const snap = () => {
      if (shooting || !page?.alive) return;
      shooting = true;
      screenshot(page).then((b64) => setSubmission(id, { shot: b64 })).catch(() => {}).finally(() => { shooting = false; });
    };
    snap();
    const hooks = {
      onStep: (s) => { log(getSubmission(id).status, s.result, { action: s.action, i: s.i, url: s.url, thought: s.thought, model: s.model }); snap(); },
      onHuman: async (reason, url) => {
        const said = await waitForHuman(id, reason, url);
        // An answer given once is kept on the org, so the next run does not ask again.
        if (!/^The agent (has taken|is going in circles)/.test(reason)) { try { if (rememberAnswer(orgId, reason, said)) log('profile', 'saved that answer to the organization profile'); } catch (e) { console.error('remember answer', String(e?.message || e).slice(0, 200)); } }
        return said;
      },
    };

    // 5. Vendor registration where we are not registered yet.
    for (const portal of vendorPortals(sol)) {
      if (cancelled()) return;
      if (portal.key.startsWith('buyer:') || !portal.url) continue; // done inside the submit step
      const reg = getRegistration(portal.key);
      if (reg && ['registered', 'pending'].includes(reg.status)) { log('register', `${portal.name}: already ${reg.status}${reg.vendor_id ? ` (${reg.vendor_id})` : ''}`); continue; }
      stage('registering');
      log('register', `registering on ${portal.name}`);
      const r = await runAgent({
        page, ai, startUrl: portal.url, profile, files,
        secrets: { ...companySecrets, ...portalSecrets(portal.key) },
        goal: `Register ${profile.legal_name} as a vendor on ${portal.name}. Guidance: ${portal.steps.join(' ')} If an account already exists, sign in with {{portal.username}} / {{portal.password}}; when creating one use the contact email and {{portal.new_password}}. Finish when the registration is submitted or active and you can read the vendor number / UEI / supplier ID (put it in confirmation). Registrations that take days to activate count as done once submitted.`,
        hooks,
      });
      if (!r.ok) throw new Error(`registration on ${portal.name} failed: ${r.reason}`);
      setRegistration(portal.key, { status: /pending|review|activat|business days/i.test(r.note || '') ? 'pending' : 'registered', vendor_id: r.confirmation, note: r.note, submission_id: id });
      const card = listInterventions({ status: 'open', kind: 'register_vendor' }).find((i) => i.key === `register_vendor:${portal.key}`);
      if (card) resolveIntervention(card.id, { status: 'done', note: `Registered by agents${r.confirmation ? `: ${r.confirmation}` : ''}`, by: sub.authorized_by });
    }
    if (cancelled()) return;

    // 6. Submit.
    stage('submitting');
    const portal = vendorPortals(sol)[0];
    const docs = documentsFor(sol.id, { withText: false }).map((d) => d.url).filter(Boolean).slice(0, 5);
    // A bid from an email digest has no link: start from a web search for the buyer's own bid page.
    const startUrl = sol.url || portal?.url || `https://html.duckduckgo.com/html/?q=${encodeURIComponent(`${sol.agency || ''} ${sol.title} ${sol.number || ''} RFP bid`.trim())}`;
    if (!sol.url) log('submitting', `no official link for this bid: searching for ${sol.agency || 'the buyer'}'s bid page`);
    let r = await runAgent({
      page, ai, startUrl, profile, files,
      secrets: { ...companySecrets, ...portalSecrets(portal?.key || '*') },
      goal: `Submit ${profile.legal_name}'s bid for "${sol.title}" (solicitation ${sol.number || 'n/a'}, ${sol.agency || 'the buyer'}, due ${sol.due_at || 'n/a'}). ${sol.url ? '' : 'You start on web search results: find the buyer\'s OFFICIAL page for this exact solicitation (the city/agency website or its bid portal such as PlanetBids, OpenGov, Bonfire, BidNet, DemandStar), never a third-party aggregator. '}Follow the buyer's submission instructions on the solicitation page. If the buyer uses a portal (PlanetBids, OpenGov, Bonfire, BidNet, Periscope, the county/state portal), sign in or register there (username {{portal.username}}, password {{portal.password}}, new accounts {{portal.new_password}}) and submit electronically: upload proposal_pdf as the proposal/technical response, enter the total price ${price.total} (${price.currency || 'USD'}) wherever a bid amount is asked, acknowledge addenda, and accept the standard terms and certifications. Answer questionnaire items from the profile only. If proposals are submitted by email, use the email action with the exact address and subject line from the instructions. If submission is ONLY by mail or hand delivery, stop with fail and say how it must be sent. Documents: ${docs.join(' ') || 'none'}. Finish with done and the confirmation or tracking number.`,
      hooks,
    });
    setSubmission(id, { shot: r.shot || null });
    // Email-only buyers: send the bid from the company mailbox to the address the agent read.
    if (!r.ok && r.email && mailerConfigured()) {
      const subject = r.email.subject || `Proposal: ${sol.title}${sol.number ? ` (${sol.number})` : ''} - ${profile.legal_name}`;
      const contact = [company.contact_name, company.contact_title].filter(Boolean).join(', ');
      const text = [
        'Hello,',
        '',
        `Please find attached ${profile.legal_name}'s proposal in response to "${sol.title}"${sol.number ? ` (${sol.number})` : ''}.`,
        `Total firm-fixed price: ${money(price.total, price.currency)}.`,
        '',
        'Please confirm receipt. We are happy to answer any questions.',
        '',
        'Thank you,',
        contact || profile.legal_name,
        profile.legal_name,
        [company.contact_email, company.phone].filter(Boolean).join(' | '),
      ].join('\n');
      stage('submitting');
      log('email', `sending the proposal by email to ${r.email.to} (subject "${subject}")`);
      const sent = await sendBidEmail({ to: r.email.to, subject, text, attachments: [files.proposal_pdf] });
      if (sent.rejected.length) throw new Error(`the mail server rejected ${sent.rejected.join(', ')}`);
      log('email', `sent to ${sent.accepted.join(', ')} (message ${sent.messageId})`);
      r = { ...r, ok: true, confirmation: `Emailed to ${r.email.to} ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC (message ${sent.messageId})`, note: `Subject: ${subject}` };
    }
    if (!r.ok) {
      const byEmail = /e-?mail|mail|hand deliver|in person/i.test(r.reason || '');
      if (byEmail) {
        queueIntervention({
          key: `send_by_email:${sol.id}`,
          kind: 'submit_proposal',
          solicitation_id: sol.id,
          proposal_id: proposal.id,
          title: `Send by email (portal not used): ${sol.title}`,
          body: `The agent found that this bid is not submitted through a portal:\n\n${r.reason}\n\nThe final proposal (priced ${money(price.total, price.currency)}) is below and as a PDF on the submission page (/submissions/${id}). Send it as instructed, then mark done with the time sent.`,
          open_url: sol.url,
          copy_text: md,
          priority: 99,
          due_at: sol.due_at,
        });
      }
      throw new Error(r.reason || 'the agent could not submit');
    }

    // 7. Record it.
    setSubmission(id, { status: 'submitted', confirmation: r.confirmation || '(see screenshot)', human_reason: null });
    setProposalStatus(proposal.id, 'submitted');
    log('submitted', `confirmation ${r.confirmation || 'n/a'}: ${r.note || ''}`.slice(0, 300));
    for (const kind of ['submit_proposal', 'set_price', 'sign_or_certify']) {
      const card = listInterventions({ status: 'open', kind }).find((i) => i.solicitation_id === sol.id);
      if (card) resolveIntervention(card.id, { status: 'done', note: `Submitted by agents on the operator's ${isAutopilotAuth(sub.authorized_by) ? 'standing authorization (Autopilot)' : 'click'}. Confirmation ${r.confirmation || 'n/a'}, price ${money(price.total, price.currency)}.`, by: sub.authorized_by });
    }
    return getSubmission(id);
  } finally {
    page?.close();
    await stopBrowser(rental.id).catch((e) => console.error('stop browser', rental.id, e.message));
  }
}
