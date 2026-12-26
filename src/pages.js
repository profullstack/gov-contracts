/**
 * Server-rendered pages (no client framework). The queue cards follow myna's
 * manual hand-off cards: what to do, the exact text to paste, a link to open,
 * and Done / Dismiss with a note.
 */
import { footerHtml } from '@profullstack/footer';
import { HUMAN_ONLY, NEEDS_AUTHORIZATION } from './safety.js';
import { SITE } from './auth.js';
import { VERSION } from './version.js';

const HOST = new URL(SITE).host;
export const h = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

let pitFooter = { html: '', at: 0 };
/** pit.world network footer (pit.world, *.pit.world and Moshpit names). Server-side, cached 1 h, 3 s timeout, nothing on error. */
async function pitWorldFooter() {
  if (process.env.GOV_OFFLINE === '1') return '';
  if (Date.now() - pitFooter.at < 3600_000) return pitFooter.html;
  try {
    const r = await fetch(`https://pit.world/snippets/footer.html?site=${encodeURIComponent(HOST)}`, { signal: AbortSignal.timeout(3000) });
    if (r.ok) pitFooter = { html: await r.text(), at: Date.now() };
    else pitFooter.at = Date.now() - 3000_000;
  } catch {
    pitFooter.at = Date.now() - 3000_000;
  }
  return pitFooter.html;
}

let ringFooter = { html: '', at: 0 };
/** Site links + the Profullstack webring row (server-rendered). */
async function siteFooter() {
  if (ringFooter.html && Date.now() - ringFooter.at < 900_000) return ringFooter.html;
  const fallback = '<footer class="foot"><p>gov.procurement · <a href="/docs">Docs</a> · <a href="/llms.txt">llms.txt</a></p></footer>';
  if (process.env.GOV_OFFLINE === '1') return fallback;
  try {
    const html = await footerHtml({
      site: SITE,
      name: 'gov.procurement',
      since: 2026,
      links: [
        { label: 'Docs', href: '/docs' },
        { label: 'MCP', href: '/docs#mcp' },
        { label: 'llms.txt', href: '/llms.txt' },
        { label: 'Source', href: 'https://github.com/profullstack/gov-contracts' },
      ],
    });
    ringFooter = { html, at: Date.now() };
  } catch {
    ringFooter = { html: fallback, at: Date.now() - 600_000 };
  }
  return ringFooter.html;
}

const CSS = `
:root{--bg:#0c0f14;--fg:#e8edf4;--mute:#97a3b3;--acc:#ffb547;--acc2:#6cc6ff;--card:#141922;--line:#263041;--ok:#5be08a;--bad:#ff7a7a}
@media (prefers-color-scheme: light){:root{--bg:#f7f8fb;--fg:#121722;--mute:#566173;--acc:#b86b00;--acc2:#0b6fb0;--card:#fff;--line:#dde3ec;--ok:#167a3e;--bad:#b42323}}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
a{color:var(--acc2)}code,pre,textarea{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13.5px}
header.top,main{max-width:1100px;margin:0 auto;padding:0 16px}
header.top{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding-top:16px;padding-bottom:6px}
.brand{font-weight:800;font-size:20px;text-decoration:none;color:var(--fg)}.brand span{color:var(--acc)}
nav a{margin-left:14px;text-decoration:none}
h1{font-size:clamp(26px,4.6vw,42px);line-height:1.12;margin:26px 0 10px}h2{margin:28px 0 10px}
.lede{color:var(--mute);font-size:18px;max-width:780px}
.pill{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:1px 9px;font-size:12px;color:var(--mute);margin-right:4px}
.pill.fit{color:var(--bg);background:var(--acc);border-color:var(--acc);font-weight:700}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:18px 0}
.stat{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px}.stat b{display:block;font-size:26px}.stat span{color:var(--mute);font-size:13px}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{border-bottom:1px solid var(--line);padding:8px;text-align:left;vertical-align:top}th{color:var(--mute);font-weight:600}
.tw{overflow-x:auto}
.cards{display:grid;gap:14px;margin:16px 0}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px}
.card .eyebrow{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--acc);font-weight:700}
.card h3{margin:4px 0 8px;font-size:18px}.card .meta{color:var(--mute);font-size:13px;margin-bottom:8px}
.card ol,.card ul{margin:6px 0 10px 20px;padding:0}
.card textarea{width:100%;min-height:180px;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:10px;padding:10px}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px}
button,.btn{background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:9px;padding:8px 13px;font:inherit;cursor:pointer;text-decoration:none;display:inline-block}
.btn.primary,button.primary{background:var(--acc);color:#111;border-color:var(--acc);font-weight:700}
input[type=text],input[type=search],select{background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:9px;padding:8px 10px;font:inherit}
.note{color:var(--mute);font-size:14px}.warn{border-left:4px solid var(--acc);padding:8px 12px;background:var(--card);border-radius:8px}
.err{color:var(--bad)}.ok{color:var(--ok)}
pre{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px;overflow:auto;white-space:pre-wrap}
.foot{max-width:1100px;margin:40px auto 0;padding:0 16px;color:var(--mute)}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0}.chips a{text-decoration:none}.pill.niche{color:var(--acc2);border-color:var(--acc2)}
.niche-row{display:grid;grid-template-columns:auto 1fr;gap:6px 12px;align-items:start;border-top:1px solid var(--line);padding:10px 0}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px 14px;margin:8px 0}.fld{display:flex;flex-direction:column;gap:3px;font-size:14px}.fld span{color:var(--mute)}.fld em{font-style:normal;font-size:11px;border:1px solid var(--line);border-radius:999px;padding:0 6px;margin-left:4px}.fld input[type=text]{width:100%}.fld.wide{grid-column:1/-1}.fld input[type=checkbox]{align-self:flex-start;width:18px;height:18px}h3{margin:18px 0 6px;font-size:16px}
textarea.kw{width:100%;min-height:60px;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:9px;padding:8px}
`;

async function layout({ title, description, path = '/', signedIn = null }, body) {
  const [site, pit] = await Promise.all([siteFooter(), pitWorldFooter()]);
  const auth = signedIn ? `<a href="/queue">Queue</a><a href="/signout">Sign out</a>` : `<a href="/signin?next=/queue">Sign in with CoinPay</a>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${h(title)}</title>
<meta name="description" content="${h(description)}">
<link rel="canonical" href="${h(SITE.replace(/\/$/, '') + path)}">
<meta property="og:title" content="${h(title)}"><meta property="og:description" content="${h(description)}"><meta property="og:site_name" content="gov.procurement">
<meta name="theme-color" content="#0c0f14">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="alternate" type="text/plain" href="/llms.txt" title="llms.txt">
<style>${CSS}</style>
<script type="module" data-webmcp src="https://cdn.jsdelivr.net/npm/@profullstack/webmcp@0.2.1/src/embed.js" data-mcp="/mcp" data-pages='{"home":"/","solicitations":"/solicitations","docs":"/docs"}'></script>
</head>
<body>
<header class="top"><a class="brand" href="/">gov<span>.procurement</span></a><nav><a href="/solicitations">Solicitations</a><a href="/profile">Organizations</a><a href="/docs">Docs</a>${auth}</nav></header>
<main>${body}</main>
${site}
${pit}
<script>if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});</script>
</body>
</html>`;
}

/** Tiny markdown for card bodies: paragraphs, numbered and bullet lists. */
export function mdLite(text) {
  const out = [];
  let list = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    const num = /^\d+\.\s+(.*)$/.exec(line);
    const bul = /^[-*]\s+(.*)$/.exec(line);
    if (num) { if (list !== 'ol') { close(); out.push('<ol>'); list = 'ol'; } out.push(`<li>${h(num[1])}</li>`); }
    else if (bul) { if (list !== 'ul') { close(); out.push('<ul>'); list = 'ul'; } out.push(`<li>${h(bul[1])}</li>`); }
    else if (!line) close();
    else { close(); out.push(`<p>${h(line)}</p>`); }
  }
  close();
  return out.join('');
}

