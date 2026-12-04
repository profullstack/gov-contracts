import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';
process.env.GOV_OFFLINE = '1';
process.env.AI_DISABLED = '1';
process.env.SITE_URL = 'http://localhost';
process.env.OPERATOR_API_KEY = 'test-operator-key';
delete process.env.GOV_COMPANY;

const N = await import('../src/niche.js');
const O = await import('../src/orgs.js');
const P = await import('../src/profile.js');
const S = await import('../src/store.js');
const { app } = await import('../src/app.js');
const { companyProfile, SENSITIVE } = await import('../src/submit.js');
const { brand } = await import('../src/brand.js');
const { markdownToPdf } = await import('../src/pdf.js');

const OP = { authorization: 'Bearer test-operator-key', 'content-type': 'application/json' };
const soon = new Date(Date.now() + 10 * 86400_000).toISOString().slice(0, 10);
const reset = () => { S._reset(); N.setActiveProfile(null); P.loadProfile(); };

test('company details: identifiers are checked and formatted, unknown keys dropped, old key names accepted', () => {
  const c = O.normalizeCompany({ ein: '123456789', uei: 'abcd-efgh-1234', cage: '1a2b3', state: 'ca', website: 'https://acme.example/', ca_sos_entity_number: 'C123', hack: 'x', small_business: 'on', phone: '' });
  assert.deepEqual(c, { ein: '12-3456789', uei: 'ABCDEFGH1234', cage: '1A2B3', state: 'CA', website: 'acme.example', state_entity_number: 'C123', small_business: true });
  assert.throws(() => O.normalizeCompany({ ein: '12-34' }), /EIN.*9 digits/);
  assert.throws(() => O.normalizeCompany({ uei: 'short' }), /UEI is 12/);
  assert.throws(() => O.normalizeCompany({ contact_email: 'nope' }), /not an email/);
  assert.deepEqual(O.normalizeCompany({ ein: '12-34' }, { strict: false }), {}, 'env values that are malformed are skipped, not fatal');
});

test('a second organization: its own niches take the bids that fit it, the default keeps its own', () => {
  reset();
  const leads = O.createOrg({ name: 'Acme Leads LLC', niches: ['Sales and lead generation'] }, { library: N.NICHE_LIBRARY });
  assert.equal(leads.id, 'acme-leads-llc');
  assert.equal(O.listOrgs().length, 2);
  assert.equal(O.listOrgs()[0].isDefault, true, 'the first org stays the default');
  for (const [ext, title] of [['1', 'Lead generation and appointment setting services'], ['2', 'Custom software development for permits'], ['3', 'Janitorial services'], ['4', 'Call center and outbound sales support']]) {
    S.upsertSolicitation({ source: 't', ext_id: ext, title, due_at: soon });
  }
  assert.equal(S.getSolicitation('t:1').org_id, 'acme-leads-llc');
  assert.equal(S.getSolicitation('t:4').org_id, 'acme-leads-llc');
  assert.equal(S.getSolicitation('t:2').org_id, N.DEFAULT_ORG_ID);
  assert.equal(S.getSolicitation('t:3').org_id, null);
  assert.equal(S.getSolicitation('t:3').status, 'skipped');
  assert.deepEqual(S.searchSolicitations({ org: 'acme-leads-llc', niche: 'in', order: 'due' }).map((s) => s.id).sort(), ['t:1', 't:4']);
  assert.deepEqual(S.orgCounts(), { 'acme-leads-llc': 2, [N.DEFAULT_ORG_ID]: 1 });

  // Cards follow their bid's org.
  S.queueIntervention({ key: 'd:1', kind: 'decide_bid', solicitation_id: 't:1', title: 'a', body: 'x' });
  S.queueIntervention({ key: 'd:2', kind: 'decide_bid', solicitation_id: 't:2', title: 'b', body: 'x' });
  assert.deepEqual(S.listInterventions({ org: 'acme-leads-llc' }).map((i) => i.solicitation_id), ['t:1']);

  // Removing the org sends its bids back through matching: nothing else wants them.
  O.deleteOrg('acme-leads-llc');
  P.rescreen();
  assert.equal(S.getSolicitation('t:1').org_id, null);
  assert.equal(S.getSolicitation('t:2').org_id, N.DEFAULT_ORG_ID);
  assert.throws(() => O.deleteOrg(N.DEFAULT_ORG_ID), /default organization cannot be removed/);
});

test('a new org with no niches matches nothing until it has some (not even the IT NAICS near miss)', () => {
  reset();
  const o = O.createOrg({ name: 'Blank Co' }, { library: N.NICHE_LIBRARY });
  assert.equal(N.nicheMatch({ title: 'Software development', naics: '541512' }, o.profile).score, 0);
});

