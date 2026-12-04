import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('Victoria (AU) open-tender list page parses; verdict AUSFTA; Victorian portal', async () => {
  const au = await import('../src/sources/austates.js');
  const { vendorPortals: portals } = await import('../src/propose.js');
  const { currencyFor: cur } = await import('../src/sources/intl.js');
  const html = readFileSync(new URL('./fixtures-html/vic-open.html', import.meta.url), 'utf8');
  const rows = au.fromListHtml(html, 'vic');
  assert.ok(rows.length >= 1);
  const r = rows[0];
  assert.equal(r.title, 'Clinical Advisory Services Register');
  assert.match(r.due_at, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(r.number && !/\s/.test(r.number), r.number);
  assert.match(r.agency, /\(Victoria\)$/);
  assert.match(r.url, /^https:\/\/www\.tenders\.vic\.gov\.au\/tender\/view\?id=\d+$/);
  assert.equal(r.set_aside, 'Open to US suppliers (AUSFTA)');
  assert.equal(au.auDate('Fri, 01 March 2030 2:00 pm'), '2030-03-01');
  assert.equal(portals({ level: 'national', region: 'AU' })[0].key, 'au.vic');
  assert.equal(cur(r), 'AUD');
});

process.env.DB_PATH = ':memory:';
process.env.GOV_OFFLINE = '1';

const { crossBorder, currencyFor, formatMoney } = await import('../src/sources/intl.js');
const uk = await import('../src/sources/uk.js');
const ca = await import('../src/sources/canadabuys.js');
const ted = await import('../src/sources/ted.js');
const { vendorPortals } = await import('../src/propose.js');
const { priceProposal } = await import('../src/submit.js');
const { ADAPTERS } = await import('../src/sources/index.js');

const future = new Date(Date.now() + 20 * 86400_000).toISOString();
const past = new Date(Date.now() - 2 * 86400_000).toISOString();

test('cross-border verdicts for a US supplier', () => {
  assert.equal(crossBorder({ country: 'GB', gpa: true }).ok, 'yes');
  assert.equal(crossBorder({ country: 'GB', ukOnly: true }).ok, 'check');
  assert.equal(crossBorder({ country: 'GB', sme: true }).ok, 'likely');
  assert.equal(crossBorder({ country: 'CA', agreements: ['World Trade Organization Agreement on Government Procurement (WTO GPA)', 'Canadian Free Trade Agreement (CFTA)'] }).ok, 'yes');
  const dom = crossBorder({ country: 'CA', agreements: ['Canadian Free Trade Agreement (CFTA)'] });
  assert.equal(dom.ok, 'check');
  assert.match(dom.pill, /Canadian suppliers/);
  assert.equal(crossBorder({ country: 'IE' }).ok, 'yes');
});

test('UK OCDS releases: open software tender kept with GPA verdict; closed dropped', () => {
  const rel = {
    id: '114856-2026', ocid: 'ocds-h6vhtk-07ca9d',
    parties: [{ name: 'Dundee City Council', roles: ['buyer'], contactPoint: { email: 'buy@dundee.gov.uk' } }],
    tender: { title: 'Case management software platform', description: '<p>Cloud case management software and integration.</p>', status: 'active', tenderPeriod: { endDate: future }, value: { amount: 250000, currency: 'GBP' }, coveredBy: ['GPA'], classification: { id: '72000000', description: 'IT services' } },
  };
  const s = uk.fromRelease(rel, 'ukfts');
  assert.equal(s.region, 'GB');
  assert.equal(s.level, 'national');
  assert.equal(s.set_aside, 'Open to US suppliers (GPA)');
  assert.match(s.description, /Estimated value: GBP 250,000/);
  assert.equal(s.url, 'https://www.find-tender.service.gov.uk/Notice/114856-2026');
  assert.equal(currencyFor(s), 'GBP');
  assert.equal(uk.fromRelease({ ...rel, tender: { ...rel.tender, tenderPeriod: { endDate: past } } }, 'ukfts'), null);
  const cf = uk.fromRelease({ ...rel, id: 'abc-123', tender: { ...rel.tender, coveredBy: undefined, suitability: { sme: true }, documents: [{ url: 'https://www.contractsfinder.service.gov.uk/Notice/abc' }] } }, 'ukcf');
  assert.equal(cf.url, 'https://www.contractsfinder.service.gov.uk/Notice/abc');
  assert.equal(cf.set_aside, 'Open to any supplier');
});

test('CanadaBuys CSV: trade agreements decide the verdict; missing link becomes a search', () => {
  const head = ['title-titre-eng', 'referenceNumber-numeroReference', 'solicitationNumber-numeroSollicitation', 'publicationDate-datePublication', 'tenderClosingDate-appelOffresDateCloture', 'tenderStatus-appelOffresStatut-eng', 'tradeAgreements-accordsCommerciaux-eng', 'contractingEntityName-nomEntitContractante-eng', 'noticeURL-URLavis-eng', 'tenderDescription-descriptionAppelOffres-eng'];
  const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const csv = [head, ['Data platform software', 'PW-1', 'W0046-26-0028/B', '2026-11-30', future.slice(0, 19), 'Open', '*World Trade Organization Agreement on Government Procurement (WTO GPA)\n*Canadian Free Trade Agreement (CFTA)', 'DND', '', 'Build a data platform.'],
    ['Snow removal', 'PW-2', 'S-2', '2026-11-30', future.slice(0, 19), 'Open', '*Canadian Free Trade Agreement (CFTA)', 'PSPC', 'https://www.merx.com/x', 'Snow.'],
    ['Old', 'PW-3', 'S-3', '2026-10-01', past.slice(0, 19), 'Open', '', 'X', '', '']].map((r) => r.map(q).join(',')).join('\n');
  const rows = ca.fromCsv(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].set_aside, 'Open to US suppliers (GPA)');
  assert.match(rows[0].url, /search_filter=W0046-26-0028%2FB/);
  assert.equal(rows[0].region, 'CA');
  assert.match(rows[1].set_aside, /Canadian suppliers/);
  assert.equal(rows[1].url, 'https://www.merx.com/x');
});