const nichePills = (s) => (Array.isArray(s.niches) && s.niches.length ? `<div>${s.niches.slice(0, 3).map((n) => `<span class="pill niche">${h(n)}</span>`).join('')}</div>` : '');
const fitPill = (s) => (s.fit_score != null ? `<span class="pill fit" title="fit score">${h(s.fit_score)}</span>` : '');
const due = (d) => (d ? h(String(d).slice(0, 10)) : '');

const SUB_LABEL = { queued: 'Starting', drafting: 'Drafting', pricing: 'Pricing', browser: 'Opening browser', registering: 'Registering', submitting: 'Submitting', waiting_human: 'Needs you', submitted: 'Submitted', failed: 'Failed', cancelled: 'Cancelled' };

/** The one-click Submit button, or where the last submission stands. */
export function submitCell(s, sub) {
  const done = sub && sub.status === 'submitted';
  const live = sub && !['submitted', 'failed', 'cancelled'].includes(sub.status);
  if (done || live) return `<a class="btn${sub.status === 'waiting_human' ? ' primary' : ''}" href="/submissions/${h(sub.id)}">${h(SUB_LABEL[sub.status] || sub.status)}</a>`;
  return `<form method="post" action="/s/${encodeURIComponent(s.id)}/submit"><button class="primary" title="AI agents register on the portal if needed and submit this bid on a c0mpute browser">Submit</button></form>${sub ? `<a class="note" href="/submissions/${h(sub.id)}">last: ${h(sub.status)}</a>` : ''}`;
}

function solTable(rows, { showFit, subs = {}, orgNames = null }) {
  if (!rows.length) return '<p class="note">Nothing here yet. The first ingest runs a minute after start; sources refresh every 6 hours.</p>';
  return `<div class="tw"><table><thead><tr>${showFit ? '<th>Fit</th>' : ''}<th>Solicitation</th><th>Buyer</th><th>Due</th><th>Source</th>${showFit ? '<th></th>' : ''}</tr></thead><tbody>${rows
    .map((s) => `<tr>${showFit ? `<td>${fitPill(s) || `<span class="pill">${h(s.status)}</span>`}</td>` : ''}<td><a href="/s/${encodeURIComponent(s.id)}">${h(s.title)}</a>${s.number ? `<div class="note">${h(s.number)}</div>` : ''}${nichePills(s)}${orgNames && s.org_id && orgNames[s.org_id] ? `<div class="note">for ${h(orgNames[s.org_id])}</div>` : ''}</td><td>${h(s.agency || '')}<div class="note">${h(s.level || '')}${s.region ? ' · ' + h(s.region) : ''}</div></td><td>${due(s.due_at)}</td><td>${h(s.source)}</td>${showFit ? `<td>${submitCell(s, subs[s.id])}</td>` : ''}</tr>`)
    .join('')}</tbody></table></div>`;
}

export async function homePage({ stats, top, signedIn, isOperator, error, subs = {} }) {
  const body = `
${error ? `<p class="warn err">${h(error)}</p>` : ''}
<h1>Government contracts, read, drafted and submitted in one click.</h1>
<p class="lede">gov.procurement watches federal, state, county and city bid sources, reads each RFP, scores how well it fits what we do (software, security, automation, hardware rental), drafts a compliant proposal, and on an operator's click AI agents on a c0mpute browser price it, register on the vendor portal and submit it. Steps only a person can do (CAPTCHAs, ID verification, codes) hand over the live browser.</p>
<div class="stats">
<div class="stat"><b>${h(stats.open_solicitations)}</b><span>open solicitations</span></div>
<div class="stat"><b>${h(stats.in_niche ?? 0)}</b><span>in our niches</span></div>
<div class="stat"><b>${h(stats.by_status?.scored || 0)}</b><span>scored, not drafted</span></div>
<div class="stat"><b>${h(stats.drafts)}</b><span>proposal drafts</span></div>
<div class="stat"><b>${h(stats.interventions_open)}</b><span>waiting on a person</span></div>
</div>
<p class="warn"><b>Only on an operator's click:</b> ${Object.values(NEEDS_AUTHORIZATION).join('; ')}. <b>Always a person:</b> ${Object.values(HUMAN_ONLY).join('; ')}.</p>
<h2>${isOperator ? 'Best fits in our niches' : 'Recently found in our niches'}</h2>
<p class="note">Niches are read from our own website. <a href="/profile">See or change them</a>.</p>
${solTable(top, { showFit: isOperator, subs })}
<p><a class="btn" href="/solicitations">All open solicitations</a> ${signedIn ? '<a class="btn primary" href="/queue">Open the queue</a>' : '<a class="btn primary" href="/signin?next=/queue">Sign in with CoinPay</a>'}</p>
<h2>Every surface</h2>
<p>HTTP API at <code>/api/v1</code>, MCP at <code>/mcp</code>, CLI and TUI: <code>npx @profullstack/gov-contracts</code> (or <code>curl -fsSL ${h(SITE)}install.sh | sh</code>), and this page installs as an app. Public reads are free (60 a minute); past that a $1 USDC day pass over CoinPay / x402.</p>`;
  return layout({ title: 'gov.procurement: government contract opportunities, read and drafted', description: 'Find federal, state and local government contract opportunities, read the RFP, score the fit and draft a proposal. One click submits it with AI agents.', signedIn }, body);
}

export async function solicitationsPage({ rows, q, level, source, niche = 'in', niches = [], org = '', orgs = [], profile, signedIn, isOperator, subs = {} }) {
  const opt = (v, cur, label) => `<option value="${h(v)}"${v === cur ? ' selected' : ''}>${h(label)}</option>`;
  const body = `<h1>Open solicitations</h1>
<p class="note">${niche === 'all' ? 'Every open bid.' : niche === 'in' ? `Only bids in ${org ? `${h(orgs.find((x) => x.id === org)?.name || org)}'s` : 'our'} niches${profile?.domain ? `, read from <a href="/profile${org ? `?org=${encodeURIComponent(org)}` : ''}">${h(profile.domain)}</a>` : ` (<a href="/profile${org ? `?org=${encodeURIComponent(org)}` : ''}">edit</a>)`}.` : niche === 'out' ? 'Bids outside our niches.' : `Niche: ${h(niche)}.`}</p>
<form class="row" method="get" action="/solicitations">
${orgs.length > 1 ? `<select name="org" aria-label="Organization">${opt('', org, 'Every organization')}${orgs.map((x) => opt(x.id, org, `${x.name} (${x.open_bids})`)).join('')}</select>` : ''}
<select name="niche" aria-label="Niche">${opt('in', niche, 'Our niches')}${niches.map((n) => opt(n.niche, niche, `${n.niche} (${n.n})`)).join('')}${opt('out', niche, 'Outside our niches')}${opt('all', niche, 'Everything')}</select>
<input type="search" name="q" value="${h(q || '')}" placeholder="software, permit, cybersecurity..." aria-label="Search">
<select name="level" aria-label="Level">${opt('', level || '', 'Any level')}${['federal', 'state', 'county', 'city'].map((l) => opt(l, level, l)).join('')}</select>
<select name="source" aria-label="Source">${opt('', source || '', 'Any source')}${['sam', 'lacounty', 'digest'].map((l) => opt(l, source, l)).join('')}</select>
<button class="primary">Search</button></form>
${solTable(rows, { showFit: isOperator, subs, orgNames: orgs.length > 1 ? Object.fromEntries(orgs.map((x) => [x.id, x.name])) : null })}`;
  return layout({ title: 'Open solicitations · gov.procurement', description: 'Open government contract opportunities.', path: '/solicitations', signedIn }, body);
}

