import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIGEST, LA_CSV, SAM_RESULT } from './fixtures.js';

const { parseMyGovWatch, parseDigest, levelOf } = await import('../src/sources/digest.js');
const { fromCsv, parseCsv, usDate } = await import('../src/sources/lacounty.js');
const { fromSearch, noticeUrl } = await import('../src/sources/sam.js');

test('MyGovWatch digest: buyer, title (wrapped lines joined), due date, level; no links kept', () => {
  const rows = parseMyGovWatch(DIGEST);
  assert.equal(rows.length, 4);
  const fitsm = rows.find((r) => /Firearms/.test(r.title));
  assert.equal(fitsm.title, 'Rfi 26-209: Firearms Information Technology Systems Modernization (Fitsm) - Solutions Integrator');
  assert.equal(fitsm.agency, 'State of California');
  assert.equal(fitsm.level, 'state');
  assert.equal(fitsm.region, 'CA');
  assert.equal(fitsm.notice_type, 'Request for Information');
  assert.match(fitsm.due_at, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(rows.find((r) => /Redwood/.test(r.agency)).level, 'city');
  assert.equal(rows.find((r) => /Yolo/.test(r.agency)).level, 'county');
  for (const r of rows) assert.equal(r.url, null);
  // Same digest twice -> same ids (dedupe across forwards).
  assert.deepEqual(parseMyGovWatch(DIGEST).map((r) => r.ext_id), rows.map((r) => r.ext_id));
});

test('parseDigest strips links and uses no model for a known layout', async () => {
  const r = await parseDigest(DIGEST + '\nhttps://tracker.example.com/click?u=1', { ai: { generateObject: () => { throw new Error('should not be called'); } } });
  assert.equal(r.parser, 'mygovwatch');
  assert.equal(r.solicitations.length, 4);
});

test('parseDigest falls back to a model for an unknown layout', async () => {
  const ai = { generateObject: async () => ({ object: { solicitations: [{ buyer: 'City of Testville, CA', title: 'Website redesign RFP', due_date: '2099-01-02', number: null }] } }) };
  const r = await parseDigest('Some other newsletter format listing a website redesign.', { ai });
  assert.equal(r.parser, 'ai');
  assert.equal(r.solicitations[0].due_at, '2099-01-02');
  assert.equal(r.solicitations[0].level, 'city');
});

test('levelOf', () => {
  assert.equal(levelOf('State of California'), 'state');
  assert.equal(levelOf('San Mateo County, CA'), 'county');
  assert.equal(levelOf('Lake Forest, CA'), 'city');
});

test('LA County CSV: quoted multi-line fields, closed bids dropped, contacts, ids from biddocidi', () => {
  assert.equal(parseCsv('a,"b ""c""",d\n1,2,3\n')[0][1], 'b "c"');
  assert.equal(usDate('12/09/2026 12:00PM'), '2026-12-09');
  const rows = fromCsv(LA_CSV);
  assert.equal(rows.length, 2);
  const aps = rows.find((r) => r.ext_id === '50513');
  assert.equal(aps.level, 'county');
  assert.equal(aps.agency, 'County of Los Angeles / Aging and Disabilities');
  assert.match(aps.description, /SaaS case management system, with data migration, training,\nhosting/);
  assert.equal(aps.contacts[0].email, 'buyer2@example.gov');
  assert.ok(aps.prefilter > 0);
  assert.equal(rows.find((r) => r.ext_id === '50631').prefilter, 0, 'gift cards are not a fit');
});

test('SAM search result mapping; awards, cancelled and past-due are dropped', () => {
  const s = fromSearch(SAM_RESULT());
  assert.equal(s.source, 'sam');
  assert.equal(s.url, noticeUrl('abc123def456'));
  assert.equal(s.agency, 'VETERANS AFFAIRS, DEPARTMENT OF / TECHNOLOGY ACQUISITION CENTER');
  assert.equal(s.description, 'The VA needs a vulnerability scanning software solution & support.');
  assert.ok(s.prefilter > 0);
  assert.equal(fromSearch(SAM_RESULT({ type: { code: 'a', value: 'Award Notice' } })), null);
  assert.equal(fromSearch(SAM_RESULT({ isCanceled: true })), null);
  assert.equal(fromSearch(SAM_RESULT({ responseDate: '2020-01-01T00:00:00Z' })), null);
  assert.equal(fromSearch(SAM_RESULT({ organizationHierarchy: null })).agency, null);
});