test('work runs as the org the bid belongs to: company block, secrets, letterhead', async () => {
  reset();
  const o = O.createOrg({ name: 'Acme Leads LLC', domain: 'acmeleads.example', niches: ['Sales and lead generation'] }, { library: N.NICHE_LIBRARY });
  O.saveCompany(o.id, { ein: '98-7654321', uei: 'ABCDEFGH1234', street: '1 Main St', city: 'Austin', state: 'TX', zip: '78701', contact_name: 'Ada Lee', contact_title: 'Owner', contact_email: 'ada@acmeleads.example', phone: '512-555-0100', tagline: 'Sales lead generation' });
  O.saveCompany(N.DEFAULT_ORG_ID, { ein: '12-3456789' });

  const asLeads = await N.withOrg(o.id, async () => { await new Promise((r) => setTimeout(r, 5)); return { company: companyProfile({}), brand: brand({}) }; });
  const asDefault = await N.withOrg(N.DEFAULT_ORG_ID, async () => ({ company: companyProfile({}), brand: brand({}) }));

  assert.equal(asLeads.company.raw.legal_name, 'Acme Leads LLC');
  assert.equal(asLeads.company.secrets['company.ein'], '98-7654321');
  assert.equal(asLeads.company.profile.ein, '{{company.ein}}', 'a model only ever sees the placeholder');
  assert.equal(asLeads.company.profile.uei, 'ABCDEFGH1234');
  assert.ok(SENSITIVE.includes('ein') && SENSITIVE.includes('street'));
  assert.equal(asDefault.company.secrets['company.ein'], '12-3456789');
  assert.equal(asDefault.company.raw.legal_name, 'Profullstack, Inc.');

  assert.equal(asLeads.brand.name, 'Acme Leads LLC');
  assert.equal(asLeads.brand.short_name, 'Acme Leads');
  assert.equal(asLeads.brand.tagline, 'Sales lead generation');
  assert.equal(asLeads.brand.location, 'Austin, TX');
  assert.equal(asLeads.brand.logo, null, 'no Profullstack mark on another company\'s letterhead');
  assert.equal(asDefault.brand.name, 'Profullstack, Inc.');
  assert.ok(asDefault.brand.logo);

  const pdf = N.withOrg(o.id, () => markdownToPdf('# Proposal: X\n\nBody.', { title: 'X' })).toString('latin1');
  assert.match(pdf, /\(Acme Leads\) Tj/);
  assert.ok(!/Profullstack/.test(pdf));
  assert.ok(!/\/Subtype \/Image/.test(pdf));
  // Outside any org context the default applies.
  assert.equal(companyProfile({}).raw.legal_name, 'Profullstack, Inc.');
});

test('the default org keeps reading GOV_COMPANY underneath what is saved', () => {
  reset();
  process.env.GOV_COMPANY = JSON.stringify({ legal_name: 'Profullstack, Inc.', street: '9 Vault Rd', city: 'Los Gatos', state: 'CA', zip: '95032', phone: '408-555-0000', ca_sos_entity_number: 'C999' });
  try {
    P.loadProfile();
    O.saveCompany(N.DEFAULT_ORG_ID, { ein: '12-3456789', phone: '408-555-1111' });
    const c = O.defaultOrg().company;
    assert.equal(c.street, '9 Vault Rd');
    assert.equal(c.state_entity_number, 'C999');
    assert.equal(c.phone, '408-555-1111', 'saved wins');
    assert.equal(c.ein, '12-3456789');
    assert.deepEqual(O.missingForBids(O.defaultOrg()), ['contact name', 'contact email', 'SAM.gov UEI (federal bids)']);
  } finally {
    delete process.env.GOV_COMPANY;
    reset();
  }
});

