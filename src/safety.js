/**
 * The line. Submitting a bid, registering a vendor account, accepting a
 * portal's certifications and setting a price are business commitments for
 * the bidder, so they only ever happen on an OPERATOR's authorization. That
 * authorization is EITHER a per-bid "Submit" click (or the operator API/MCP for
 * one solicitation), OR a standing authorization — Autopilot — an operator
 * turns on once, with guardrails: a fit floor, a price ceiling, which
 * organizations, and daily/concurrent caps. Both carry the same { by, at }
 * record, so every submission still names a real operator and time; Autopilot's
 * `by` is `autopilot:<operator>`. AI agents on a c0mpute browser then do the work.
 *
 * - The pipeline (ingest, read, score, draft) never starts a submission on its
 *   own. Autopilot, when an operator has turned it on, starts one for a bid that
 *   clears every guardrail; nothing else in the pipeline does.
 * - Every submission row records who authorized it and when.
 * - Autopilot never changes WHAT the agents do, the HUMAN_ONLY line below, or the
 *   price ceiling: a bid an agent would price above the operator's ceiling stops
 *   as a decision card, never auto-submitted.
 * - Agents hand the live browser to a person for CAPTCHAs, identity
 *   verification, 2FA/emailed codes, wet signatures and payment. In Autopilot the
 *   handoff also pushes a notification, so nobody has to be watching the run.
 * - Email-only bids go from the company mailbox when it is configured (mailer.js),
 *   else they become a card for a person; mail/hand-delivery is always a card.
 * - Secrets reach the browser only as typed values, never a model prompt.
 *
 * test/safety.test.js keeps these true.
 */

/** Commitments that need an operator's authorization (the one click). */
export const NEEDS_AUTHORIZATION = Object.freeze({
  submit_proposal: 'Submitting a proposal or bid to a government buyer',
  register_vendor: 'Registering or updating a vendor/supplier account on a procurement portal (SAM.gov UEI, Cal eProcure, PlanetBids, county portals)',
  sign_or_certify: 'Accepting a portal\'s representations, certifications or terms',
  set_price: 'Setting the price, rates or any number the bidder is bound by',
});

/** Steps only a person can do; agents stop and hand over the live browser. */
export const HUMAN_ONLY = Object.freeze({
  verify_identity: 'Identity proofing (Login.gov ID verification), CAPTCHAs, 2FA and emailed codes',
  wet_signature: 'Wet or notarized signatures',
  pay: 'Paying any fee',
  contact_agency: 'Emailing, calling or messaging an agency or contracting officer',
  decide_bid: 'Deciding which bids are worth drafting (a business decision)',
});

/** Hosts the ingest/read side may READ from. The browser agent is separate. */
export const READ_ONLY_HOSTS = Object.freeze([
  'sam.gov',
  'api.sam.gov',
  'falextracts.s3.amazonaws.com',
  'iae-fbo-attachments.s3.amazonaws.com',
  'camisvr.co.la.ca.us',
  'mcp.profullstack.com',
  'pit.world',
]);

export const PROPOSAL_STATES = ['draft', 'approved', 'submitted', 'submitted_by_human', 'declined'];

/** Every drafted proposal carries this banner; the submitted copy has it removed. */
export const DRAFT_BANNER =
  'DRAFT prepared by software for human review. Not submitted. Nothing here is a commitment, price or certification until an operator at the bidder authorizes the submission.';

/**
 * An authorization is { by, at } from an operator. Anything else throws, so
 * nothing can start a submission without a person's click behind it.
 */
export function assertAuthorized(action, auth) {
  if (Object.hasOwn(HUMAN_ONLY, action)) {
    const e = new Error(`${HUMAN_ONLY[action]} is a human step; agents hand the browser to a person for it.`);
    e.code = 'human_only';
    throw e;
  }
  if (!Object.hasOwn(NEEDS_AUTHORIZATION, action)) return;
  if (!auth || typeof auth.by !== 'string' || !auth.by || !auth.at || Number.isNaN(Date.parse(auth.at))) {
    const e = new Error(`${NEEDS_AUTHORIZATION[action]} needs an operator's authorization (the Submit click or Autopilot).`);
    e.code = 'not_authorized';
    throw e;
  }
}

