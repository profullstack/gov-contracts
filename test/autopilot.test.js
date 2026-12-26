/**
 * Autopilot (the standing authorization). It removes the per-bid click without
 * removing the line: it still produces a real { by, at } authorization, it never
 * runs when off, it only picks bids that clear the guardrails, and a bid over the
 * price ceiling is left as a card instead of submitted.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';
process.env.GOV_OFFLINE = '1';

const { AUTOPILOT_DEFAULTS, normalizeAutopilot, standingAuthorization, isAutopilotAuth, assertAuthorized } = await import('../src/safety.js');
const S = await import('../src/store.js');
const AP = await import('../src/autopilot.js');

const future = new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10);

function bid(ext, { fit = 80, method = 'ai', niche = 5, url = 'https://buyer.gov/rfp', status = 'scored', due = future, org = null } = {}) {
  S.upsertSolicitation({ source: 't', ext_id: String(ext), title: `Software ${ext}`, url, due_at: due, prefilter: 5 });
  S.setSolicitation(`t:${ext}`, { fit: { method, score: fit }, fit_score: fit, niche_score: niche, status, url, due_at: due, org_id: org });
  return `t:${ext}`;
}

test('normalizeAutopilot coerces and clamps; defaults are off', () => {
  assert.equal(AUTOPILOT_DEFAULTS.enabled, false);
  const c = normalizeAutopilot({ enabled: 'on', min_fit: '150', max_price_usd: '', require_url: 'no', max_per_day: 0, max_concurrent: 99, orgs: ['a', 'b'] });
  assert.equal(c.enabled, true);
  assert.equal(c.min_fit, 100);
  assert.equal(c.max_price_usd, null); // blank = no ceiling
  assert.equal(c.require_url, false);
  assert.equal(c.max_per_day, 1);
  assert.equal(c.max_concurrent, 10);
  assert.deepEqual(c.orgs, ['a', 'b']);
  assert.equal(normalizeAutopilot({ max_price_usd: '25000' }).max_price_usd, 25000);
});

test('standingAuthorization throws when off or unauthorized, else gives an autopilot { by, at }', () => {
  assert.throws(() => standingAuthorization({ enabled: false }), (e) => e.code === 'autopilot_off');
  assert.throws(() => standingAuthorization({ enabled: true }), (e) => e.code === 'not_authorized');
  const a = standingAuthorization({ enabled: true, authorized_by: 'sub-1', authorized_at: new Date().toISOString() });
  assert.ok(a.by.startsWith('autopilot:'));
  assert.ok(isAutopilotAuth(a.by));
  // A standing authorization passes the same gate a click does.
  assert.doesNotThrow(() => assertAuthorized('submit_proposal', a));
});

test('setAutopilot records the authorizing operator on enable and clears it on disable', () => {
  S._reset();
  const on = AP.setAutopilot({ enabled: true, min_fit: 65 }, { by: 'sub-op' });
  assert.equal(on.enabled, true);
  assert.equal(on.authorized_by, 'sub-op');
  assert.ok(on.authorized_at);
  assert.equal(AP.getAutopilot().min_fit, 65);
  const off = AP.setAutopilot({ enabled: false }, { by: 'sub-op' });
  assert.equal(off.enabled, false);
  assert.equal(off.authorized_by, null);
  assert.equal(off.authorized_at, null);
});

test('eligibleForAutopilot honours the guardrails', () => {
  S._reset();
  const cfg = normalizeAutopilot({ enabled: true, min_fit: 70, require_url: true });
  const good = bid(1, { fit: 90 });
  bid(2, { fit: 50 });                 // below min_fit
  bid(3, { fit: 90, method: 'library' }); // not an AI score
  bid(4, { fit: 90, url: '' });        // no official link, require_url
  bid(5, { fit: 90, niche: 0 });       // out of niche
  bid(6, { fit: 90, due: '2000-01-01' }); // past due
  const ids = AP.eligibleForAutopilot(cfg).map((r) => r.id);
  assert.deepEqual(ids, [good]);
});

test('eligibleForAutopilot skips bids that already have a submission', () => {
  S._reset();
  const id = bid(1, { fit: 90 });
  assert.equal(AP.eligibleForAutopilot(normalizeAutopilot({ enabled: true })).length, 1);
  S.createSubmission({ solicitation_id: id, authorized_by: 'autopilot:sub-op' });
  assert.equal(AP.eligibleForAutopilot(normalizeAutopilot({ enabled: true })).length, 0);
});

test('eligibleForAutopilot can be limited to chosen organizations', () => {
  S._reset();
  const a = bid(1, { fit: 90, org: 'acme' });
  bid(2, { fit: 90, org: 'other' });
  const ids = AP.eligibleForAutopilot(normalizeAutopilot({ enabled: true, orgs: ['acme'] })).map((r) => r.id);
  assert.deepEqual(ids, [a]);
});

test('autosubmitTick does nothing when Autopilot is off', async () => {
  S._reset();
  bid(1, { fit: 90 });
  AP.setAutopilot({ enabled: false }, { by: 'sub-op' });
  const started = [];
  const r = await AP.autosubmitTick({ startSubmission: (id, auth) => { started.push({ id, auth }); return { id: `sub-${id}` }; } });
  assert.equal(r.enabled, false);
  assert.equal(r.started, 0);
  assert.equal(started.length, 0);
});

test('autosubmitTick submits eligible bids on the standing authorization, capped by max_concurrent', async () => {
  S._reset();
  bid(1, { fit: 95 });
  bid(2, { fit: 90 });
  bid(3, { fit: 85 });
  AP.setAutopilot({ enabled: true, min_fit: 70, max_concurrent: 2, max_per_day: 10 }, { by: 'sub-op' });
  const started = [];
  const r = await AP.autosubmitTick({ startSubmission: (id, auth) => { started.push({ id, auth }); return { id: `sub-${id}` }; } });
  assert.equal(r.started, 2); // concurrency cap, highest-fit first
  assert.deepEqual(started.map((x) => x.id), ['t:1', 't:2']);
  assert.ok(started.every((x) => isAutopilotAuth(x.auth.by)));
  assert.ok(started.every((x) => x.auth.by === 'autopilot:sub-op'));
});

test('autosubmitTick respects the per-day cap across existing submissions', async () => {
  S._reset();
  bid(1, { fit: 95 });
  bid(2, { fit: 90 });
  S.createSubmission({ solicitation_id: bid(9, { fit: 10, url: '' }), authorized_by: 'autopilot:sub-op' }); // one already today
  AP.setAutopilot({ enabled: true, min_fit: 70, max_concurrent: 9, max_per_day: 2 }, { by: 'sub-op' });
  const started = [];
  const r = await AP.autosubmitTick({ startSubmission: (id) => { started.push(id); return { id: `sub-${id}` }; } });
  assert.equal(r.started, 1); // 2/day minus the one already created
});

test('notify falls back to a log (no throw) when no webhook is set', async () => {
  const r = await AP.notify('hello', { env: {} });
  assert.equal(r.sent, false);
});