export async function solicitationPage({ s, docs, proposal, isOperator, signedIn, sub = null }) {
  const contacts = (s.contacts || []).map((c) => `${h(c.name || '')}${c.email ? ` &lt;${h(c.email)}&gt;` : ''}${c.phone ? ` ${h(c.phone)}` : ''}`).join('<br>');
  const fit = isOperator && s.fit
    ? `<div class="card"><div class="eyebrow">Fit ${h(s.fit_score)}/100 · ${h(s.fit.verdict || '')} · ${h(s.fit.method || '')}</div><p>${h(s.fit.summary || '')}</p>
${s.fit.why?.length ? `<b>Why</b><ul>${s.fit.why.map((x) => `<li>${h(x)}</li>`).join('')}</ul>` : ''}
${s.fit.risks?.length ? `<b>Risks</b><ul>${s.fit.risks.map((x) => `<li>${h(x)}</li>`).join('')}</ul>` : ''}
${s.fit.requirements?.length ? `<b>Requirements</b><ul>${s.fit.requirements.map((x) => `<li>${h(x)}</li>`).join('')}</ul>` : ''}
${s.fit.forms?.length ? `<b>Forms</b><ul>${s.fit.forms.map((x) => `<li>${h(x)}</li>`).join('')}</ul>` : ''}</div>`
    : '';
  const draftBtn = isOperator ? `<div class="card"><div class="eyebrow">Submit</div>
<p class="note">One click: AI agents draft (if needed), price at our rate, register on the vendor portal if we are not on it, and submit on a c0mpute browser. Watch it live; the agent hands you the browser only for CAPTCHAs, ID verification or codes. Leave the price empty to let the agent price it.</p>
${sub && !['failed', 'cancelled'].includes(sub.status) ? `<p><a class="btn primary" href="/submissions/${h(sub.id)}">${h(SUB_LABEL[sub.status] || sub.status)}${sub.confirmation ? `: ${h(sub.confirmation)}` : ''}</a></p>` : `<form method="post" action="/s/${encodeURIComponent(s.id)}/submit" class="row"><input type="text" name="price" inputmode="decimal" placeholder="Price (optional, USD)" aria-label="Price in USD" style="max-width:200px"><button class="primary">Submit</button>${sub ? `<a class="note" href="/submissions/${h(sub.id)}">last attempt: ${h(sub.status)}</a>` : ''}</form>`}
</div>
<form method="post" action="/s/${encodeURIComponent(s.id)}/draft" class="row"><button>${proposal ? 'Draft again' : 'Draft a proposal'}</button>${proposal ? `<a class="btn" href="/p/${h(proposal.id)}">Proposal v${h(proposal.version)} (${h(proposal.status)})</a>` : ''}</form>` : '';
  const body = `<p class="note"><a href="/solicitations">Solicitations</a> / ${h(s.source)}</p>
<h1>${h(s.title)}</h1>
<p><span class="pill">${h(s.level || '')}</span><span class="pill">${h(s.notice_type || 'notice')}</span>${s.set_aside ? `<span class="pill">${h(s.set_aside)}</span>` : ''}${s.naics ? `<span class="pill">NAICS ${h(s.naics)}</span>` : ''}</p>
<table><tbody>
<tr><th>Buyer</th><td>${h(s.agency || '')}</td></tr>
<tr><th>Number</th><td>${h(s.number || 'n/a')}</td></tr>
<tr><th>Due</th><td>${h(s.due_at || 'n/a')}</td></tr>
<tr><th>Official page</th><td>${s.url ? `<a href="${h(s.url)}" rel="noopener" target="_blank">${h(s.url)}</a>` : 'Not linked: find it on the buyer\'s procurement page.'}</td></tr>
${contacts ? `<tr><th>Contacts</th><td>${contacts}</td></tr>` : ''}
</tbody></table>
${fit}${draftBtn}
<h2>Notice</h2><pre>${h((s.description || '').slice(0, 8000))}</pre>
${docs.length ? `<h2>Documents read</h2><ul>${docs.map((d) => `<li>${d.url ? `<a href="${h(d.url)}" rel="noopener" target="_blank">${h(d.name || d.url)}</a>` : h(d.name || '')} <span class="note">${h(d.kind)}${d.text_chars ? ` · ${h(d.text_chars)} chars read` : ''}${d.error ? ` · <span class="err">${h(d.error)}</span>` : ''}</span></li>`).join('')}</ul>` : ''}`;
  return layout({ title: `${s.title} · gov.procurement`, description: `${s.agency || ''} solicitation ${s.number || ''}, due ${s.due_at || 'n/a'}.`, path: `/s/${encodeURIComponent(s.id)}`, signedIn }, body);
}

const KIND_LABEL = {
  submit_proposal: 'Review and submit',
  set_price: 'Set the price',
  sign_or_certify: 'Sign / certify',
  register_vendor: 'Vendor registration',
  decide_bid: 'Bid or no bid',
  browser_handoff: 'Agent needs you',
  configure_source: 'Source setup',
};

/** Cards the one-click Submit does for you: agents draft, price, register, certify and submit. */
const AGENT_KINDS = new Set(['submit_proposal', 'set_price', 'sign_or_certify', 'register_vendor', 'decide_bid']);

/** Submit with agents, on a card: the price box, or where the running submission stands. */
function agentSubmit(iv, sub) {
  const live = sub && !['failed', 'cancelled'].includes(sub.status);
  if (live) return `<a class="btn primary" href="/submissions/${h(sub.id)}">${h(SUB_LABEL[sub.status] || sub.status)}${sub.confirmation ? `: ${h(sub.confirmation)}` : ''}</a>`;
  return `<form method="post" action="/s/${encodeURIComponent(iv.solicitation_id)}/submit" class="row" title="AI agents draft if needed, price it, register on the vendor portal, certify and submit on a c0mpute browser">
<input type="text" name="price" inputmode="decimal" placeholder="Price (optional, USD)" aria-label="Price in USD" style="max-width:190px">
<button class="primary">Automate: submit with agents</button>${sub ? `<a class="note" href="/submissions/${h(sub.id)}">last attempt: ${h(sub.status)}</a>` : ''}</form>`;
}

export function cardHtml(iv, sub = null) {
  const resolved = iv.status !== 'open';
  const automate = !resolved && iv.solicitation_id && AGENT_KINDS.has(iv.kind) ? agentSubmit(iv, sub) : '';
  return `<article class="card" id="iv-${h(iv.id)}">
<div class="eyebrow">${h(KIND_LABEL[iv.kind] || iv.kind)}${iv.due_at ? ` · due ${due(iv.due_at)}` : ''}${iv.fit_score != null ? ` · fit ${h(iv.fit_score)}` : ''}${resolved ? ` · ${h(iv.status)}` : ''}</div>
<h3>${h(iv.title)}</h3>
${Array.isArray(iv.niches) && iv.niches.length ? `<div>${iv.niches.slice(0, 3).map((n) => `<span class="pill niche">${h(n)}</span>`).join('')}</div>` : ''}
${iv.org_name ? `<div class="note">Bidding as ${h(iv.org_name)}</div>` : ''}
${iv.agency ? `<div class="meta">${h(iv.agency)}${iv.number ? ` · ${h(iv.number)}` : ''}${iv.solicitation_id ? ` · <a href="/s/${encodeURIComponent(iv.solicitation_id)}">solicitation</a>` : ''}${iv.proposal_id ? ` · <a href="/p/${h(iv.proposal_id)}">proposal</a>` : ''}</div>` : ''}
${mdLite(iv.body)}
${iv.copy_text ? `<textarea readonly id="copy-${h(iv.id)}" aria-label="Text to copy">${h(iv.copy_text)}</textarea><div class="note">${h(iv.copy_text.length)} characters</div>` : ''}
<div class="row">
${iv.copy_text ? `<button type="button" data-copy="copy-${h(iv.id)}">Copy</button>` : ''}
${iv.open_url ? `<a class="btn" href="${h(iv.open_url)}" target="_blank" rel="noopener">Open</a>` : ''}
${iv.kind === 'decide_bid' && !resolved ? `<form method="post" action="/s/${encodeURIComponent(iv.solicitation_id)}/draft"><button>Draft it</button></form>` : ''}
</div>
${automate}
${resolved ? `<p class="note">${h(iv.status)} ${iv.resolved_at ? h(iv.resolved_at.slice(0, 16).replace('T', ' ')) : ''}${iv.note ? `: ${h(iv.note)}` : ''}</p>
<form method="post" action="/queue/${h(iv.id)}"><input type="hidden" name="status" value="open"><button>Reopen</button></form>` : `<form method="post" action="/queue/${h(iv.id)}" class="row">
<input type="text" name="note" placeholder="${iv.kind === 'submit_proposal' ? 'Confirmation number' : iv.kind === 'register_vendor' ? 'UEI / vendor number' : 'Note'}" aria-label="Note" style="flex:1;min-width:200px">
<button class="primary" name="status" value="done">Mark done</button><button name="status" value="dismissed">Dismiss</button></form>`}
</article>`;
}

