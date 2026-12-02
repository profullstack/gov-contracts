import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DIGEST, LA_CSV } from './fixtures.js';

process.env.DB_PATH = ':memory:';
process.env.GOV_OFFLINE = '1';
process.env.AI_DISABLED = '1';

const { prefilter, capResale, scoreFit, keywordFit } = await import('../src/fit.js');
const { draftProposal, formsInText, vendorPortals } = await import('../src/propose.js');
const { fromCsv } = await import('../src/sources/lacounty.js');
const { ingestDigest, store, scoreOne } = await import('../src/pipeline.js');
const S = await import('../src/store.js');
const { DRAFT_BANNER } = await import('../src/safety.js');

beforeEach(() => S._reset());

test('prefilter: whole words, title-led, negatives', () => {
  assert.ok(prefilter({ title: 'Case Management System (CMS) Solution' }) > 0);
  assert.equal(prefilter({ title: 'RFSQ - Airplane maintenance, engineering and repair services' }), 0);
  assert.equal(prefilter({ title: 'Supportive housing services', description: 'deposit it in the cloud workflow' }), 0, 'boilerplate in a long body does not count');
  assert.equal(prefilter({ title: 'Valve, safety relief' }), 0);
  assert.ok(prefilter({ title: 'Support services', naics: '541512' }) > 0, 'our NAICS code passes');
});

test('resale cap: license/renewal/maintenance buys are capped, service work is not', () => {
  assert.equal(capResale({ title: 'Imperva WAF & Services Renewal' }, { score: 85, verdict: 'bid' }).score, 45);
  assert.equal(capResale({ title: 'Imperva WAF & Services Renewal' }, { score: 85, verdict: 'bid' }).verdict, 'maybe');
  assert.equal(capResale({ title: 'Permit Management System Replacement And Crm Software Rfp' }, { score: 85 }).score, 85);
  assert.equal(capResale({ title: 'On-Call IT Services for EPL System Configuration' }, { score: 80 }).score, 80);
});

test('scoreFit uses the model, falls back to keywords when it fails or is absent', async () => {
  const sol = { title: 'Case management system', description: 'SaaS', prefilter: 7 };
  const ok = await scoreFit(sol, [], { ai: { generateObject: async () => ({ object: { score: 77.4, verdict: 'bid', summary: 's', why: [], risks: [], requirements: [], forms: [], vendor_registration: [], set_aside_ok: null }, provider: 'c0mpute', model: 'm' }) } });
  assert.equal(ok.score, 77);
  assert.equal(ok.method, 'ai');
  const bad = await scoreFit(sol, [], { ai: { generateObject: async () => { throw new Error('all down'); } } });
  assert.equal(bad.method, 'keywords');
  assert.match(bad.ai_error, /all down/);
  assert.deepEqual(await scoreFit(sol, []), keywordFit(sol));
});

test('digest ingest skips bids already read from a feed', async () => {
  store(fromCsv(LA_CSV));
  const r = await ingestDigest(DIGEST, { ai: null });
  assert.equal(r.seen, 4);
  assert.equal(r.already_in_feeds, 0);
  const again = await ingestDigest(DIGEST, { ai: null });
  assert.equal(again.new, 0);
  assert.equal(again.same, 4);
});

test('formsInText keeps only forms named in what was read', () => {
  const docs = [{ text: 'Submit the Certification of No Conflict of Interest and Form 1 Proposer Information.' }];
  const kept = formsInText([{ form: 'RFP-Form 4: Implementation and Training Plan' }, { form: 'Certification of No Conflict of Interest' }, { form: 'Form 1: Proposer Information' }], docs);
  assert.deepEqual(kept.map((f) => f.form), ['Certification of No Conflict of Interest', 'Form 1: Proposer Information']);
});

const fakeAi = {
  async generateObject({ name }) {
    const parts = {
      proposal_letter: { cover_letter: 'Dear County, ... [NAME, TITLE]', executive_summary: 'We build case systems.' },
      proposal_approach: { technical_approach: '### Requirement 1\nWe do it.', management_and_staffing: 'PM, two engineers', schedule: 'Weeks 1-4 after award' },
      proposal_compliance: {
        compliance_matrix: [{ requirement: 'SaaS', response: 'Yes', section: '3.1' }],
        forms_checklist: [{ form: 'Certification of No Conflict of Interest', action: 'certify', note: '' }, { form: 'Form 9: Invented Thing', action: 'sign', note: '' }],
        pricing_structure: [{ item: 'Implementation', unit: 'fixed fee' }, { item: 'Subscription', unit: 'per user per month' }],
        questions_for_buyer: ['Is on-site work required?'],
      },
    };
    return { object: parts[name], provider: 'c0mpute', model: 'test-4b' };
  },
};