test('TED Irish notice: deadline, value, EU/GPA verdict', () => {
  const s = ted.fromNotice({ 'publication-number': '807354-2026', 'notice-title': { eng: 'Ireland – Software development services' }, 'buyer-name': { eng: ['Health Service Executive_12'] }, 'deadline-receipt-tender-date-lot': [`${future.slice(0, 10)}Z`], 'description-proc': { eng: 'Software.' }, 'estimated-value-proc': '885000', links: { html: { ENG: 'https://ted.europa.eu/en/notice/-/detail/807354-2026' } } });
  assert.equal(s.title, 'Software development services');
  assert.equal(s.agency, 'Health Service Executive');
  assert.equal(s.due_at, future.slice(0, 10));
  assert.match(s.description, /EUR 885,000/);
  assert.equal(currencyFor(s), 'EUR');
  assert.equal(ted.fromNotice({ 'publication-number': '1-2026', 'notice-title': { eng: 'x' }, 'deadline-receipt-tender-date-lot': [past.slice(0, 10)] }), null);
});

test('portals and pricing abroad: country registration, local currency', async () => {
  assert.equal(vendorPortals({ level: 'national', region: 'GB' })[0].key, 'uk.cdp');
  assert.equal(vendorPortals({ level: 'national', region: 'CA' })[0].key, 'ca.canadabuys');
  assert.equal(vendorPortals({ level: 'national', region: 'IE' })[0].key, 'ie.etenders');
  assert.equal(vendorPortals({ level: 'state', region: 'CA' })[0].key, 'caleprocure'); // California is still California
  const p = await priceProposal({ title: 't', region: 'GB', description: '' }, { body: {} }, { ai: null, env: { GOV_RATE_USD_HOUR: '100', GOV_DEFAULT_HOURS: '10', FX_GBP: '0.8' } });
  assert.equal(p.currency, 'GBP');
  assert.equal(p.total, 800);
  assert.equal(formatMoney(800, 'GBP'), 'GBP 800');
  for (const k of ['ukcf', 'ukfts', 'canadabuys', 'ted']) assert.ok(ADAPTERS[k]?.scheduled, k);
});

test('a restart resumes interrupted runs (capped), instead of failing them', async () => {
  const S = await import('../src/store.js');
  const { resumeInterruptedSubmissions, MAX_RESUMES } = await import('../src/submit.js');
  S.upsertSolicitation({ source: 't', ext_id: 'r1', title: 'Resume me', prefilter: 5 });
  const a = S.createSubmission({ solicitation_id: 't:r1', authorized_by: 'sub-1' });
  S.setSubmission(a.id, { status: 'submitting', human_reason: 'x' });
  const b = S.createSubmission({ solicitation_id: 't:r1', authorized_by: 'sub-1' });
  S.setSubmission(b.id, { status: 'browser' });
  for (let i = 0; i < MAX_RESUMES; i++) S.logSubmission(b.id, { stage: 'resumed', result: 'earlier' });
  const done = S.createSubmission({ solicitation_id: 't:r1', authorized_by: 'sub-1' });
  S.setSubmission(done.id, { status: 'submitted' });
  const started = [];
  const r = resumeInterruptedSubmissions({ start: (id) => started.push(id) });
  assert.deepEqual(r.resumed, [a.id]);
  assert.deepEqual(r.failed, [b.id]);
  assert.deepEqual(started, [a.id]);
  assert.equal(S.getSubmission(a.id).status, 'queued');
  assert.equal(S.getSubmission(a.id).human_reason, null);
  assert.equal(S.getSubmission(b.id).status, 'failed');
  assert.equal(S.getSubmission(done.id).status, 'submitted');
});
