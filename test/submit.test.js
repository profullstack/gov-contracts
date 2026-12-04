import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';
process.env.GOV_OFFLINE = '1';

const { companyProfile, portalSecrets, finalMarkdown, priceProposal } = await import('../src/submit.js');
const { markdownToPdf } = await import('../src/pdf.js');
const { runAgent } = await import('../src/agent.js');
const { connect, bridgeUrl } = await import('../src/cbrowser.js');
const { DRAFT_BANNER } = await import('../src/safety.js');

test('company profile: sensitive fields become placeholders, values only in secrets', () => {
  const { profile, secrets } = companyProfile({ GOV_COMPANY: JSON.stringify({ legal_name: 'Acme', ein: '12-3456789', bank_account: '000111', contact_email: 'a@b.c' }) });
  assert.equal(profile.legal_name, 'Acme');
  assert.equal(profile.ein, '{{company.ein}}');
  assert.equal(profile.bank_account, '{{company.bank_account}}');
  assert.equal(secrets['company.ein'], '12-3456789');
  assert.ok(!JSON.stringify(profile).includes('12-3456789'));
  const p = portalSecrets('sam.gov', { GOV_PORTAL_LOGINS: JSON.stringify({ '*': { username: 'u', password: 'pw-secret' } }), GOV_PORTAL_NEW_PASSWORD: 'new-secret' });
  assert.deepEqual(p, { 'portal.username': 'u', 'portal.password': 'pw-secret', 'portal.new_password': 'new-secret' });
});

