import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { readFileSync } from 'node:fs';

process.env.DB_PATH = ':memory:';
process.env.GOV_OFFLINE = '1';

const { brand, MEDIA_KIT } = await import('../src/brand.js');
const { markdownToPdf, decodePng, textWidth } = await import('../src/pdf.js');
const { cleanForBuyer, finalMarkdown } = await import('../src/submit.js');
const { templateProposal } = await import('../src/propose.js');

/** Every text string drawn in a PDF (our content streams are uncompressed). */
const pdfText = (buf) => [...buf.toString('latin1').matchAll(/\((.*?)\) Tj/g)].map((m) => m[1]).join('\n');

const sol = { id: 'lacounty:1', agency: 'County of Los Angeles', number: 'APS-1', title: 'Case Management System' };

test('brand: media kit defaults, GOV_COMPANY contact, GOV_BRAND overrides', () => {
  const b = brand({});
  assert.equal(b.name, 'Profullstack, Inc.');
  assert.equal(b.tagline, 'Agentic engineering firm');
  assert.equal(b.colors.red, '#E02337');
  const c = brand({ GOV_COMPANY: JSON.stringify({ legal_name: 'Acme LLC', contact_email: 'a@acme.example', city: 'Austin', state: 'TX', website: 'https://acme.example/' }), GOV_BRAND: '{"tagline":"Builders","colors":{"red":"#112233"}}' });
  assert.equal(c.name, 'Acme LLC');
  assert.equal(c.email, 'a@acme.example');
  assert.equal(c.location, 'Austin, TX');
  assert.equal(c.website, 'acme.example');
  assert.equal(c.tagline, 'Builders');
  assert.equal(c.colors.red, '#112233');
  assert.equal(c.colors.magenta, MEDIA_KIT.colors.magenta);
});

test('logo PNG decodes to RGB + alpha of the right size', () => {
  const img = decodePng(readFileSync(MEDIA_KIT.logo));
  assert.ok(img.w > 100 && img.h > 50);
  assert.equal(inflateSync(img.rgb).length, img.w * img.h * 3);
  assert.equal(inflateSync(img.alpha).length, img.w * img.h);
});

test('PDF carries the letterhead, logo, running header and branded footer', () => {
  const md = `# Proposal: X\n\n## Cover letter\n\n${'Paragraph text. '.repeat(400)}\n\n| Item | Unit | Total |\n|---|---|---|\n| Build | lot | $1 |\n`;
  const pdf = markdownToPdf(md, { title: 'Proposal: X', brand: brand({}) });
  const s = pdf.toString('latin1');
  assert.ok(s.startsWith('%PDF-1.4'));
  assert.match(s, /\/Subtype \/Image/);
  assert.match(s, /\/SMask \d+ 0 R/);
  assert.match(s, /\/Author \(Profullstack, Inc\.\)/);
  const t = pdfText(pdf);
  assert.match(t, /Agentic engineering firm/);
  assert.match(t, /Los Gatos, California/);
  assert.match(t, /anthony@profullstack\.com/);
  assert.match(t, /Profullstack, Inc\.  \|  profullstack\.com/, 'footer');
  const pages = Number(/\/Count (\d+)/.exec(s)[1]);
  assert.ok(pages >= 2);
  assert.match(t, new RegExp(`Page ${pages} of ${pages}`));
  assert.match(t, /^Item$/m, 'table header is its own cell');
  assert.ok(!/\| Unit \|/.test(t), 'no raw pipes');
  // xref offsets point at objects
  const xref = Number(/startxref\n(\d+)/.exec(s)[1]);
  assert.equal(s.slice(xref, xref + 4), 'xref');
  for (const m of s.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)) assert.match(s.slice(Number(m[1]), Number(m[1]) + 12), /^\d+ 0 obj/);
});

test('helvetica widths: right alignment is exact', () => {
  assert.equal(textWidth('ii', 10), 4.44);
  assert.ok(textWidth('WW', 10, true) > textWidth('ii', 10, true));
});

test('template proposal: a real cover letter and summary, no instructions', () => {
  const p = templateProposal(sol, {});
  assert.match(p.cover_letter, /Profullstack, Inc\. is pleased to submit this proposal in response to APS-1/);
  assert.match(p.cover_letter, /Sincerely,\n\nAnthony Ettinger/);
  assert.ok(!/TO WRITE|who we are, why we fit/.test(p.cover_letter + p.executive_summary));
});

test('cleanForBuyer: old template instructions, signature placeholders and internal notes never reach a buyer', () => {
  const old = `# Proposal: X

- Buyer: County of Los Angeles
- Prepared by: AI draft, some sections template for Profullstack, Inc.

## Cover letter

 Letter to County of Los Angeles for APS-1: who we are, why we fit, point of contact.

## Executive summary

 Two or three sentences: the buyer's problem, our approach, why us.

## Technical approach

 Respond to each requirement in the solicitation, in its own order and wording.

Regards,
[NAME, TITLE]

## Price

160 hours at $150/hour (default estimate; no model answer).

## Required forms checklist

- [ ] Open the solicitation documents and list every required form here (none were named in the text the system could read).

## Compliance matrix

| Requirement | Response | Section |
|---|---|---|
| Provide a SaaS | | |
| Host it | Section 3 | 3 |
`;
  const out = cleanForBuyer(old, sol, brand({}));
  for (const bad of ['Prepared by', 'who we are', 'Two or three sentences', 'Respond to each requirement', '[NAME', 'no model answer', 'default estimate', 'Open the solicitation documents', 'Required forms checklist']) assert.ok(!out.includes(bad), bad);
  assert.match(out, /## Cover letter\n\nTo the County of Los Angeles evaluation committee:/);
  assert.match(out, /\n\n## Executive summary\n\nCounty of Los Angeles is seeking Case Management System\./);
  assert.match(out, /Regards,\nAnthony Ettinger\nFounder & CEO, Profullstack, Inc\./);
  assert.match(out, /\| Provide a SaaS \| See Technical approach \|/);
  assert.match(out, /\| Host it \| Section 3 \| 3 \|/, 'real answers untouched');
  assert.match(out, /\| Requirement \| Response \| Section \|/, 'header untouched');
});

test('finalMarkdown runs the buyer cleanup', () => {
  const proposal = { markdown: '> DRAFT\n# Proposal draft: X\n- Prepared by: template (no AI answer) for Profullstack, Inc.\n\n## Cover letter\n\n[TO WRITE] Letter to B for N: who we are, why we fit, point of contact.\n' };
  const md = finalMarkdown(sol, proposal, { lines: [{ item: 'All', unit: 'lot', qty: 1, unit_price: 5, total: 5 }], total: 5, basis: '1 hour (default estimate; no model answer).' }, { legal_name: 'Profullstack, Inc.' });
  assert.ok(!/Prepared by|who we are|no model answer/.test(md));
  assert.match(md, /is pleased to submit this proposal/);
});