const COPY_JS = `<script>document.addEventListener('click',e=>{const b=e.target.closest('[data-copy]');if(!b)return;const t=document.getElementById(b.dataset.copy);navigator.clipboard.writeText(t.value).then(()=>{b.textContent='Copied';setTimeout(()=>b.textContent='Copy',1500)})});</script>`;

export async function queuePage({ items, status, counts, niche = 'in', org = '', orgs = [], hidden = 0, niches = [], profile, account, subs = {}, autopilot = null, autopilotEligible = null, autopilotNotice = '' }) {
  const qs = (o) => new URLSearchParams({ status, niche, ...(org ? { org } : {}), ...o }).toString();
  const orgChip = (v, label) => `<a class="pill${org === v ? ' fit' : ''}" href="/queue?${new URLSearchParams({ status, niche: 'in', ...(v ? { org: v } : {}) })}">${h(label)}</a>`;
  const orgName = Object.fromEntries(orgs.map((x) => [x.id, x.name]));
  const tab = (v, label) => `<a class="btn${status === v ? ' primary' : ''}" href="/queue?${qs({ status: v })}">${label}${counts[v] != null ? ` (${counts[v]})` : ''}</a>`;
  const chip = (v, label) => `<a class="pill${niche === v ? ' fit' : ''}" href="/queue?${qs({ niche: v })}">${h(label)}</a>`;
  const ap = autopilot;
  const ck = (on) => (on ? ' checked' : '');
  const autopilotPanel = ap ? `<details id="autopilot" class="card"${ap.enabled ? ' open' : ''} style="padding:14px 16px;margin:12px 0">
<summary style="cursor:pointer;font-weight:600">Autopilot — submit without a per-bid click ${ap.enabled ? '<span class="pill fit">ON</span>' : '<span class="pill">off</span>'}</summary>
${autopilotNotice === 'saved' ? '<p class="note ok">Saved.</p>' : autopilotNotice ? `<p class="warn">${h(autopilotNotice)}</p>` : ''}
<p class="note">A standing authorization. When on, the pipeline submits every drafted bid that clears the guardrails below — no click — with the same agents on a c0mpute browser. Governments still impose steps no software can do (CAPTCHA, Login.gov ID, 2FA codes, fees, wet signatures); on those the run hands you the live browser and, if a webhook is set, pushes a notification. A bid priced over your ceiling is never auto-submitted — it waits as a card.</p>
${ap.enabled ? `<p class="note ok">On since ${h(String(ap.authorized_at || '').slice(0, 16).replace('T', ' '))} UTC, authorized by ${h(ap.authorized_by || 'operator')}.${autopilotEligible != null ? ` <b>${h(autopilotEligible)}</b> bid${autopilotEligible === 1 ? '' : 's'} clear the guardrails right now.` : ''}</p>` : ''}
<form method="post" action="/autopilot">
<div class="grid2">
<label class="fld"><span>Autopilot</span><span><input type="checkbox" name="enabled" value="on"${ck(ap.enabled)}> submit bids automatically</span></label>
<label class="fld"><span>Minimum fit score (0–100)</span><input type="number" name="min_fit" min="0" max="100" value="${h(ap.min_fit)}"></label>
<label class="fld"><span>Price ceiling (USD, blank = none)</span><input type="number" name="max_price_usd" min="0" step="1000" value="${h(ap.max_price_usd ?? '')}" placeholder="50000"></label>
<label class="fld"><span>Only bids with an official link</span><span><input type="checkbox" name="require_url" value="on"${ck(ap.require_url)}> (email/mail-only stay a card)</span></label>
<label class="fld"><span>Max submissions per day</span><input type="number" name="max_per_day" min="1" max="100" value="${h(ap.max_per_day)}"></label>
<label class="fld"><span>Max running at once</span><input type="number" name="max_concurrent" min="1" max="10" value="${h(ap.max_concurrent)}"></label>
<label class="fld"><span>Notify on a human handoff</span><span><input type="checkbox" name="notify" value="on"${ck(ap.notify)}> (GOV_NOTIFY_WEBHOOK)</span></label>
<label class="fld"><span>Only these organizations (ids, comma-separated; blank = all)</span><input type="text" name="orgs" value="${h((ap.orgs || []).join(', '))}" placeholder="all"></label>
</div>
<p class="row"><button class="primary">Save Autopilot</button></p>
</form></details>` : '';
  const body = `<h1>Interventions</h1>
<p class="lede">What is waiting on a decision. On any bid card, <b>Automate: submit with agents</b> hands the whole job to AI agents on a c0mpute browser: draft, price (or yours), vendor registration, certification, submission. Your click is the authorization; they hand you the live browser only for CAPTCHAs, ID checks and codes. Or turn on <a href="#autopilot">Autopilot</a> to drop the per-bid click entirely. Signed in as ${h(account?.name || 'operator')}. <a href="/submissions">Submissions</a></p>
${autopilotPanel}
${orgs.length > 1 ? `<div class="chips">${orgChip('', 'Every organization')}${orgs.map((x) => orgChip(x.id, x.name)).join('')}</div>` : ''}
<div class="chips">${chip('in', 'Our niches')}${niches.slice(0, 10).map((n) => chip(n.niche, n.niche)).join('')}${chip('all', 'Everything')}</div>
${hidden > 0 ? `<p class="note">${h(hidden)} card${hidden === 1 ? '' : 's'} outside ${niche === 'in' ? 'our niches' : h(niche)} hidden. <a href="/queue?${qs({ niche: 'all' })}">Show everything</a> or <a href="/profile">change the niches</a> (read from ${h(profile?.domain || 'our site')}).</p>` : ''}
<div class="row">${tab('open', 'Open')}${tab('done', 'Done')}${tab('dismissed', 'Dismissed')}${tab('all', 'All')}</div>
<div class="cards">${items.length ? items.map((iv) => cardHtml({ ...iv, org_name: orgs.length > 1 ? orgName[iv.org_id] : null }, subs[iv.solicitation_id] || null)).join('') : '<p class="note">Nothing waiting on you.</p>'}</div>${COPY_JS}`;
  return layout({ title: 'Queue · gov.procurement', description: 'Human intervention queue.', path: '/queue', signedIn: account }, body);
}