/* --------------------------------------------------------------- Autopilot -- */

/**
 * Autopilot (a standing authorization). Off by default. An operator turns it on
 * once; the pipeline then submits a drafted bid that clears every guardrail,
 * with no per-bid click. The guardrails are the operator's business decision:
 *
 *  - min_fit: only bids the model scored at least this (0-100).
 *  - max_price_usd: a bid an agent would price ABOVE this is NOT auto-submitted;
 *    it becomes a decision card. null = no ceiling (not recommended). The ceiling
 *    keeps large commitments a deliberate human call.
 *  - require_url: only bids with an official solicitation link; email/mail-only
 *    bids always stay a human card (there is no mail transport).
 *  - orgs: which organizations Autopilot bids for (ids), or null for all.
 *  - max_per_day / max_concurrent: throttles, so a bad profile can't fan out.
 *  - notify: push a notification on a human handoff (CAPTCHA/ID/2FA/pay).
 */
export const AUTOPILOT_DEFAULTS = Object.freeze({
  enabled: false,
  authorized_by: null,
  authorized_at: null,
  min_fit: 70,
  max_price_usd: 50000,
  require_url: true,
  orgs: null,
  max_per_day: 10,
  max_concurrent: 2,
  notify: true,
});

const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

/** Clean a stored/posted Autopilot config into the shape the pipeline trusts. */
export function normalizeAutopilot(cfg = {}) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const maxPrice = c.max_price_usd == null || c.max_price_usd === '' ? null : Math.max(0, num(c.max_price_usd, AUTOPILOT_DEFAULTS.max_price_usd));
  return {
    enabled: c.enabled === true || /^(true|yes|on|1)$/i.test(String(c.enabled ?? '')),
    authorized_by: c.authorized_by ? String(c.authorized_by).slice(0, 200) : null,
    authorized_at: c.authorized_at && !Number.isNaN(Date.parse(c.authorized_at)) ? c.authorized_at : null,
    min_fit: Math.min(100, Math.max(0, num(c.min_fit, AUTOPILOT_DEFAULTS.min_fit))),
    max_price_usd: maxPrice,
    require_url: c.require_url == null ? AUTOPILOT_DEFAULTS.require_url : (c.require_url === true || /^(true|yes|on|1)$/i.test(String(c.require_url))),
    orgs: Array.isArray(c.orgs) && c.orgs.length ? c.orgs.map((x) => String(x)).slice(0, 25) : null,
    max_per_day: Math.max(1, Math.min(100, num(c.max_per_day, AUTOPILOT_DEFAULTS.max_per_day))),
    max_concurrent: Math.max(1, Math.min(10, num(c.max_concurrent, AUTOPILOT_DEFAULTS.max_concurrent))),
    notify: c.notify == null ? AUTOPILOT_DEFAULTS.notify : (c.notify === true || /^(true|yes|on|1)$/i.test(String(c.notify))),
  };
}

/** The { by, at } a standing authorization submits under. Throws if not authorized. */
export function standingAuthorization(cfg) {
  const c = normalizeAutopilot(cfg);
  if (!c.enabled) { const e = new Error('Autopilot is off.'); e.code = 'autopilot_off'; throw e; }
  if (!c.authorized_by) { const e = new Error('Autopilot has no authorizing operator on record.'); e.code = 'not_authorized'; throw e; }
  return { by: `autopilot:${c.authorized_by}`, at: c.authorized_at || new Date().toISOString() };
}

/** True when a submission was started by Autopilot (its `authorized_by`). */
export const isAutopilotAuth = (by) => typeof by === 'string' && by.startsWith('autopilot:');
