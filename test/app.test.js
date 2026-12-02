import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LA_CSV } from './fixtures.js';

process.env.DB_PATH = ':memory:';
process.env.GOV_OFFLINE = '1';
process.env.AI_DISABLED = '1';
process.env.SITE_URL = 'http://localhost';
process.env.OPERATOR_API_KEY = 'test-operator-key';
process.env.OPERATOR_SUBS = 'sub-operator';
process.env.COINPAY_OAUTH_CLIENT_ID = 'cp_test_client';
process.env.COINPAY_OAUTH_CLIENT_SECRET = 'cp_test_secret';

const { app } = await import('../src/app.js');
const { Hono } = await import('hono');
const { mountAuth, operator } = await import('../src/auth.js');
const { fromCsv } = await import('../src/sources/lacounty.js');
const { store } = await import('../src/pipeline.js');
const S = await import('../src/store.js');

const OP = { authorization: 'Bearer test-operator-key' };

function seed() {
  S._reset();
  store(fromCsv(LA_CSV));
  const id = 'lacounty:50513';
  S.setSolicitation(id, { status: 'drafted', fit_score: 88, fit: { score: 88, summary: 'internal notes', method: 'ai' } });
  const { id: pid } = S.saveProposal(id, { body: {}, markdown: '# draft' });
  return S.queueIntervention({ key: `submit_proposal:${id}`, kind: 'submit_proposal', solicitation_id: id, proposal_id: pid, title: 'Review and submit (by hand): APS', body: '1. Read\n2. Submit it yourself', copy_text: '# draft' }).id;
}

test('public API: solicitations without fit or drafts; health; llms.txt; install.sh is shell', async () => {
  seed();
  const r = await app.request('/api/v1/solicitations');
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.ok(j.data.length >= 1);
  for (const s of j.data) { assert.equal(s.fit, undefined); assert.equal(s.fit_score, undefined); }
  const one = await (await app.request('/api/v1/solicitations/lacounty%3A50513')).json();
  assert.equal(one.data.proposal, undefined);
  assert.equal((await app.request('/health')).status, 200);
  assert.match(await (await app.request('/llms.txt')).text(), /one click/i);
  const sh = await app.request('/install.sh');
  assert.match(sh.headers.get('content-type'), /shellscript/);
  assert.match((await app.request('/manifest.webmanifest')).headers.get('content-type'), /manifest/);
});

test('operator API: 401 without the key; with it, fit, queue, resolve', async () => {
  const ivId = seed();
  assert.equal((await app.request('/api/v1/interventions')).status, 401);
  assert.equal((await app.request('/api/v1/interventions', { headers: { authorization: 'Bearer wrong' } })).status, 401);
  const q = await (await app.request('/api/v1/interventions', { headers: OP })).json();
  assert.equal(q.data.length, 1);
  const one = await (await app.request('/api/v1/solicitations/lacounty%3A50513', { headers: OP })).json();
  assert.equal(one.data.fit_score, 88);
  assert.ok(one.data.proposal.id);
  const done = await app.request(`/api/v1/interventions/${ivId}`, { method: 'POST', headers: { ...OP, 'content-type': 'application/json' }, body: JSON.stringify({ status: 'done', note: 'conf 42' }) });
  assert.equal(done.status, 200);
  assert.equal((await done.json()).data.status, 'done');
  const bad = await app.request(`/api/v1/interventions/${ivId}`, { method: 'POST', headers: { ...OP, 'content-type': 'application/json' }, body: JSON.stringify({ status: 'submitted' }) });
  assert.equal(bad.status, 400);
});

test('queue page: signed-out goes to CoinPay sign-in; operator key sees cards', async () => {
  seed();
  const r = await app.request('/queue');
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /^\/signin\?next=%2Fqueue/);
  const page = await app.request('/queue', { headers: OP });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Review and submit \(by hand\)/);
  assert.match(html, /Mark done/);
  // Every bid card can be handed to the agents in one click.
  assert.match(html, /<form method="post" action="\/s\/lacounty%3A50513\/submit"/);
  assert.match(html, /<button class="primary">Automate: submit with agents<\/button>/);
  // While a submission runs, the card links to it instead of offering a second one.
  const b = S.createSubmission({ solicitation_id: 'lacounty:50513', authorized_by: 'test' });
  const busy = await (await app.request('/queue', { headers: OP })).text();
  assert.doesNotMatch(busy, /<button class="primary">Automate: submit with agents<\/button>/);
  assert.match(busy, new RegExp(`/submissions/${b.id}`));
});

test('MCP: public tools work; operator tools refuse without the key', async () => {
  seed();
  const call = (body, headers = {}) => app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) });
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } };
  assert.equal((await call(init)).status, 200);
  const list = await (await call({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
  assert.ok(list.result.tools.some((t) => t.name === 'search_solicitations'));
  const search = await (await call({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search_solicitations', arguments: { q: 'case management' } } })).json();
  assert.match(search.result.content[0].text, /Adult Protective Services/);
  const denied = await (await call({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_interventions', arguments: {} } })).json();
  assert.equal(denied.result.isError, true);
  const allowed = await (await call({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'list_interventions', arguments: {} } }, OP)).json();
  assert.match(allowed.result.content[0].text, /submit_proposal/);
});

/* ---------------------------------------------- Sign in with CoinPay (by sub) -- */

const fakeFetch = async (url, init = {}) => {
  const u = String(url);
  if (u.endsWith('/api/oauth/token')) {
    const code = new URLSearchParams(String(init.body || '')).get('code') || '';
    return Response.json({ access_token: `at-${code.slice(5)}`, token_type: 'Bearer', expires_in: 3600 });
  }
  if (u.endsWith('/api/oauth/userinfo')) {
    const tok = String(init.headers?.authorization || init.headers?.Authorization || '').replace(/^Bearer /, '');
    const [sub, email] = tok.slice(3).split('|');
    return Response.json({ sub, email: email || 'anthony@example.com', email_verified: false, name: `User ${sub}` });
  }
  return new Response('nope', { status: 404 });
};
const authApp = new Hono();
mountAuth(authApp, { fetch: fakeFetch });
authApp.get('/whoami', (c) => c.json({ operator: !!operator(c) }));
const cookieOf = (res, name) => (res.headers.getSetCookie?.() || []).find((c) => c.startsWith(`${name}=`))?.split(';')[0] || null;

async function signIn(code) {
  const start = await authApp.request('/auth/coinpay?next=/queue');
  assert.equal(start.status, 302);
  const loc = new URL(start.headers.get('location'));
  assert.equal(loc.searchParams.get('code_challenge_method'), 'S256');
  const cb = await authApp.request(`/auth/coinpay/callback?code=code-${code}&state=${loc.searchParams.get('state')}`, { headers: { cookie: cookieOf(start, 'gc_oauth') } });
  assert.equal(cb.status, 302);
  return cookieOf(cb, 'gc_session');
}

test('operator status comes from the CoinPay sub allowlist, never the email', async () => {
  S._reset();
  const op = await signIn('sub-operator');
  assert.equal((await (await authApp.request('/whoami', { headers: { cookie: op } })).json()).operator, true);
  // Someone else carrying the operator's email is not an operator.
  const other = await signIn('sub-stranger|anthony@example.com');
  assert.equal((await (await authApp.request('/whoami', { headers: { cookie: other } })).json()).operator, false);
  assert.equal(S.accountBySub('sub-stranger').coinpay_sub, 'sub-stranger');
  // A forged state is refused.
  const bad = await authApp.request('/auth/coinpay/callback?code=code-x&state=forged');
  assert.match(bad.headers.get('location'), /signin_error/);
});