export async function proposalPage({ p, s, account }) {
  const body = `<p class="note"><a href="/s/${encodeURIComponent(s.id)}">${h(s.title)}</a> / proposal v${h(p.version)}</p>
<h1>Proposal draft v${h(p.version)} <span class="pill">${h(p.status)}</span></h1>
<p class="note">${h(p.body?.method === 'template' ? 'Template (no AI answer)' : `AI draft${p.provider ? ` via ${p.provider}` : ''}`)} · ${h(p.created_at.slice(0, 16).replace('T', ' '))} · <a href="/p/${h(p.id)}.md">Download .md</a></p>
<div class="row"><button type="button" data-copy="pmd">Copy markdown</button></div>
<textarea id="pmd" readonly style="width:100%;min-height:70vh;background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:10px;padding:12px">${h(p.markdown)}</textarea>${COPY_JS}`;
  return layout({ title: `Proposal: ${s.title}`, description: 'Proposal draft', path: `/p/${p.id}`, signedIn: account }, body);
}

export async function profilePage({ p, org, orgs = [], fields = [], counts = [], pages, running, library, isOperator, signedIn, notice }) {
  const o = encodeURIComponent(org.id);
  const vias = pages.reduce((a, x) => ({ ...a, [x.via]: (a[x.via] || 0) + 1 }), {});
  const n = Object.fromEntries(counts.map((r) => [r.niche, r.n]));
  const shown = p.niches.filter((x) => x.name !== 'Not set yet');
  const niches = shown.length ? p.niches.map((x, i) => (x.name === 'Not set yet' ? '' : isOperator
    ? `<div class="niche-row"><input type="checkbox" name="enabled" value="${i}" id="n${i}"${x.enabled !== false ? ' checked' : ''}><div><label for="n${i}"><b>${h(x.name)}</b></label>${n[x.name] ? ` <span class="pill">${h(n[x.name])} open bids</span>` : ''}${x.evidence ? `<div class="note">${h(x.evidence)}</div>` : ''}<textarea class="kw" name="kw_${i}" aria-label="Keywords for ${h(x.name)}">${h(x.keywords.join(', '))}</textarea></div></div>`
    : `<div class="niche-row"><span class="pill${x.enabled !== false ? ' fit' : ''}">${x.enabled !== false ? 'on' : 'off'}</span><div><b>${h(x.name)}</b>${x.evidence ? `<div class="note">${h(x.evidence)}</div>` : ''}<div class="note">${h(x.keywords.slice(0, 14).join(', '))}</div></div></div>`)).join('')
    : '<p class="note">No niches yet. Read the website below, or add a niche by name (start typing: the list suggests ours, such as "Sales and lead generation").</p>';
  const missing = library.filter((l) => !p.niches.some((x) => x.name.toLowerCase() === l.name.toLowerCase()));
  const source = p.source === 'default' ? 'hand-written default (site not read yet)' : p.source === 'new' ? 'new (site not read yet)' : p.source;
  const naics = p.naics.filter((x) => x !== '000000');
  const tabs = `<div class="chips">${orgs.map((x) => `<a class="pill${x.id === org.id ? ' fit' : ''}" href="/profile?org=${encodeURIComponent(x.id)}">${h(x.name)}${x.default ? ' (default)' : ''} · ${h(x.open_bids)}</a>`).join('')}${isOperator ? '<a class="pill" href="#add-org">+ Add organization</a>' : ''}</div>`;

  const c = org.company || {};
  const groups = [...new Set(fields.map((f) => f.group))];
  const input = (f) => {
    const v = c[f.key];
    if (f.type === 'bool') return `<label class="fld"><span>${h(f.label)}</span><input type="checkbox" name="${f.key}" value="1"${v ? ' checked' : ''}></label>`;
    if (f.type === 'text') return `<label class="fld wide"><span>${h(f.label)}</span><textarea class="kw" name="${f.key}">${h(v || '')}</textarea></label>`;
    return `<label class="fld"><span>${h(f.label)}${f.sensitive ? ' <em title="Typed into forms by the agents; never shown to a model or the public">private</em>' : ''}</span><input type="text" name="${f.key}" value="${h(v ?? '')}" placeholder="${h(f.placeholder || '')}" autocomplete="off"></label>`;
  };
  const company = isOperator
    ? `<h2 id="company">Company details</h2>
${org.missing?.length ? `<p class="warn">Missing for most bids: ${h(org.missing.join(', '))}.</p>` : '<p class="note ok">Everything most bid forms ask for is filled in.</p>'}
<p class="note">What portals and bid forms ask for. The agents type the fields marked private straight into the page; no model sees them and they are never public.${org.default ? ' Details kept in the vault (GOV_COMPANY) show here too; what you save here wins.' : ''} Public profile: <a href="/orgs/${o}/openprofile.md">OpenProfile.md</a>.</p>
<form method="post" action="/profile"><input type="hidden" name="org" value="${h(org.id)}"><input type="hidden" name="action" value="company">
<div class="grid2"><label class="fld"><span>Organization name (here)</span><input type="text" name="org_name" value="${h(org.name)}"></label><label class="fld"><span>Website the niches are read from</span><input type="text" name="org_domain" value="${h(org.domain || '')}" placeholder="example.com"></label></div>
${groups.map((g) => `<h3>${h(g)}</h3><div class="grid2">${fields.filter((f) => f.group === g).map(input).join('')}</div>`).join('')}
<p class="row"><button class="primary">Save company details</button></p></form>`
    : `<h2>Company</h2><p>${h(c.legal_name || org.name)}${c.city && c.state ? `, ${h(c.city)}, ${h(c.state)}` : ''}${c.uei ? ` · UEI ${h(c.uei)}` : ''}${c.cage ? ` · CAGE ${h(c.cage)}` : ''}${c.certifications ? ` · ${h(c.certifications)}` : ''}. <a href="/orgs/${o}/openprofile.md">OpenProfile.md</a></p>`;

  const body = `<h1>Organizations and niches</h1>
${notice ? `<p class="warn">${h(notice)}</p>` : ''}
${running ? `<p class="warn">Reading ${h(running)} now. Refresh in a minute.</p>` : ''}
<p class="note">Each organization bids under its own name, details and niches. Every bid goes to the organization whose niches it matches best.</p>
${tabs}
<h2>${h(org.name)}</h2>
<p class="lede">${h(p.summary)}</p>
<p>${p.domain ? `<span class="pill">${h(p.domain)}</span>` : ''}<span class="pill">${h(source)}</span>${p.method ? `<span class="pill">${h(p.method)}</span>` : ''}${p.crawled_at ? `<span class="pill">read ${h(String(p.crawled_at).slice(0, 16).replace('T', ' '))}</span>` : ''}<span class="pill">${h(p.indexed_pages ?? pages.length)} pages indexed</span>${Object.entries(vias).map(([k, v]) => `<span class="pill">${h(k)}: ${h(v)}</span>`).join('')}<a class="pill" href="/solicitations?org=${o}">${h(org.open_bids ?? orgs.find((x) => x.id === org.id)?.open_bids ?? 0)} open bids</a></p>
${p.ai_error ? `<p class="note err">The model did not answer (${h(p.ai_error)}); niches come from the site's own wording.</p>` : ''}
<p class="note">Bids are matched against these niches (title first${naics.length ? `; NAICS ${h(naics.join(', '))} counts too` : ''}). Bids outside every organization's niches are never read, scored or drafted.</p>
${isOperator ? `<form method="post" action="/profile" class="row"><input type="hidden" name="org" value="${h(org.id)}"><input type="hidden" name="action" value="crawl"><input type="text" name="domain" value="${h(p.domain || '')}" aria-label="Domain" placeholder="example.com"><input type="text" name="max_pages" value="40" aria-label="Pages" size="4"><button class="primary"${running ? ' disabled' : ''}>Read the site${p.crawled_at ? ' again' : ''}</button></form>
<p class="note">Pages are fetched through c0mpute (crawl.fetch) when a worker is free, otherwise directly (robots.txt honoured). A model (c0mpute first) names the niches; niches you switch off stay off after a re-read.</p>
<form method="post" action="/profile"><input type="hidden" name="org" value="${h(org.id)}"><input type="hidden" name="action" value="niches">
<h2>Niches</h2>${niches}
<h3>Add a niche</h3>
<div class="row"><input type="text" name="new_name" list="lib" placeholder="Sales and lead generation" aria-label="Niche name" style="flex:1"><datalist id="lib">${missing.map((l) => `<option value="${h(l.name)}">`).join('')}</datalist></div>
<textarea class="kw" name="new_keywords" placeholder="keywords a bid title would use, comma separated (blank = the library's list for that name)" aria-label="New niche keywords"></textarea>
<h3>NAICS codes</h3><input type="text" name="naics" value="${h(naics.join(', '))}" style="width:100%" aria-label="NAICS codes">
<h3>Never a fit</h3><textarea class="kw" name="negative" aria-label="Negative keywords">${h(p.negative_keywords.join(', '))}</textarea>
<p class="row"><button class="primary">Save niches and re-screen open bids</button></p></form>`
    : `<h2>Niches</h2>${niches}<p class="note">Operators can edit these after signing in.</p>`}
${company}
${isOperator ? `${org.default ? '' : `<div class="row"><form method="post" action="/profile"><input type="hidden" name="org" value="${h(org.id)}"><input type="hidden" name="action" value="default_org"><button>Make ${h(org.name)} the default</button></form><form method="post" action="/profile" onsubmit="return confirm('Remove ${h(org.name).replace(/'/g, '')}? Its bids go back to the other organizations.')"><input type="hidden" name="org" value="${h(org.id)}"><input type="hidden" name="action" value="delete_org"><button>Remove this organization</button></form></div><p class="note">The default organization wins a tie and is used for bids added before organizations existed.</p>`}
<h2 id="add-org">Add an organization</h2>
<p class="note">Another company or line of business you bid as, for example sales lead generation. Give its website and the niches are read from it; or tick niches now and add the website later.</p>
<form method="post" action="/profile"><input type="hidden" name="action" value="add_org">
<div class="grid2"><label class="fld"><span>Name</span><input type="text" name="name" required placeholder="Acme Lead Generation LLC"></label><label class="fld"><span>Website (optional)</span><input type="text" name="domain" placeholder="acmeleads.com"></label></div>
<div class="chips">${library.map((l) => `<label class="pill"><input type="checkbox" name="niches" value="${h(l.name)}"> ${h(l.name)}</label>`).join('')}</div>
<p class="row"><button class="primary">Add organization</button></p></form>` : ''}
${pages.length ? `<h2>Pages read</h2><ul>${pages.slice(0, 60).map((x) => `<li><a href="${h(x.url)}" rel="noopener" target="_blank">${h(x.title || x.url)}</a> <span class="note">${h(x.via)} · ${h(x.text_chars || 0)} chars</span></li>`).join('')}</ul>` : ''}`;
  return layout({ title: `${org.name}: niches and company · gov.procurement`, description: 'The organizations that bid here, their niches and company details.', path: '/profile', signedIn }, body);
}

export function submissionState(b) {
  return {
    id: b.id, status: b.status, label: SUB_LABEL[b.status] || b.status, confirmation: b.confirmation, error: b.error,
    human_reason: b.human_reason, watch_url: b.watch_url, takeover_url: b.takeover_url, price: b.price,
    has_pdf: !!b.final_markdown, shot: b.shot || null, updated_at: b.updated_at,
  };
}

/**
 * The submission, live: rendered once, then a Server-Sent Events stream
 * (/submissions/:id/events) patches status, price, the hand-off card, the
 * browser screenshot and the step list in place. If the stream goes quiet
 * (a proxy buffering it), it falls back to fetching the state JSON. No reloads.
 */
export async function submissionPage({ b, s, account }) {
  const json = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
  const body = `<style>
#sub-live{display:inline-block;width:9px;height:9px;border-radius:50%;background:var(--mute);margin-right:6px;vertical-align:middle}
#sub-live.on{background:var(--ok);box-shadow:0 0 0 0 var(--ok);animation:pulse 1.6s infinite}
@keyframes pulse{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--ok) 60%,transparent)}100%{box-shadow:0 0 0 10px transparent}}
#sub-steps tr.new{animation:flash 1.2s ease-out}@keyframes flash{from{background:color-mix(in srgb,var(--acc) 25%,transparent)}to{background:transparent}}
#sub-shot{max-width:100%;border:1px solid var(--line);border-radius:10px;display:block}
#sub-shot[hidden],#sub-wait[hidden]{display:none}
#sub-wait{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;aspect-ratio:16/10;border:1px dashed var(--line);border-radius:10px;color:var(--mute);text-align:center;padding:16px}
#sub-wait .spin{width:34px;height:34px;border:3px solid color-mix(in srgb,var(--mute) 30%,transparent);border-top-color:var(--acc2);border-radius:50%;animation:spin .9s linear infinite}
#sub-wait.idle .spin{display:none}
@keyframes spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){#sub-wait .spin{animation-duration:3s}}
.sub-grid{display:grid;gap:16px;grid-template-columns:minmax(0,1fr)}@media(min-width:980px){.sub-grid{grid-template-columns:minmax(0,1.1fr) minmax(0,1fr)}}
</style>
<p class="note"><a href="/s/${encodeURIComponent(s.id)}">${h(s.title)}</a> / <a href="/submissions">submissions</a></p>
<h1><span id="sub-live" title="live"></span><span id="sub-title"></span></h1>
<p class="note" id="sub-ago"></p>
<table><tbody>
<tr><th>Solicitation</th><td>${h(s.title)} · ${h(s.agency || '')} · due ${h(s.due_at || 'n/a')}</td></tr>
<tr><th>Price</th><td id="sub-price"></td></tr>
<tr><th>Authorized</th><td>${h(b.authorized_by)} at ${h(b.authorized_at.slice(0, 16).replace('T', ' '))} UTC</td></tr>
<tr id="sub-browser-row" hidden><th>Browser</th><td><a class="btn" id="sub-watch" target="_blank" rel="noopener">Watch live</a> <a class="btn" id="sub-take" target="_blank" rel="noopener">Take over</a></td></tr>
<tr id="sub-error-row" hidden><th>Error</th><td class="err" id="sub-error"></td></tr>
</tbody></table>
<div class="card" id="sub-human" hidden><div class="eyebrow">The agent needs you</div><p id="sub-human-reason"></p>
<p><a class="btn primary" id="sub-human-open" target="_blank" rel="noopener">Open the live browser</a></p>
<form id="sub-continue" class="row"><input type="text" name="note" placeholder="Anything the agent should know (a code, an answer)" aria-label="Note" style="flex:1;min-width:220px"><button class="primary">Continue</button></form></div>
<div class="row" id="sub-actions">
<button type="button" id="sub-cancel" hidden>Cancel</button>
<form method="post" action="/s/${encodeURIComponent(s.id)}/submit" id="sub-again" hidden><button class="primary">Submit again</button></form>
<a class="btn" id="sub-pdf" href="/submissions/${h(b.id)}.pdf" hidden>Proposal PDF</a></div>
<div class="sub-grid">
<div><h2>Browser</h2><img id="sub-shot" alt="The agent's browser" hidden><div id="sub-wait" role="status" aria-live="polite"><div class="spin" aria-hidden="true"></div><p class="note" id="sub-noshot">Waiting for the agent's browser...</p></div></div>
<div><h2>Steps</h2><div class="tw"><table><thead><tr><th>Time</th><th>Stage</th><th>What</th></tr></thead><tbody id="sub-steps"></tbody></table></div></div>
</div>
<script>
(() => {
  const ID = ${json(b.id)};
  let st = ${json(submissionState(b))};
  const steps = ${json((b.log || []).slice(-120))};
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const DONE = ['submitted', 'failed', 'cancelled'];
  let lastMsg = Date.now();
  let seen = steps.length ? steps[steps.length - 1].at : '';
  const row = (e, fresh) => {
    const tr = document.createElement('tr');
    if (fresh) tr.className = 'new';
    tr.innerHTML = '<td class="note">' + esc(String(e.at).slice(11, 19)) + '</td><td>' + esc(e.stage || '') + '</td><td>' + esc(e.action ? e.action + (e.i != null ? ' [' + e.i + ']' : '') + ': ' : '') + esc(e.result || '') + (e.thought ? '<div class="note">' + esc(e.thought) + '</div>' : '') + '</td>';
    $('sub-steps').prepend(tr);
  };
  const render = () => {
    const live = !DONE.includes(st.status);
    $('sub-live').className = live ? 'on' : '';
    $('sub-title').textContent = st.label + (st.confirmation ? ': ' + st.confirmation : '');
    document.title = st.label + ' · ' + ${json(s.title)};
    $('sub-price').innerHTML = st.price ? ((st.price.currency && st.price.currency !== 'USD') ? esc(st.price.currency) + ' ' : '$') + esc(Number(st.price.total).toLocaleString('en-US')) + ' <span class="note">(' + esc(st.price.set_by) + ')</span>' : '<span class="note">pricing...</span>';
    $('sub-browser-row').hidden = !(st.watch_url && live);
    if (st.watch_url) { $('sub-watch').href = st.watch_url; $('sub-take').href = st.takeover_url; $('sub-human-open').href = st.takeover_url; }
    $('sub-error-row').hidden = !st.error; $('sub-error').textContent = st.error || '';
    $('sub-human').hidden = st.status !== 'waiting_human'; $('sub-human-reason').textContent = st.human_reason || '';
    $('sub-cancel').hidden = !live; $('sub-again').hidden = live || st.status === 'submitted'; $('sub-pdf').hidden = !st.has_pdf;
    showShot(st.shot, live);
  };
  // A frame goes on screen only once it decodes: a spinner until then, never a broken image.
  // The type comes from the bytes (screenshots arrive as JPEG, PNG or WebP).
  const mimeOf = (b64) => (b64.startsWith('iVBOR') ? 'image/png' : b64.startsWith('UklGR') ? 'image/webp' : 'image/jpeg');
  let shown = '';
  const waiting = (live) => {
    if (shown) return;
    $('sub-wait').className = live ? '' : 'idle';
    $('sub-noshot').textContent = live ? "Waiting for the agent's browser..." : 'No screen was captured for this submission.';
  };
  const showShot = (b64, live) => {
    if (!b64 || typeof b64 !== 'string' || b64.length < 40) return waiting(live);
    if (b64 === shown) return;
    const src = 'data:' + mimeOf(b64) + ';base64,' + b64;
    const im = new Image();
    im.onload = () => { if (!im.naturalWidth) return waiting(live); shown = b64; $('sub-shot').src = src; $('sub-shot').hidden = false; $('sub-wait').hidden = true; };
    im.onerror = () => waiting(live);
    im.src = src;
  };
  const tick = () => { const s = Math.round((Date.now() - Date.parse(st.updated_at)) / 1000); $('sub-ago').textContent = DONE.includes(st.status) ? '' : 'last activity ' + (s < 2 ? 'just now' : s + ' s ago'); };
  steps.forEach((e) => row(e, false));
  if (!steps.length) $('sub-steps').innerHTML = '<tr id="sub-empty"><td colspan="3" class="note">Starting...</td></tr>';
  render(); tick(); setInterval(tick, 1000);
  const apply = (m) => {
    lastMsg = Date.now();
    if (m.type === 'state') { st = m.state; render(); }
    if (m.type === 'step') { if (m.step.at <= seen) return; seen = m.step.at; $('sub-empty')?.remove(); row(m.step, true); st.updated_at = m.step.at; }
  };
  const post = (path, body) => fetch('/api/v1/submissions/' + ID + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}), credentials: 'same-origin' });
  $('sub-continue').addEventListener('submit', (ev) => { ev.preventDefault(); const f = ev.target; post('/continue', { note: f.note.value }); f.note.value = ''; f.querySelector('button').textContent = 'Sent'; setTimeout(() => { f.querySelector('button').textContent = 'Continue'; }, 2000); });
  $('sub-cancel').addEventListener('click', () => post('/cancel'));
  if (DONE.includes(st.status)) return;
  const es = new EventSource('/submissions/' + ID + '/events');
  for (const t of ['state', 'step']) es.addEventListener(t, (ev) => apply({ type: t, ...JSON.parse(ev.data) }));
  es.addEventListener('ping', () => { lastMsg = Date.now(); });
  // Fallback when a proxy buffers the stream: fetch the state, still no reload.
  setInterval(async () => {
    if (Date.now() - lastMsg < 8000 || DONE.includes(st.status)) return;
    const r = await fetch('/submissions/' + ID + '/state', { credentials: 'same-origin' }).catch(() => null);
    if (!r?.ok) return;
    const j = await r.json();
    for (const e of j.steps) apply({ type: 'step', step: e });
    apply({ type: 'state', state: j.state });
  }, 4000);
})();
</script>`;
  return layout({ title: `Submission: ${s.title}`, description: 'Agent submission', path: `/submissions/${b.id}`, signedIn: account }, body);
}

export async function submissionsPage({ items, account }) {
  const body = `<h1>Submissions</h1>
