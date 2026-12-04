/**
 * The line, as tests: submitting, registering, certifying and pricing happen
 * only behind an operator's click; the pipeline never starts them; there is no
 * mail transport; secrets never reach a model prompt.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

process.env.DB_PATH = ':memory:';
process.env.GOV_OFFLINE = '1';

const { HUMAN_ONLY, NEEDS_AUTHORIZATION, READ_ONLY_HOSTS, assertAuthorized } = await import('../src/safety.js');
const S = await import('../src/store.js');
const { startSubmission } = await import('../src/submit.js');

const root = new URL('..', import.meta.url).pathname;
const files = (dir) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? files(p) : p.endsWith('.js') ? [p] : [];
});
const SOURCE = [...files(join(root, 'src')), ...files(join(root, 'bin'))].map((p) => ({ p, text: readFileSync(p, 'utf8') }));

test('mail goes out only through mailer.js, and only submit.js (behind the Submit click) uses it', () => {
  const forbidden = [/nodemailer/i, /\bsmtp\b/i, /sendmail/i, /\bimapflow\b/i, /\bresend\b/i];
  for (const { p, text } of SOURCE) {
    if (p.endsWith('safety.js') || p.endsWith('src/mailer.js')) continue;
    for (const rx of forbidden) assert.ok(!rx.test(text), `${p} matches ${rx}`);
    if (/from '\.\/mailer\.js'|sendBidEmail/.test(text)) assert.ok(p.endsWith('src/submit.js'), `${p} sends mail; only submit.js may`);
  }
  const mailer = SOURCE.find(({ p }) => p.endsWith('src/mailer.js')).text;
  assert.ok(!/imapflow|readMail|fetchMail/i.test(mailer), 'the mailer only sends');
});

test('the pipeline (ingest, read, score, draft) never starts a submission', () => {
  for (const { p, text } of SOURCE.filter(({ p }) => /src\/(pipeline|propose|fit|service|sources\/)/.test(p))) {
    assert.ok(!/from '\.\/submit\.js'|from '\.\.\/submit\.js'|startSubmission|runSubmission/.test(text), `${p} reaches the submit path`);
  }
});

test('source adapters and the HTTP read layer only ever read', () => {
  for (const { p, text } of SOURCE.filter(({ p }) => /src\/(sources\/|http\.js)/.test(p))) {
    // One exception: TED's search API takes its (read-only) query as a POST body, to that one endpoint.
    if (p.endsWith('sources/ted.js')) {
      assert.equal((text.match(/method:\s*['"]POST/g) || []).length, 1, 'ted.js posts once');
      assert.match(text, /SEARCH = 'https:\/\/api\.ted\.europa\.eu\/v3\/notices\/search'/);
      assert.ok(!/method:\s*['"](PUT|PATCH|DELETE)/i.test(text));
      continue;
    }
    assert.ok(!/method:\s*['"](POST|PUT|PATCH|DELETE)/i.test(text), `${p} sends a write request`);
  }
});

test('fetchBytes refuses hosts outside the read-only list', async () => {
  const { fetchBytes } = await import('../src/http.js');
  await assert.rejects(fetchBytes('https://example.com/x.pdf'), /not a read-only source host/);
  await assert.rejects(fetchBytes('http://sam.gov/x.pdf'), /not a read-only source host/);
  assert.ok(READ_ONLY_HOSTS.every((h) => !/coinpay|mail|smtp/.test(h)));
});

test('commitments need an operator authorization; human-only steps always throw', () => {
  for (const a of Object.keys(NEEDS_AUTHORIZATION)) {
    assert.throws(() => assertAuthorized(a), (e) => e.code === 'not_authorized');
    assert.throws(() => assertAuthorized(a, { by: '', at: new Date().toISOString() }), (e) => e.code === 'not_authorized');
    assert.throws(() => assertAuthorized(a, { by: 'sub-1', at: 'yesterday-ish' }), (e) => e.code === 'not_authorized');
    assert.doesNotThrow(() => assertAuthorized(a, { by: 'sub-1', at: new Date().toISOString() }));
  }
  for (const a of Object.keys(HUMAN_ONLY)) assert.throws(() => assertAuthorized(a, { by: 'sub-1', at: new Date().toISOString() }), (e) => e.code === 'human_only');
  assert.doesNotThrow(() => assertAuthorized('read_rfp'));
});

test('startSubmission refuses without an operator click', () => {
  S._reset();
  S.upsertSolicitation({ source: 't', ext_id: '9', title: 'Software', prefilter: 5 });
  assert.throws(() => startSubmission('t:9'), (e) => e.code === 'not_authorized');
  assert.throws(() => startSubmission('t:9', {}), (e) => e.code === 'not_authorized');
  assert.equal(S.latestSubmission('t:9'), null);
});

test('operator-only HTTP and MCP surfaces for submitting', async () => {
  const { app } = await import('../src/app.js');
  S._reset();
  S.upsertSolicitation({ source: 't', ext_id: '8', title: 'Software', prefilter: 5 });
  const r = await app.request('/api/v1/solicitations/t:8/submit', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
  assert.equal(r.status, 401);
  const page = await app.request('/s/t:8/submit', { method: 'POST' });
  assert.equal(page.status, 302); // to sign in
  assert.equal(S.latestSubmission('t:8'), null);
});

test('a hand-marked submit card records submitted_by_human; an agent submission stays submitted', () => {
  S._reset();
  S.upsertSolicitation({ source: 't', ext_id: '1', title: 'Software', prefilter: 5 });
  const { id: pid } = S.saveProposal('t:1', { body: {}, markdown: 'x' });
  const { id } = S.queueIntervention({ key: 'submit_proposal:t:1', kind: 'submit_proposal', solicitation_id: 't:1', proposal_id: pid, title: 'Submit', body: 'b' });
  S.resolveIntervention(id, { status: 'done', note: 'conf #123', by: 'sub-1' });
  assert.equal(S.getProposal(pid).status, 'submitted_by_human');
  S.resolveIntervention(id, { status: 'dismissed' });
  assert.equal(S.getProposal(pid).status, 'declined');
  S.setProposalStatus(pid, 'submitted');
  S.resolveIntervention(id, { status: 'done', note: 'by agents', by: 'sub-1' });
  assert.equal(S.getProposal(pid).status, 'submitted');
  assert.throws(() => S.resolveIntervention(id, { status: 'submitted' }));
});