test('draft: banner, blank prices, real forms only, and every human card queued (no auto-submit)', async () => {
  const [aps] = fromCsv(LA_CSV).filter((r) => r.ext_id === '50513');
  store([aps]);
  const id = 'lacounty:50513';
  S.saveDocument(id, { kind: 'notice', name: 'County listing', text: 'Bidders must complete the Certification of No Conflict of Interest.' });
  S.setSolicitation(id, { status: 'scored', fit_score: 88, fit: { score: 88, verdict: 'bid', summary: 'Strong fit', requirements: ['SaaS'], forms: [], method: 'ai' } });
  const r = await draftProposal(S.getSolicitation(id), S.documentsFor(id), { ai: fakeAi });
  assert.equal(r.method, 'ai');
  const p = S.getProposal(r.id);
  assert.equal(p.status, 'draft');
  assert.ok(p.markdown.includes(DRAFT_BANNER));
  assert.ok(p.markdown.includes('| Implementation | fixed fee | [SET BY A PERSON] |'));
  assert.ok(!/\$\s?\d/.test(p.markdown), 'no dollar figures in a draft');
  assert.ok(p.markdown.includes('Certification of No Conflict of Interest'));
  assert.ok(!p.markdown.includes('Invented Thing'));
  const kinds = S.listInterventions().map((i) => i.kind).sort();
  assert.deepEqual(kinds, ['register_vendor', 'set_price', 'sign_or_certify', 'submit_proposal']);
  const submit = S.listInterventions({ kind: 'submit_proposal' })[0];
  assert.equal(submit.copy_text, p.markdown);
  assert.match(submit.body, /Submit it yourself/);
  assert.equal(S.getSolicitation(id).status, 'drafted');
  // Re-draft: same cards (deduped), new version.
  const r2 = await draftProposal(S.getSolicitation(id), S.documentsFor(id), { ai: fakeAi });
  assert.equal(r2.version, 2);
  assert.equal(S.listInterventions().length, 4);
});

test('draft with no model: template, still queues the cards', async () => {
  const [aps] = fromCsv(LA_CSV).filter((r) => r.ext_id === '50513');
  store([aps]);
  const id = 'lacounty:50513';
  S.setSolicitation(id, { status: 'scored', fit_score: 70, fit: { summary: 'claims made by a model', forms: ['Form 7: Made Up'] } });
  const r = await draftProposal(S.getSolicitation(id), S.documentsFor(id), { ai: { generateObject: async () => { throw new Error('down'); } } });
  assert.equal(r.method, 'template');
  const md = S.getProposal(r.id).markdown;
  assert.ok(md.includes('[TO WRITE]'));
  assert.ok(!md.includes('claims made by a model'));
  assert.ok(!md.includes('Made Up'));
  assert.ok(S.listInterventions({ kind: 'submit_proposal' }).length === 1);
});

test('a vendor registration card is shared by every bid on the same portal', async () => {
  for (const r of fromCsv(LA_CSV)) store([r]);
  assert.equal(vendorPortals({ source: 'sam', level: 'federal' })[0].key, 'sam.gov');
  assert.equal(vendorPortals({ source: 'digest', level: 'state', region: 'CA' })[0].key, 'caleprocure');
});

test('scoreOne: a maybe (40-59) asks a person', async () => {
  store(fromCsv(LA_CSV));
  const id = 'lacounty:50513';
  S.setSolicitation(id, { status: 'read' });
  await scoreOne(S.getSolicitation(id), { ai: { generateObject: async () => ({ object: { score: 50, verdict: 'maybe', summary: 'unsure', why: [], risks: ['on-site'], requirements: [], forms: [], vendor_registration: [], set_aside_ok: null }, provider: 'c0mpute', model: 'm' }) } });
  const cards = S.listInterventions();
  assert.equal(cards.length, 1);
  assert.equal(cards[0].kind, 'decide_bid');
});