<div class="tw"><table><thead><tr><th>Status</th><th>Solicitation</th><th>Due</th><th>Updated</th></tr></thead><tbody>${items.map((b) => `<tr><td><a class="btn${b.status === 'waiting_human' ? ' primary' : ''}" href="/submissions/${h(b.id)}">${h(SUB_LABEL[b.status] || b.status)}</a></td><td>${h(b.title)}<div class="note">${h(b.agency || '')}${b.confirmation ? ` · ${h(b.confirmation)}` : ''}${b.error ? ` · <span class="err">${h(b.error.slice(0, 120))}</span>` : ''}</div></td><td>${due(b.due_at)}</td><td class="note">${h(String(b.updated_at).slice(0, 16).replace('T', ' '))}</td></tr>`).join('') || '<tr><td colspan="4" class="note">None yet. Click Submit on a solicitation.</td></tr>'}</tbody></table></div>`;
  return layout({ title: 'Submissions · gov.procurement', description: 'Agent submissions', path: '/submissions', signedIn: account }, body);
}

export async function messagePage({ title, message, signedIn, status = 200 }) {
  return { status, html: await layout({ title: `${title} · gov.procurement`, description: title, signedIn }, `<h1>${h(title)}</h1><p class="lede">${message}</p>`) };
}

export const MCP_TOOLS_DOC = [
  ['search_solicitations', 'Open solicitations by keyword, level, source; best fit first.'],
  ['get_solicitation', 'One solicitation with its documents (and fit, for operators).'],
  ['list_sources', 'Datamart contract sources joined with what gov-contracts reads.'],
  ['stats', 'Counts by status, source and level; last runs.'],
  ['list_interventions', 'Operator: the human queue.'],
  ['get_proposal', 'Operator: a proposal draft as markdown.'],
  ['resolve_intervention', 'Operator: mark a card done or dismissed (records what a PERSON did).'],
  ['draft_proposal', 'Operator: queue a (re)draft for a solicitation.'],
  ['ingest_digest', 'Operator: add the solicitations listed in a forwarded bid digest.'],
  ['list_orgs', 'The organizations that bid here, their niches and (operators) company details.'],
  ['save_org', 'Operator: add or edit an organization: name, website, niches, EIN, UEI, CAGE, address, contact.'],
  ['delete_org', 'Operator: remove an organization (never the default).'],
  ['get_profile', 'An organization\'s niche profile (read from its website) and open bids per niche.'],
  ['search_profile_pages', 'Full-text search over our indexed website pages.'],
  ['crawl_profile', 'Operator: re-read a website and re-derive the niches.'],
  ['update_profile', 'Operator: edit niches, NAICS and never-a-fit words; re-screens open bids.'],
  ['submit_bid', 'Operator: one click. AI agents on a c0mpute browser register on the portal if needed and submit the bid.'],
  ['get_submission', 'Operator: where a submission stands (steps, hand-off, confirmation).'],
];

export async function docsPage({ signedIn }) {
  const body = `<h1>Docs</h1>