test('final text drops the draft banner and placeholders and carries the price', () => {
  const sol = { id: 't:1', number: 'RFP-1', agency: 'County', title: 'Case management' };
  const proposal = { markdown: `> ${DRAFT_BANNER}\n\n# Proposal draft: Case management\n\nWe have [TO CONFIRM: insurance] coverage.\n\n## Pricing structure\n\n1. Build (lot)\n\n## Questions\n\n- When?\n` };
  const price = { total: 48000, lines: [{ item: 'Build', unit: 'lot', qty: 1, unit_price: 48000, total: 48000 }], basis: '320 hours at $150/hour.', set_by: 'ai:anthropic' };
  const md = finalMarkdown(sol, proposal, price, { legal_name: 'Profullstack, Inc.', ein: '{{company.ein}}', contact_email: 'x@y.z' });
  assert.ok(!md.includes('DRAFT'));
  assert.ok(!md.includes('TO CONFIRM'));
  assert.match(md, /# Proposal: Case management/);
  assert.match(md, /\$48,000/);
  assert.match(md, /## Questions/); // the section after pricing survives
  assert.ok(!md.includes('{{company.ein}}'));
  assert.match(md, /Solicitation RFP-1/);
});

test('price falls back to the default estimate without a model', async () => {
  const p = await priceProposal({ title: 'x' }, { body: {} }, { ai: null, env: { GOV_RATE_USD_HOUR: '100', GOV_DEFAULT_HOURS: '10' } });
  assert.equal(p.total, 1000);
  assert.equal(p.set_by, 'default');
});

test('PDF is well formed and paginates', () => {
  const md = `# Title\n\n${'A long paragraph of proposal text that wraps. '.repeat(400)}\n\n- bullet (with parens) and \\ backslash\n`;
  const pdf = markdownToPdf(md, { title: 'T' });
  const s = pdf.toString('latin1');
  assert.ok(s.startsWith('%PDF-1.4'));
  assert.ok(s.trimEnd().endsWith('%%EOF'));
  const count = Number(/\/Count (\d+)/.exec(s)[1]);
  assert.ok(count >= 2, `pages: ${count}`);
  const xref = Number(/startxref\n(\d+)/.exec(s)[1]);
  assert.equal(s.slice(xref, xref + 4), 'xref');
  assert.match(s, /\\\(with parens\\\)/);
});

/** A fake CDP page: one login form, then a confirmation page. */
function fakePage() {
  const typed = [];
  let stage = 'login';
  const els = () => (stage === 'login'
    ? [{ i: 0, tag: 'input', type: 'text', label: 'Username', value: '' }, { i: 1, tag: 'input', type: 'password', label: 'Password', value: '' }, { i: 2, tag: 'button', label: '', text: 'Sign in' }]
    : []);
  return {
    typed,
    alive: true,
    waitFor: async () => false,
    async send(method, params = {}) {
      if (method === 'Page.navigate') return {};
      if (method === 'Input.insertText') { typed.push(params.text); return {}; }
      if (method === 'Input.dispatchMouseEvent') { if (params.type === 'mouseReleased') stage = 'done'; return {}; }
      if (method === 'Page.captureScreenshot') return { data: 'AAAA' };
      if (method === 'Runtime.evaluate') {
        const ex = params.expression;
        if (ex.includes('const SEL')) {
          const text = stage === 'login' ? 'Sign in to the portal' : `Thank you. Your bid was received. Confirmation BID-4242. Logged in as ${typed[0] || ''} pw ${typed[1] || ''}`;
          return { result: { value: { url: 'https://portal.example/', title: stage, elements: els(), text, captcha: false } } };
        }
        if (ex.includes('getBoundingClientRect')) return { result: { value: { x: 10, y: 10 } } };
        return { result: { value: { ok: true } } };
      }
      return {};
    },
  };
}

test('agent: types secrets via placeholders, never shows them to the model, stops on done', async () => {
  const page = fakePage();
  const prompts = [];
  const script = [
    { action: 'type', i: 0, text: '{{portal.username}}' },
    { action: 'type', i: 1, text: '{{portal.password}}' },
    { action: 'click', i: 2 },
    { action: 'done', confirmation: 'BID-4242', reason: 'received' },
  ];
  const ai = { generateObject: async ({ user }) => { prompts.push(user); return { object: script.shift(), provider: 'test', model: 'm' }; } };
  const r = await runAgent({ page, ai, goal: 'submit', startUrl: 'https://portal.example/', profile: { legal_name: 'Acme' }, secrets: { 'portal.username': 'acme-user', 'portal.password': 'Sup3rSecret!' }, maxSteps: 10 });
  assert.equal(r.ok, true);
  assert.equal(r.confirmation, 'BID-4242');
  assert.deepEqual(page.typed, ['acme-user', 'Sup3rSecret!']);
  for (const p of prompts) {
    assert.ok(!p.includes('Sup3rSecret!'), 'a password reached the model');
    assert.ok(!p.includes('acme-user'), 'a username reached the model');
  }
  assert.match(prompts.at(-1), /\*\*\*/); // the echoed secrets were redacted
});

test('agent: asks a person and resumes with their note', async () => {
  const page = fakePage();
  const script = [{ action: 'human', reason: 'CAPTCHA' }, { action: 'done', confirmation: 'C-1' }];
  const prompts = [];
  const ai = { generateObject: async ({ user }) => { prompts.push(user); return { object: script.shift(), provider: 'test', model: 'm' }; } };
  const asked = [];
  const r = await runAgent({ page, ai, goal: 'g', profile: {}, hooks: { onHuman: async (reason) => { asked.push(reason); return 'solved it'; } } });
  assert.deepEqual(asked, ['CAPTCHA']);
  assert.match(prompts[1], /They said: solved it/);
  assert.equal(r.confirmation, 'C-1');
});

test('c0mpute browser: gateway hello, ok control, attach to a page tab', async () => {
  const sent = [];
  class FakeWs {
    constructor(url) { this.url = url; setTimeout(() => this.onopen?.(), 0); }
    send(data) {
      sent.push(data);
      const m = JSON.parse(data);
      if (m.v === 1) return setTimeout(() => this.onmessage({ data: 'ok control' }), 0);
      const reply = (result) => setTimeout(() => this.onmessage({ data: JSON.stringify({ id: m.id, result }) }), 0);
      if (m.method === 'Target.getTargets') return reply({ targetInfos: [{ targetId: 'T1', type: 'page', url: 'https://x/' }] });
      if (m.method === 'Target.attachToTarget') return reply({ sessionId: 'S1' });
      return reply({});
    }
    close() {}
  }
  const page = await connect({ id: 'rent_abc12345', browser: { host: '12D3KooWpeer', token: 'a'.repeat(64) } }, { Ws: FakeWs, gateway: 'https://gateway.example' });
  assert.deepEqual(JSON.parse(sent[0]), { v: 1, w: '12D3KooWpeer', id: 'rent_abc12345', token: 'a'.repeat(64) });
  assert.equal(page.targetId, 'T1');
  await page.send('Page.navigate', { url: 'https://y/' });
  assert.equal(JSON.parse(sent.at(-1)).sessionId, 'S1');
  assert.equal(bridgeUrl('https://gateway.c0mpute.com'), 'wss://gateway.c0mpute.com/browse/v1/ws');
  page.close();
});

test('submission page streams state and steps live over SSE (operators only)', async () => {
  process.env.OPERATOR_API_KEY = 'op-key';
  const S = await import('../src/store.js');
  const { app } = await import('../src/app.js');
  S.upsertSolicitation({ source: 't', ext_id: 'sse', title: 'Live run', prefilter: 5 });
  const b = S.createSubmission({ solicitation_id: 't:sse', authorized_by: 'sub-1' });
  assert.equal((await app.request(`/submissions/${b.id}/events`)).status, 401);
  const res = await app.request(`/submissions/${b.id}/events`, { headers: { authorization: 'Bearer op-key' } });
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const until = async (rx) => { while (!rx.test(buf)) { const { value, done } = await reader.read(); if (done) break; buf += dec.decode(value); } return buf; };
  await until(/event: state/);
  S.logSubmission(b.id, { stage: 'browser', result: 'renting a c0mpute browser' });
  await until(/event: step[\s\S]*renting a c0mpute browser/);
  S.setSubmission(b.id, { status: 'submitted', confirmation: 'C-9' });
  assert.match(await until(/"confirmation":"C-9"/), /"confirmation":"C-9"/);
  await reader.cancel();
  const page = await (await app.request(`/submissions/${b.id}`, { headers: { authorization: 'Bearer op-key' } })).text();
  assert.ok(page.includes('new EventSource'));
  assert.ok(!page.includes('location.reload'));
  const state = await (await app.request(`/submissions/${b.id}/state`, { headers: { authorization: 'Bearer op-key' } })).json();
  assert.equal(state.state.status, 'submitted');
});

test('emailed bids: the mailer sends the PDF with our copy; bad input never sends', async () => {
  const { sendBidEmail } = await import('../src/mailer.js');
  const sent = [];
  const transport = { sendMail: async (m) => { sent.push(m); return { messageId: '<m1@pf>', accepted: [m.to], rejected: [] }; } };
  const env = { GOV_SMTP_USER: 'bids@example.com', GOV_SMTP_FROM: 'Acme <bids@example.com>' };
  const pdf = { name: 'p.pdf', mime: 'application/pdf', base64: Buffer.from('%PDF-1.4').toString('base64') };
  const r = await sendBidEmail({ to: 'buyer@city.gov', subject: 'RFP - Permit', text: 'hi', attachments: [pdf] }, { env, transport });
  assert.equal(r.messageId, '<m1@pf>');
  assert.equal(sent[0].bcc, 'bids@example.com');
  assert.equal(sent[0].attachments[0].filename, 'p.pdf');
  await assert.rejects(sendBidEmail({ to: 'not an address', subject: 's', attachments: [pdf] }, { env, transport }));
  await assert.rejects(sendBidEmail({ to: 'a@b.gov', subject: 's', attachments: [] }, { env, transport }));
  assert.equal(sent.length, 1);
});

test('agent email action: only an address it actually read is accepted', async () => {
  const page = fakePage(); // its pages show no email address
  const script = [
    { action: 'email', to: 'made.up@nowhere.gov', subject: 'x' },
    { action: 'fail', reason: 'stop' },
  ];
  const ai = { generateObject: async () => ({ object: script.shift(), provider: 'test', model: 'm' }) };
  const r = await runAgent({ page, ai, goal: 'g', profile: {}, maxSteps: 5 });
  assert.equal(r.email, undefined);
  assert.equal(r.reason, 'stop');

  const page2 = fakePage();
  const orig = page2.send.bind(page2);
  page2.send = async (method, params = {}) => {
    if (method === 'Runtime.evaluate' && params.expression.includes('const SEL')) return { result: { value: { url: 'https://city.gov/rfp', title: 'RFP', elements: [], text: 'Proposals shall be submitted to Purchasing@City.gov with subject "RFP - Permit".', captcha: false } } };
    return orig(method, params);
  };
  const ai2 = { generateObject: async () => ({ object: { action: 'email', to: 'purchasing@city.gov', subject: 'RFP - Permit' }, provider: 'test', model: 'm' }) };
  const r2 = await runAgent({ page: page2, ai: ai2, goal: 'g', profile: {}, maxSteps: 3 });
  assert.deepEqual({ to: r2.email.to, subject: r2.email.subject }, { to: 'purchasing@city.gov', subject: 'RFP - Permit' });
});

/* ---- 0.6.1: soft step budget, notes, loop detection, batch fill ---- */

const scripted = (script, prompts = []) => ({ generateObject: async ({ user }) => { prompts.push(user); return { object: script.length > 1 ? script.shift() : script[0], provider: 'test', model: 'm' }; } });

test('agent: a spent step budget pauses for a person with the browser open, then carries on', async () => {
  const page = fakePage();
  const prompts = [];
  const script = [...Array.from({ length: 4 }, () => ({ action: 'type', i: 0, text: 'COMPUTER MAINTENANCE', memo: 'Steps 1-3 done. Step 4 commodities: 2 codes picked.' })), { action: 'done', confirmation: 'V-77' }];
  const asked = [];
  const r = await runAgent({ page, ai: scripted(script, prompts), goal: 'g', profile: {}, maxSteps: 4, hardSteps: 4, hooks: { onHuman: async (reason) => { asked.push(reason); return 'I picked the codes, go to step 5'; } } });
  assert.equal(r.ok, true);
  assert.equal(r.confirmation, 'V-77');
  assert.equal(asked.length, 1);
  assert.match(asked[0], /taken 4 steps and is not finished/);
  assert.match(asked[0], /Step 4 commodities/); // its notes tell the person where it is
  assert.match(asked[0], /browser is still open/);
  assert.match(prompts.at(-1), /WHAT A PERSON TOLD YOU[^\n]*go to step 5/);
  assert.match(prompts.at(-1), /YOUR NOTES[^\n]*Steps 1-3 done/);
  for (const p of prompts) assert.ok(!/Step \d+ of \d+/.test(p), 'the model is shown a step limit to give up on');
});

test('agent: with nobody to ask, a spent budget fails with its notes; progress extends it first', async () => {
  let n = 0;
  const ai = { generateObject: async () => ({ object: { action: 'type', i: 0, text: `value ${n++}`, memo: `typed ${n}` }, provider: 'test', model: 'm' }) };
  const steps = [];
  const r = await runAgent({ page: fakePage(), ai, goal: 'g', profile: {}, maxSteps: 4, hardSteps: 30, hooks: { onStep: (s) => steps.push(s.action) } });
  assert.equal(r.ok, false);
  assert.equal(r.steps, 30); // extended from 4 while nothing repeated, up to the ceiling
  assert.ok(steps.includes('extend'));
  assert.match(r.reason, /ran out of steps \(30\).*typed 30/);
});

test('agent: going in circles warns the model, then pauses for a person long before the budget', async () => {
  const prompts = [];
  let calls = 0;
  const ai = { generateObject: async ({ user }) => { prompts.push(user); calls++; return { object: calls > 40 ? { action: 'done', confirmation: 'X' } : { action: 'type', i: 0, text: calls % 2 ? 'IT SERVICES' : 'Computer Maintenance' }, provider: 'test', model: 'm' }; } };
  const asked = [];
  const r = await runAgent({ page: fakePage(), ai, goal: 'g', profile: {}, maxSteps: 120, hooks: { onHuman: async (reason) => { asked.push(reason); calls = 40; return 'skip the codes'; } } });
  assert.equal(r.ok, true);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /going in circles \(it did "type "(it services|computer maintenance)"" \d+ times\)/);
  assert.ok(r.steps < 30, `paused only after ${r.steps} steps`);
  assert.ok(prompts.some((p) => /LOOP WARNING: you have now done type "it services" 3 times/.test(p)));
  assert.ok(prompts.some((p) => /ALREADY DONE MORE THAN ONCE ON THIS PAGE[^\n]*type "computer maintenance" x2/.test(p)));
});

test('agent: a placeholder with no value on file is never typed; fill does several fields in one turn', async () => {
  const page = fakePage();
  const prompts = [];
  const script = [
    { action: 'type', i: 0, text: '{{company.ein}}' },
    { action: 'fill', fields: [{ i: 0, text: '{{portal.username}}' }, { i: 1, text: '{{portal.password}}' }] },
    { action: 'done', confirmation: 'ok' },
  ];
  const r = await runAgent({ page, ai: scripted(script, prompts), goal: 'g', profile: {}, secrets: { 'portal.username': 'acme-user', 'portal.password': 'Sup3rSecret!' }, maxSteps: 10 });
  assert.equal(r.ok, true);
  assert.deepEqual(page.typed, ['acme-user', 'Sup3rSecret!']); // no literal {{company.ein}}
  assert.match(prompts[1], /no value on file for \{\{company\.ein\}\}; ask a person/);
  assert.match(prompts[2], /fill \[0, 1\] -> filled \[0\], \[1\]/);
});
