/**
 * The hard line, as tests: nothing in this package can submit, register, sign,
 * price or email. If one of these fails, a change tried to automate a human step.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

process.env.DB_PATH = ':memory:';
process.env.GOV_OFFLINE = '1';

const { HUMAN_ONLY, READ_ONLY_HOSTS, assertHumanOnly } = await import('../src/safety.js');
const { TOOL_NAMES } = await import('../src/mcp.js');
const S = await import('../src/store.js');

const root = new URL('..', import.meta.url).pathname;
const files = (dir) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? files(p) : p.endsWith('.js') ? [p] : [];
});
const SOURCE = [...files(join(root, 'src')), ...files(join(root, 'bin'))].map((p) => ({ p, text: readFileSync(p, 'utf8') }));

test('no mail transport, no portal login, no form posting anywhere in the code', () => {
  const forbidden = [/nodemailer/i, /\bsmtp\b/i, /sendmail/i, /\bimapflow\b/i, /\bresend\b/i, /\/login\b.*fetch|fetch\(.*\/login/i, /submitProposal|registerVendor|signForm/];
  for (const { p, text } of SOURCE) {
    if (p.endsWith('safety.js')) continue; // the rules themselves name these things
    for (const rx of forbidden) assert.ok(!rx.test(text), `${p} matches ${rx}`);
  }
});

test('source adapters and the HTTP layer only ever GET', () => {
  for (const { p, text } of SOURCE.filter(({ p }) => /src\/(sources\/|http\.js)/.test(p))) {
    assert.ok(!/method:\s*['"](POST|PUT|PATCH|DELETE)/i.test(text), `${p} sends a write request`);
  }
});

test('fetchBytes refuses hosts outside the read-only list', async () => {
  const { fetchBytes } = await import('../src/http.js');
  await assert.rejects(fetchBytes('https://example.com/x.pdf'), /not a read-only source host/);
  await assert.rejects(fetchBytes('http://sam.gov/x.pdf'), /not a read-only source host/);
  assert.ok(READ_ONLY_HOSTS.every((h) => !/coinpay|mail|smtp/.test(h)));
});

test('human-only actions throw if anything asks for them', () => {
  for (const a of Object.keys(HUMAN_ONLY)) assert.throws(() => assertHumanOnly(a), (e) => e.code === 'human_only');
  assert.doesNotThrow(() => assertHumanOnly('read_rfp'));
});

test('no MCP tool submits, registers, signs, prices or emails', () => {
  for (const n of TOOL_NAMES) assert.ok(!/submit_proposal|register|sign|email|send|price|certify/.test(n) || n === 'resolve_intervention', n);
});

test('a proposal only becomes "submitted" when a person marks the submit card done', () => {
  S._reset();
  S.upsertSolicitation({ source: 't', ext_id: '1', title: 'Software', prefilter: 5 });
  const { id: pid } = S.saveProposal('t:1', { body: {}, markdown: 'x' });
  const { id } = S.queueIntervention({ key: 'submit_proposal:t:1', kind: 'submit_proposal', solicitation_id: 't:1', proposal_id: pid, title: 'Submit', body: 'b' });
  assert.equal(S.getProposal(pid).status, 'draft');
  S.resolveIntervention(id, { status: 'done', note: 'conf #123', by: 'sub-1' });
  assert.equal(S.getProposal(pid).status, 'submitted_by_human');
  assert.equal(S.getIntervention(id).resolved_by, 'sub-1');
  S.resolveIntervention(id, { status: 'dismissed' });
  assert.equal(S.getProposal(pid).status, 'declined');
  assert.throws(() => S.resolveIntervention(id, { status: 'submitted' }));
});