<p class="lede">gov.procurement is the hosted @profullstack/gov-contracts (v${h(VERSION)}). It reads public bid sources and drafts proposals on its own. Registering, pricing and submitting happen only when an operator clicks Submit: AI agents then do it on a c0mpute browser, handing the live browser to a person for CAPTCHAs, ID verification and codes. It never emails anyone.</p>
<h2 id="pipeline">Pipeline</h2>
<ol><li><b>Ingest</b> every 6 h: SAM.gov opportunities (federal), County of Los Angeles open solicitations; forwarded bid digests on demand. Where to look comes from Datamart's contracts registry (<code>contracts_sources</code>).</li>
<li><b>Read</b>: the full notice, NAICS, set-aside, contacts, and the text of up to 3 public PDF attachments.</li>
<li><b>Niche</b>: our niches are read from our own website (<a href="/profile">/profile</a>): the spider fetches its pages through c0mpute <code>crawl.fetch</code> (direct when no worker is free), indexes them, and a model names the niches and the words a bid title uses for each. Every bid is matched against them; bids outside them stop here.</li>
<li><b>Fit</b>: a keyword pre-filter, then a model (c0mpute first, OpenAI/Claude fallback) scores 0-100 against our capabilities and lists requirements, forms and registrations.</li>
<li><b>Draft</b> (fit 60+): cover letter, technical approach, compliance matrix, forms checklist, pricing structure with every number blank.</li>
<li><b>Submit</b> (one click): price, final text and PDF, vendor registration where needed, electronic submission, confirmation recorded. 40-59 asks a person "worth a bid?".</li></ol>
<h2 id="api">HTTP API</h2>
<pre>GET  /api/v1/solicitations?q=&level=&source=&niche=in|out|all|&lt;niche name&gt;&limit=&order=fit|due|new|niche
GET  /api/v1/orgs                    organizations that bid here (company details for operators)
GET  /api/v1/orgs/:id                one organization; /orgs/:id/openprofile.md is its OpenProfile
GET  /api/v1/profile?org=            an organization's niches, read from its website
GET  /api/v1/profile/search?q=       full-text search over the indexed site
GET  /api/v1/solicitations/:id
GET  /api/v1/sources
GET  /api/v1/stats
# operator (Authorization: Bearer &lt;OPERATOR_API_KEY&gt; or a signed-in operator)
GET  /api/v1/interventions?status=open|done|dismissed|all
POST /api/v1/interventions/:id        {"status":"done"|"dismissed"|"open","note":"..."}
GET  /api/v1/proposals/:id            (?format=md)
POST /api/v1/solicitations/:id/draft
POST /api/v1/solicitations/:id/submit {"price": 12345}   one click: agents register + submit (price optional)
GET  /api/v1/submissions             GET /api/v1/submissions/:id
POST /api/v1/submissions/:id/continue {"note":"..."}  after a hand-off   POST /api/v1/submissions/:id/cancel
POST /api/v1/ingest/digest            {"text":"...forwarded digest body..."}
POST /api/v1/run/:job                 ingest-sam | ingest-lacounty | work | profile | rescreen
POST /api/v1/profile/crawl           {"domain":"profullstack.com","max_pages":40}
POST /api/v1/profile/pages           {"domain":"...","pages":[{"url","title","text","via"}]}  (pages you read yourself)
POST /api/v1/orgs                    {"name":"Acme Leads LLC","domain":"acmeleads.com","niches":["Sales and lead generation"],"company":{"ein":"12-3456789"}}
PUT  /api/v1/orgs/:id                {"company":{"uei":"...","street":"..."},"name":"...","domain":"...","default":true}
DELETE /api/v1/orgs/:id
PUT  /api/v1/profile                 {"org":"<id>", "niches":[{"name","keywords","enabled"}],"naics":[],"negative_keywords":[]}</pre>
<h2 id="mcp">MCP</h2>
<p>Streamable HTTP at <code>${h(SITE)}mcp</code>. Operator tools need the Bearer key on the connection.</p>
<table><tbody>${MCP_TOOLS_DOC.map(([n, d]) => `<tr><td><code>${n}</code></td><td>${h(d)}</td></tr>`).join('')}</tbody></table>
<h2 id="cli">CLI and TUI</h2>
<pre>npx @profullstack/gov-contracts search software --level county
gov-contracts show sam:&lt;id&gt;
gov-contracts orgs                  # organizations that bid here
gov-contracts org add "Acme Leads LLC" acmeleads.com --niches "Sales and lead generation"
gov-contracts org set acme-leads-llc --ein 12-3456789 --uei ABCDEF123456 --street "1 Main St" --city Austin --state TX --zip 78701
gov-contracts niches --org acme-leads-llc   # an organization's niche profile
gov-contracts search software --niche "Agentic engineering"
gov-contracts profile crawl profullstack.com --local   # read the site here with the c0mpute spider, then upload
gov-contracts queue                 # needs GOV_CONTRACTS_KEY
gov-contracts done &lt;card-id&gt; "confirmation 12345"
gov-contracts digest &lt; digest.txt
gov-contracts tui                   # work the queue in a terminal
gov-contracts mcp                   # stdio MCP bridge to ${h(SITE)}mcp</pre>
<h2 id="limits">Limits and payment</h2>
<p>Free: 60 requests a minute per caller. Past that, a $1 day pass in USDC over CoinPay or x402. Operator calls are not metered.</p>`;
  return layout({ title: 'Docs · gov.procurement', description: 'API, MCP, CLI and TUI for gov.procurement.', path: '/docs', signedIn }, body);
}

export const MANIFEST = {
  name: 'gov.procurement',
  short_name: 'gov.procurement',
  description: 'Government contract opportunities, read, drafted and submitted in one click.',
  start_url: '/queue',
  scope: '/',
  display: 'standalone',
  background_color: '#0c0f14',
  theme_color: '#0c0f14',
  icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }],
};

export const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0c0f14"/><path d="M32 10 54 20v4H10v-4zM14 27h6v18h-6zm11 0h6v18h-6zm11 0h6v18h-6zm11 0h6v18h-6zM10 48h44v6H10z" fill="#ffb547"/></svg>`;

/** Network-first for pages (so the queue is never stale), cache fallback offline. */
export const SW = `const C='gc-v${VERSION}';
self.addEventListener('install',e=>{self.skipWaiting();e.waitUntil(caches.open(C).then(c=>c.addAll(['/','/icon.svg','/manifest.webmanifest'])))});
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==C).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{const r=e.request;if(r.method!=='GET'||new URL(r.url).origin!==location.origin)return;
const p=new URL(r.url).pathname;const priv=/^\\/(api|queue|p|submissions|mcp|auth|signin|signout)(\\/|$)/.test(p);
e.respondWith(fetch(r).then(res=>{if(res.ok&&!priv){const cp=res.clone();caches.open(C).then(c=>c.put(r,cp))}return res}).catch(()=>caches.match(r).then(m=>m||caches.match('/'))))});`;