test('OpenProfile: an org exports as Kind organization without private fields, and imports back', () => {
  reset();
  const o = O.createOrg({ name: 'Acme Leads LLC', domain: 'acmeleads.example', niches: ['Sales and lead generation'] }, { library: N.NICHE_LIBRARY });
  O.saveCompany(o.id, { ein: '98-7654321', uei: 'ABCDEFGH1234', street: '1 Main St', city: 'Austin', state: 'TX', zip: '78701', phone: '512-555-0100', contact_email: 'ada@acmeleads.example' });
  const md = O.orgToOpenProfile(O.getOrg(o.id), { site: 'http://localhost/' });
  assert.match(md, /^# Acme Leads LLC/);
  assert.match(md, /\*\*Kind\*\*: organization/);
  assert.match(md, /\*\*UEI\*\*: ABCDEFGH1234/);
  assert.match(md, /- Sales and lead generation/);
  for (const secret of ['98-7654321', '1 Main St', '78701', '512-555-0100', 'ada@']) assert.ok(!md.includes(secret), secret);
  const all = O.orgToOpenProfile(O.getOrg(o.id), { all: true });
  const back = O.companyFromOpenProfile(all);
  assert.equal(back.legal_name, 'Acme Leads LLC');
  assert.equal(back.street, '1 Main St');
  assert.equal(back.city, 'Austin');
  assert.equal(back.zip, '78701');
  assert.equal(back.uei, 'ABCDEFGH1234');
  assert.equal(back.ein, undefined, 'an EIN is never taken from a profile file');
  assert.deepEqual(O.companyFromOpenProfile('# Ada\n\n- **Kind**: person\n'), {});
});

test('HTTP: orgs are public without private details; operators add, edit and remove; /profile manages them', async () => {
  reset();
  assert.equal((await app.request('/api/v1/orgs', { method: 'POST', body: '{}' })).status, 401);
  const made = await app.request('/api/v1/orgs', { method: 'POST', headers: OP, body: JSON.stringify({ name: 'Acme Leads LLC', niches: ['Sales and lead generation'], company: { ein: '987654321', city: 'Austin', state: 'tx' } }) });
  assert.equal(made.status, 201);
  const id = (await made.json()).data.id;
  S.upsertSolicitation({ source: 't', ext_id: 'L', title: 'Lead generation services', due_at: soon });

  const bad = await app.request(`/api/v1/orgs/${id}`, { method: 'PUT', headers: OP, body: JSON.stringify({ company: { uei: 'nope' } }) });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error.message, /UEI/);
  const ok = await app.request(`/api/v1/orgs/${id}`, { method: 'PUT', headers: OP, body: JSON.stringify({ company: { uei: 'ABCDEFGH1234', street: '1 Main St' } }) });
  assert.equal((await ok.json()).data.company.ein, '98-7654321');

  const pub = (await (await app.request('/api/v1/orgs')).json()).data.find((o) => o.id === id);
  assert.equal(pub.company.ein, undefined);
  assert.equal(pub.company.street, undefined);
  assert.equal(pub.company.uei, 'ABCDEFGH1234');
  assert.equal(pub.company.city, 'Austin');
  assert.equal(pub.open_bids, 1);
  assert.equal(pub.missing, undefined);

  const md = await app.request(`/orgs/${id}/openprofile.md`);
  assert.equal(md.status, 200);
  assert.match(md.headers.get('content-type'), /text\/markdown/);
  assert.ok(!(await md.text()).includes('98-7654321'));

  assert.deepEqual((await (await app.request(`/api/v1/solicitations?org=${id}`)).json()).data.map((s) => s.id), ['t:L']);
  assert.equal((await (await app.request(`/api/v1/profile?org=${id}`)).json()).data.org_id, id);

  const anon = await (await app.request(`/profile?org=${id}`)).text();
  assert.match(anon, /Acme Leads LLC/);
  assert.ok(!anon.includes('98-7654321') && !anon.includes('1 Main St'), 'private details never render for the public');
  const opPage = await (await app.request(`/profile?org=${id}`, { headers: OP })).text();
  assert.match(opPage, /name="ein" value="98-7654321"/);
  assert.match(opPage, /Add an organization/);
  assert.match(opPage, /Missing for most bids/);

  // The form: save company details, then remove the org.
  const form = new URLSearchParams({ org: id, action: 'company', org_name: 'Acme Leads LLC', org_domain: '', ein: '11-2223333', legal_name: 'Acme Leads LLC', zip: '78701' });
  const saved = await app.request('/profile', { method: 'POST', headers: { authorization: OP.authorization, 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString() });
  assert.equal(saved.status, 303);
  assert.equal(O.getOrg(id).company.ein, '11-2223333');
  assert.equal(O.getOrg(id).company.uei, undefined, 'a field left blank in the form is cleared');

  assert.equal((await app.request(`/api/v1/orgs/${N.DEFAULT_ORG_ID}`, { method: 'DELETE', headers: OP })).status, 400);
  assert.equal((await app.request(`/api/v1/orgs/${id}`, { method: 'DELETE', headers: OP })).status, 200);
  assert.equal(S.getSolicitation('t:L').org_id, null);
  reset();
});

test('MCP lists the org tools', async () => {
  const r = await app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });
  const names = (await r.json()).result.tools.map((t) => t.name);
  for (const t of ['list_orgs', 'save_org', 'delete_org']) assert.ok(names.includes(t), t);
});

test('tax and ownership answers live on the org; an answer given to the agents is remembered once', () => {
  const c = O.normalizeCompany({ gross_revenue: '100,001-500,000', independently_owned: 'yes', requires_1099: 'N', sales_tax_permit: 'none' });
  assert.deepEqual(c, { gross_revenue: '100,001-500,000', independently_owned: 'Yes', requires_1099: 'No', sales_tax_permit: 'none' });
  assert.throws(() => O.normalizeCompany({ requires_1099: 'maybe' }), /1099 required: answer Yes or No/);
  const id = N.DEFAULT_ORG_ID;
  O.saveCompany(id, { independently_owned: 'Yes', requires_1099: 'no' });
  assert.equal(O.rememberAnswer(id, 'CAPTCHA', 'done'), null); // not a fact
  assert.ok(O.rememberAnswer(id, 'Step 2 requires the CA Sales Tax Permit number', 'we have none, enter 0'));
  assert.equal(O.rememberAnswer(id, 'Step 2 requires the CA Sales Tax Permit number', 'we have none, enter 0'), null); // not twice
  N.withOrg(id, () => {
    const { profile } = companyProfile();
    assert.equal(profile.independently_owned, 'Yes');
    assert.equal(profile.requires_1099, 'No');
    assert.match(profile.facts, /CA Sales Tax Permit number -> answered: we have none, enter 0/);
    assert.equal(profile.facts.split('\n').length, 1);
  });
  O.saveCompany(id, { facts: '', independently_owned: '', requires_1099: '' });
});
