/**
 * The line. Submitting a bid, registering a vendor account, accepting a
 * portal's certifications and setting a price are business commitments for
 * the bidder, so they only ever happen after an OPERATOR clicks "Submit"
 * (or calls the operator API/MCP) for that one solicitation. The click is the
 * authorization; AI agents on a c0mpute browser then do the work.
 *
 * - The pipeline (ingest, read, score, draft) never starts a submission.
 * - Every submission row records who authorized it and when.
 * - Agents hand the live browser to a person for CAPTCHAs, identity
 *   verification, 2FA/emailed codes, wet signatures and payment.
 * - No mail transport: bids that must be emailed become a card for a person.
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
    const e = new Error(`${NEEDS_AUTHORIZATION[action]} needs an operator's authorization (the Submit click).`);
    e.code = 'not_authorized';
    throw e;
  }
}
