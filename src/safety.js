/**
 * The hard line. gov-contracts automates everything UP TO the submit button and
 * stops there. Submitting a bid, registering a vendor account, signing or
 * certifying a form, setting a price and writing to an agency are legal and
 * business commitments for the bidder, so they are only ever intervention
 * cards a person works by hand.
 *
 * There is deliberately no code here (or anywhere in this package) that can do
 * any of those things: no mail transport, no form posting to an agency, no
 * portal login. test/safety.test.js scans the source to keep it that way.
 */

/** Actions the system must never take on its own. Each one maps to a card kind. */
export const HUMAN_ONLY = Object.freeze({
  submit_proposal: 'Submitting a proposal or bid to a government buyer',
  register_vendor: 'Registering or updating a vendor/supplier account on a procurement portal (SAM.gov UEI, Cal eProcure, PlanetBids, county portals)',
  sign_or_certify: 'Signing, notarizing or certifying any form, representation or affidavit',
  set_price: 'Setting the price, rates or any number the bidder is bound by',
  contact_agency: 'Emailing, calling or messaging an agency, a contracting officer or any third party',
  decide_bid: 'Deciding to bid (a business decision)',
});

/** Hosts the system may READ from. Nothing is ever written to them. */
export const READ_ONLY_HOSTS = Object.freeze([
  'sam.gov',
  'api.sam.gov',
  'falextracts.s3.amazonaws.com',
  'iae-fbo-attachments.s3.amazonaws.com',
  'camisvr.co.la.ca.us',
  'mcp.profullstack.com',
  'pit.world',
]);

/** Proposal states. `submitted` is only ever set by a person marking a card done. */
export const PROPOSAL_STATES = ['draft', 'approved', 'submitted_by_human', 'declined'];

/** Every drafted proposal carries this banner until a person approves it. */
export const DRAFT_BANNER =
  'DRAFT prepared by software for human review. Not submitted. Nothing here is a commitment, price or certification until a person at the bidder reviews, completes and submits it themselves.';

/** Refuse anything that looks like an attempt to automate a human-only step. */
export function assertHumanOnly(action) {
  if (Object.hasOwn(HUMAN_ONLY, action)) {
    const e = new Error(`${HUMAN_ONLY[action]} is a human step. gov-contracts queues it as an intervention card and never does it itself.`);
    e.code = 'human_only';
    throw e;
  }
}
