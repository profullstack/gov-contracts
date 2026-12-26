import { Hono } from 'hono';
import { descriptor } from '@profullstack/footer';
import { throttle } from '@profullstack/throttle/hono';
import { createGateway } from '@profullstack/x402-gateway';
import { SITE, me, mountAuth, operator } from './auth.js';
import { aiStatus } from './ai.js';
import { handleMcp, TOOL_NAMES } from './mcp.js';
import {
  ICON, MANIFEST, SW, docsPage, homePage, messagePage, profilePage, proposalPage, queuePage, solicitationPage, solicitationsPage, submissionPage, submissionState, submissionsPage,
} from './pages.js';
import { streamSSE } from 'hono/streaming';
import { applyPages, buildProfile, crawlRunning, getProfile, pagesFor, rescreen, saveProfile, searchPages } from './profile.js';
import { NICHE_LIBRARY, withOrg } from './niche.js';
import { COMPANY_FIELDS, companyFromOpenProfile, createOrg, defaultOrg, deleteOrg, getOrg, listOrgs, missingForBids, orgToOpenProfile, publicOrg, renameOrg, saveCompany, setDefaultOrg } from './orgs.js';
import { http } from './http.js';
import { markdownToPdf } from './pdf.js';
import { cancelSubmission, resumeInterruptedSubmissions, resumeSubmission, startSubmission, cleanForBuyer } from './submit.js';
import { getAutopilot, setAutopilot, eligibleForAutopilot } from './autopilot.js';
import { getDaemon, ingestDigest, ingestSource, workTick } from './pipeline.js';
import { publicSolicitation, startDraft } from './service.js';
import { listSources } from './sources/index.js';
import {
  documentsFor, failInterruptedSubmissions, getIntervention, getProposal, getSolicitation, getSubmission, latestProposal, latestSubmission, latestSubmissionsFor,
  listInterventions, listRegistrations, listSubmissions, logRun, nicheCounts, orgCounts, openDb, resolveIntervention, searchSolicitations, stats, submissionEvents,
} from './store.js';
import { AUTOPILOT_DEFAULTS, HUMAN_ONLY, NEEDS_AUTHORIZATION } from './safety.js';
import { VERSION } from './version.js';

openDb();
if (process.env.DB_PATH !== ':memory:' && process.env.SUBMIT_RESUME !== '0') {
  // A deploy restarts the app: runs it cut off resume a few seconds after boot (failInterruptedSubmissions was 0.3.x).
  setTimeout(() => {
    try {
      const r = resumeInterruptedSubmissions();
      if (r.resumed.length || r.failed.length) console.error(`submissions after restart: resumed ${r.resumed.length}, failed ${r.failed.length}`);
    } catch (e) { console.error('resume failed', e?.message || e); }
  }, Number(process.env.SUBMIT_RESUME_DELAY_MS || 8000)).unref();
}
export const app = new Hono();

/** The click: who authorized, when. */
const authOf = (op) => ({ by: String(op.coinpay_sub || op.id), at: new Date().toISOString() });
const priceOf = (v) => {
  const n = Number(String(v ?? '').replace(/[$,\s]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};
/** Never send the take-over link or secrets over the public JSON API; operators get the row minus the screenshot. */
const subJson = (b) => (b ? { ...b, shot: b.shot ? true : false } : null);

/** The caller behind the pit.world relay and the c0mpute gateway: first X-Forwarded-For hop. */
function identify(request) {
  const first = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return first || 'local';
}

/** $1 USDC day pass (CoinPay / x402) once a caller passes the free rate. Off until the CoinPay keys are set. */
function paywall(env = process.env) {
  if (!env.COINPAY_X402_KEY || !env.CRAWL_PAY_TO) return null;
  return createGateway({
    siteUrl: SITE.replace(/\/$/, ''),
    coinpay: { apiKey: env.COINPAY_X402_KEY },
    payTo: env.CRAWL_PAY_TO,
    priceCents: Number(env.PASS_PRICE_CENTS || 100),
    passMinutes: 1440,
    contact: 'mailto:hello@profullstack.com',
    appPaths: ['/health', '/docs', '/llms.txt'],
  });
}

const gateway = paywall();
const limiter = throttle({
    gateway: gateway || undefined,
    limit: Number(process.env.RATE_LIMIT_PER_MIN || 60),
    headroom: 1,
    identify,
    rules: [
      { path: '/health', open: true },
      { path: '/robots.txt', open: true },
      { path: '/llms.txt', open: true },
      { path: '/hooks/', open: true },
      { path: '/auth/', open: true },
      { path: '/sw.js', open: true },
      { path: '/icon.svg', open: true },
      { path: '/manifest.webmanifest', open: true },
    ],
});
// Operators are never metered.
app.use('*', (c, next) => (operator(c) ? next() : limiter(c, next)));

app.use('*', async (c, next) => {
  await next();
  c.header('x-content-type-options', 'nosniff');
  c.header('referrer-policy', 'strict-origin-when-cross-origin');
  if (c.req.path.startsWith('/api/') || c.req.path === '/mcp') {
    c.header('access-control-allow-origin', '*');
    c.header('access-control-allow-headers', 'content-type, authorization, mcp-session-id, mcp-protocol-version');
    c.header('access-control-allow-methods', 'GET, POST, PUT, DELETE, OPTIONS');
    c.header('access-control-expose-headers', 'mcp-session-id');
  }
});
app.options('/api/*', (c) => c.body(null, 204));
app.options('/mcp', (c) => c.body(null, 204));

mountAuth(app);

const html = async (c, p, status = 200) => {
  c.header('cache-control', 'no-store');
  return c.html(await p, status);
};
const needOperatorPage = async (c) => {
  if (!me(c)) return c.redirect(`/signin?next=${encodeURIComponent(c.req.path)}`, 302);
  const m = await messagePage({ title: 'Operators only', message: 'You are signed in with CoinPay, but this queue belongs to the bidder\'s operators. Ask an operator to add your CoinPay account.', signedIn: me(c), status: 403 });
  return c.html(m.html, 403);
};

/* ------------------------------------------------------------------- pages -- */

app.get('/', (c) => {
  const isOp = !!operator(c);
  const top = searchSolicitations({ order: isOp ? 'fit' : 'new', niche: 'in', limit: 12 }).map((s) => publicSolicitation(s, isOp));
  const subs = isOp ? latestSubmissionsFor(top.map((s) => s.id)) : {};
  return html(c, homePage({ stats: stats(), top, subs, signedIn: me(c), isOperator: isOp, error: c.req.query('signin_error') }));
});

app.get('/solicitations', (c) => {
  const isOp = !!operator(c);
  const { q, level, source } = c.req.query();
  const niche = c.req.query('niche') ?? 'in';
  const org = orgParam(c);
  const rows = searchSolicitations({ q, level, source, niche, org, order: isOp ? 'fit' : 'due', limit: 200 }).map((s) => publicSolicitation(s, isOp));
  const subs = isOp ? latestSubmissionsFor(rows.map((s) => s.id)) : {};
  return html(c, solicitationsPage({ rows, q, level, source, niche, org, orgs: orgList(false), subs, niches: nicheCounts(org || undefined), profile: getProfile(org || undefined), signedIn: me(c), isOperator: isOp }));
});

app.get('/s/:id', async (c) => {
  const s = getSolicitation(c.req.param('id'));
  if (!s) { const m = await messagePage({ title: 'Not found', message: 'No such solicitation.', status: 404 }); return c.html(m.html, 404); }
  const isOp = !!operator(c);
  return html(c, solicitationPage({ s: publicSolicitation(s, isOp), docs: documentsFor(s.id, { withText: false }), proposal: isOp ? latestProposal(s.id) : null, sub: isOp ? latestSubmission(s.id) : null, isOperator: isOp, signedIn: me(c) }));
});

app.post('/s/:id/draft', async (c) => {
  if (!operator(c)) return needOperatorPage(c);
  try { startDraft(c.req.param('id')); } catch { return c.redirect('/queue', 303); }
  return c.redirect(`/s/${encodeURIComponent(c.req.param('id'))}?drafting=1`, 303);
});

/* One click: agents price, register and submit on a c0mpute browser. */
app.post('/s/:id/submit', async (c) => {
  const op = operator(c);
  if (!op) return needOperatorPage(c);
  const form = await c.req.parseBody().catch(() => ({}));
  try {
    const b = startSubmission(c.req.param('id'), authOf(op), { price: priceOf(form.price) });
    return c.redirect(`/submissions/${b.id}`, 303);
  } catch (e) {
    const m = await messagePage({ title: 'Not submitted', message: `${String(e.message).replace(/</g, '&lt;')}. <a href="/s/${encodeURIComponent(c.req.param('id'))}">Back</a>`, signedIn: me(c), status: 409 });
    return c.html(m.html, 409);
  }
});

app.get('/submissions', (c) => {
  const op = operator(c);
  if (!op) return needOperatorPage(c);
  return html(c, submissionsPage({ items: listSubmissions({ limit: 100 }), account: op }));
});

app.get('/submissions/:id', async (c) => {
  const op = operator(c);
  if (!op) return needOperatorPage(c);
  const raw = c.req.param('id');
  const pdf = raw.endsWith('.pdf');
  const b = getSubmission(pdf ? raw.slice(0, -4) : raw);
  if (!b) { const m = await messagePage({ title: 'Not found', message: 'No such submission.', status: 404 }); return c.html(m.html, 404); }
  const s = getSolicitation(b.solicitation_id);
  if (pdf) {
    if (!b.final_markdown) return c.text('No final proposal yet.', 404);
    return c.body(withOrg(s.org_id, () => markdownToPdf(cleanForBuyer(b.final_markdown, s), { title: `Proposal: ${s.title}` })), 200, {
      'content-type': 'application/pdf',
      'content-disposition': `inline; filename="proposal-${String(s.number || s.id).replace(/[^\w.-]+/g, '-')}.pdf"`,
      'cache-control': 'no-store',
    });
  }
  return html(c, submissionPage({ b, s, account: op }));
});

/* Live updates: Server-Sent Events from the run itself (state on every change, each agent step). */
app.get('/submissions/:id/events', async (c) => {
  if (!operator(c)) return c.text('operators only', 401);
  const id = c.req.param('id');
  if (!getSubmission(id)) return c.text('not found', 404);
  c.header('cache-control', 'no-cache, no-transform');
  c.header('x-accel-buffering', 'no');
  return streamSSE(c, async (stream) => {
    const queue = [];
    let wake = null;
    const push = (m) => { queue.push(m); wake?.(); };
    const onEvent = (m) => push(m.type === 'step' ? { event: 'step', data: { step: m.step } } : { event: 'state', data: { state: submissionState(getSubmission(id)) } });
    submissionEvents.on(id, onEvent);
    let open = true;
    stream.onAbort(() => { open = false; wake?.(); });
    try {
      await stream.writeSSE({ event: 'state', data: JSON.stringify({ state: submissionState(getSubmission(id)) }) });
      let lastState = 0;
      while (open) {
        if (!queue.length) await new Promise((r) => { wake = r; setTimeout(r, 15_000); });
        wake = null;
        if (!queue.length) { await stream.writeSSE({ event: 'ping', data: '{}' }); continue; }
        // Collapse a burst of state changes into one (screenshots are large).
        const batch = queue.splice(0);
        const states = batch.filter((m) => m.event === 'state');
        for (const m of batch.filter((x) => x.event === 'step')) await stream.writeSSE({ event: 'step', data: JSON.stringify(m.data) });
        if (states.length) {
          const wait = 400 - (Date.now() - lastState);
          if (wait > 0) await new Promise((r) => setTimeout(r, wait));
          lastState = Date.now();
          const st = submissionState(getSubmission(id));
          await stream.writeSSE({ event: 'state', data: JSON.stringify({ state: st }) });
          if (['submitted', 'failed', 'cancelled'].includes(st.status)) break;
        }
      }
    } finally {
      submissionEvents.off(id, onEvent);
    }
  });
});

app.get('/submissions/:id/state', (c) => {
  if (!operator(c)) return c.json({ error: { code: 'operator_only' } }, 401);
  const b = getSubmission(c.req.param('id'));
  if (!b) return c.json({ error: { code: 'not_found' } }, 404);
  c.header('cache-control', 'no-store');
  return c.json({ state: submissionState(b), steps: (b.log || []).slice(-40) });
});

app.post('/submissions/:id/continue', async (c) => {
  if (!operator(c)) return needOperatorPage(c);
  const form = await c.req.parseBody().catch(() => ({}));
  resumeSubmission(c.req.param('id'), String(form.note || ''));
  return c.redirect(`/submissions/${encodeURIComponent(c.req.param('id'))}`, 303);
});

app.post('/submissions/:id/cancel', (c) => {
  if (!operator(c)) return needOperatorPage(c);
  cancelSubmission(c.req.param('id'));
  return c.redirect(`/submissions/${encodeURIComponent(c.req.param('id'))}`, 303);
});

app.get('/queue', (c) => {
  const op = operator(c);
  if (!op) return needOperatorPage(c);
  const status = ['open', 'done', 'dismissed', 'all'].includes(c.req.query('status')) ? c.req.query('status') : 'open';
  const niche = c.req.query('niche') || 'in';
  const org = orgParam(c);
  const all = listInterventions({ status: 'all', niche, org, limit: 500 });
  const counts = { open: 0, done: 0, dismissed: 0, all: all.length };
  for (const i of all) counts[i.status]++;
  const hidden = niche === 'all' ? 0 : listInterventions({ status, niche: 'all', limit: 500 }).length - (status === 'all' ? all.length : counts[status]);
  const items = status === 'all' ? all : all.filter((i) => i.status === status);
  const subs = latestSubmissionsFor([...new Set(items.map((i) => i.solicitation_id).filter(Boolean))]);
  const ap = getAutopilot();
  return html(c, queuePage({ items, status, counts, niche, org, orgs: orgList(true), hidden, niches: nicheCounts(org || undefined), profile: getProfile(org || undefined), account: op, subs, autopilot: ap, autopilotEligible: ap.enabled ? eligibleForAutopilot(ap).length : null, autopilotNotice: c.req.query('ap') }));
});

/* Turn Autopilot (standing authorization) on/off and set its guardrails. */
app.post('/autopilot', async (c) => {
  const op = operator(c);
  if (!op) return needOperatorPage(c);
  const f = await c.req.parseBody().catch(() => ({}));
  const orgs = String(f.orgs || '').split(',').map((s) => s.trim()).filter(Boolean);
  try {
    setAutopilot({
      enabled: f.enabled === 'on' || f.enabled === 'true' || f.enabled === '1',
      min_fit: f.min_fit,
      max_price_usd: String(f.max_price_usd ?? '').trim() === '' ? null : f.max_price_usd,
      require_url: f.require_url === 'on' || f.require_url === 'true' || f.require_url === '1',
      orgs: orgs.length ? orgs : null,
      max_per_day: f.max_per_day,
      max_concurrent: f.max_concurrent,
      notify: f.notify === 'on' || f.notify === 'true' || f.notify === '1',
    }, { by: op.coinpay_sub || op.id });
  } catch (e) {
    return c.redirect(`/queue?ap=${encodeURIComponent(String(e.message).slice(0, 80))}`, 303);
  }
  return c.redirect('/queue?ap=saved#autopilot', 303);
});

app.post('/queue/:id', async (c) => {
  const op = operator(c);
  if (!op) return needOperatorPage(c);
  const form = await c.req.parseBody();
  const r = resolveIntervention(c.req.param('id'), { status: String(form.status || ''), note: String(form.note || ''), by: op.coinpay_sub || op.id });
  if (!r) return c.redirect('/queue', 303);
  return c.redirect(`/queue#iv-${r.id}`, 303);
});

app.get('/p/:id', async (c) => {
  const op = operator(c);
  if (!op) return needOperatorPage(c);
  const raw = c.req.param('id');
  const md = raw.endsWith('.md');
  const p = getProposal(md ? raw.slice(0, -3) : raw);
  if (!p) { const m = await messagePage({ title: 'Not found', message: 'No such proposal.', status: 404 }); return c.html(m.html, 404); }
  if (md) {
    c.header('content-type', 'text/markdown; charset=utf-8');
    c.header('content-disposition', `attachment; filename="proposal-${p.id}-v${p.version}.md"`);
    return c.body(p.markdown);
  }
  return html(c, proposalPage({ p, s: getSolicitation(p.solicitation_id), account: op }));
});

/** ?org=<id> when it names a real organization, else '' (all orgs / the default). */
const orgParam = (c, v = c.req.query('org')) => (v && getOrg(String(v)) ? String(v) : '');
const orgList = (isOp) => { const n = orgCounts(); return listOrgs().map((o) => ({ ...publicOrg(o, isOp), open_bids: n[o.id] || 0 })); };

app.get('/profile', (c) => {
  const isOp = !!operator(c);
  const org = getOrg(orgParam(c)) || defaultOrg();
  const p = getProfile(org.id);
  return html(c, profilePage({
    p, org: publicOrg(org, isOp), orgs: orgList(isOp), fields: COMPANY_FIELDS, counts: nicheCounts(org.id),
    pages: pagesFor(p.domain || ''), running: crawlRunning(), library: NICHE_LIBRARY, isOperator: isOp, signedIn: me(c), notice: c.req.query('notice'),
  }));
});

app.get('/orgs/:id/openprofile.md', (c) => {
  const o = getOrg(c.req.param('id'));
  if (!o) return c.text('No such organization.', 404);
  return c.body(orgToOpenProfile(o, { site: SITE }), 200, { 'content-type': 'text/markdown; charset=utf-8' });
});

/** Start a crawl in the background; the page shows "reading" until it finishes. */
function startCrawl(domain, maxPages, orgId) {
  if (crawlRunning()) return { status: 'already running', domain: crawlRunning() };
  if (!domain) throw Object.assign(new Error('this organization has no website; give a domain'), { status: 400 });
  buildProfile(domain, { maxPages, orgId }).catch((e) => console.error('profile crawl failed', String(e?.message || e).slice(0, 200)));
  return { status: 'crawling', org: orgId || defaultOrg().id, domain, note: 'Reading the site, then deriving niches (1-5 minutes). GET /api/v1/profile for the result.' };
}

/** A new org; with a domain its site is read (and its OpenProfile.md, when it publishes one) for niches and details. */
async function addOrg({ name, domain, niches, company }) {
  let found = {};
  const host = String(domain || '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '').trim();
  if (host && process.env.GOV_OFFLINE !== '1') {
    try {
      const r = await http().text(`https://${host}/.well-known/openprofile.md`, { accept: 'text/markdown,text/plain' });
      if (r.status < 400 && /^#\s/m.test(r.text) && !/<html/i.test(r.text.slice(0, 500))) found = companyFromOpenProfile(r.text);
    } catch { /* most sites publish none */ }
  }
  const o = createOrg({ name, domain: host, niches, company: { ...found, ...(company || {}) } }, { library: NICHE_LIBRARY });
  rescreen();
  let crawl = null;
  if (host) { try { crawl = startCrawl(host, Number(process.env.PROFILE_MAX_PAGES || 40), o.id); } catch { /* another crawl is running; "Read the site" later */ } }
  return { org: o, crawl, imported: Object.keys(found) };
}

app.post('/profile', async (c) => {
  if (!operator(c)) return needOperatorPage(c);
  const f = await c.req.parseBody({ all: true });
  const one = (k) => (Array.isArray(f[k]) ? f[k][0] : f[k]);
  const org = getOrg(orgParam(c, one('org'))) || defaultOrg();
  const back = (notice, id = org.id) => c.redirect(`/profile?org=${encodeURIComponent(id)}&notice=${encodeURIComponent(notice)}`, 303);
  const action = String(one('action') || 'niches');
  try {
    if (action === 'add_org') {
      const r = await addOrg({ name: one('name'), domain: one('domain'), niches: [].concat(f.niches || []).map(String) });
      return back(`Added ${r.org.name}.${r.crawl?.status === 'crawling' ? ' Reading its website for niches now.' : ''}${r.imported.length ? ` Imported ${r.imported.length} details from its OpenProfile.` : ''} Fill in the company details below.`, r.org.id);
    }
    if (action === 'delete_org') { deleteOrg(org.id); const r = rescreen(); return back(`Removed ${org.name}. ${r.in_niche} open bids remain in a niche.`, defaultOrg().id); }
    if (action === 'default_org') { setDefaultOrg(org.id); rescreen(); return back(`${org.name} is now the default organization.`); }
    if (action === 'company') {
      const patch = Object.fromEntries(COMPANY_FIELDS.map((fl) => [fl.key, fl.type === 'bool' ? (one(fl.key) ? 'true' : 'false') : String(one(fl.key) ?? '')]));
      const o = saveCompany(org.id, patch);
      if (one('org_name') || one('org_domain') !== undefined) renameOrg(org.id, { name: one('org_name') || o.name, domain: one('org_domain') });
      const missing = missingForBids(getOrg(org.id));
      return back(missing.length ? `Saved. Still missing for most bids: ${missing.join(', ')}.` : 'Saved. Company details are complete.');
    }
    if (action === 'crawl') {
      startCrawl(String(one('domain') || org.domain || ''), Number(one('max_pages') || 40), org.id);
      return back('Reading the site');
    }
  } catch (e) {
    return back(String(e?.message || e).slice(0, 200));
  }
  const cur = getProfile(org.id);
  const on = new Set([].concat(f.enabled || []).map(String));
  const niches = cur.niches.map((n, i) => ({ ...n, enabled: on.has(String(i)), keywords: String(one(`kw_${i}`) ?? n.keywords.join(', ')).split(',').map((x) => x.trim()).filter(Boolean) }))
    .filter((n) => n.name !== 'Not set yet');
  const addName = String(one('new_name') || '').trim();
  const addKw = String(one('new_keywords') || '').split(',').map((x) => x.trim()).filter(Boolean);
  const lib = NICHE_LIBRARY.find((l) => l.name === addName);
  if (addName && (addKw.length || lib)) niches.push({ name: addName, keywords: addKw.length ? addKw : lib.keywords, enabled: true });
  const naics = String(one('naics') ?? cur.naics.join(', ')).split(/[,\s]+/).filter((x) => x && x !== '000000');
  saveProfile({
    ...cur, niches: niches.length ? niches : cur.niches, source: cur.source?.startsWith('site:') && !cur.source.endsWith('+edited') ? `${cur.source}+edited` : cur.source === 'new' ? 'custom' : cur.source,
    naics: naics.length ? naics : [...new Set([...(lib?.naics || []), ...cur.naics])],
    negative_keywords: String(one('negative') ?? cur.negative_keywords.join(', ')).split(',').map((x) => x.trim()).filter(Boolean),
  }, org.id);
  const r = rescreen();
  const mine = orgCounts()[org.id] || 0;
  return back(`Saved. ${mine} open bids match ${org.name} (${r.in_niche} of ${r.checked} match an organization; ${r.entered} added, ${r.left} filtered out).`);
});

app.get('/docs', (c) => html(c, docsPage({ signedIn: me(c) })));

/* --------------------------------------------------------------------- API -- */

const json = (c, data, status = 200) => c.json(data, status);
const needOp = (c) => json(c, { error: { code: 'operator_only', message: 'Send Authorization: Bearer <operator key>, or sign in as an operator.' } }, 401);

app.get('/api/v1/solicitations', (c) => {
  const isOp = !!operator(c);
  const { q, level, source, order, limit, offset, status, min_fit, niche } = c.req.query();
  const rows = searchSolicitations({ q, level, source, niche, org: orgParam(c), order: order || (isOp ? 'fit' : 'due'), limit, offset, status: isOp ? status : undefined, minFit: isOp && min_fit ? Number(min_fit) : null });
  return json(c, { data: rows.map((s) => publicSolicitation(s, isOp)), meta: { count: rows.length, version: VERSION } });
});
app.get('/api/v1/solicitations/:id', (c) => {
  const isOp = !!operator(c);
  const s = getSolicitation(c.req.param('id'));
  if (!s) return json(c, { error: { code: 'not_found' } }, 404);
  const p = isOp ? latestProposal(s.id) : null;
  return json(c, { data: { ...publicSolicitation(s, isOp), documents: documentsFor(s.id, { withText: false }), ...(p ? { proposal: { id: p.id, version: p.version, status: p.status } } : {}) } });
});
app.get('/api/v1/orgs', (c) => json(c, { data: orgList(!!operator(c)) }));
app.get('/api/v1/orgs/:id', (c) => {
  const o = getOrg(c.req.param('id'));
  if (!o) return json(c, { error: { code: 'not_found' } }, 404);
  const isOp = !!operator(c);
  return json(c, { data: { ...publicOrg(o, isOp), open_bids: orgCounts()[o.id] || 0, profile: getProfile(o.id), niche_counts: nicheCounts(o.id), openprofile: `${SITE}orgs/${encodeURIComponent(o.id)}/openprofile.md` } });
});
/** New organization: {name, domain?, niches?: [library niche names], company?: {ein, uei, ...}}. Its website is read for niches. */
app.post('/api/v1/orgs', async (c) => {
  if (!operator(c)) return needOp(c);
  const b = await c.req.json().catch(() => ({}));
  try {
    const r = await addOrg({ name: b.name, domain: b.domain, niches: Array.isArray(b.niches) ? b.niches : [], company: b.company });
    return json(c, { data: { ...publicOrg(r.org, true), crawl: r.crawl, imported_from_openprofile: r.imported } }, 201);
  } catch (e) { return json(c, { error: { code: 'bad_request', message: String(e?.message || e).slice(0, 300) } }, e.status || 400); }
});
/** Edit: {name?, domain?, company?: {...} ('' removes a field), default?: true}. */
app.put('/api/v1/orgs/:id', async (c) => {
  if (!operator(c)) return needOp(c);
  const id = c.req.param('id');
  if (!getOrg(id)) return json(c, { error: { code: 'not_found' } }, 404);
  const b = await c.req.json().catch(() => ({}));
  try {
    if (b.company && typeof b.company === 'object') saveCompany(id, b.company);
    if (b.name !== undefined || b.domain !== undefined) renameOrg(id, { name: b.name, domain: b.domain });
    if (b.default === true) { setDefaultOrg(id); rescreen(); }
    return json(c, { data: publicOrg(getOrg(id), true) });
  } catch (e) { return json(c, { error: { code: 'bad_request', message: String(e?.message || e).slice(0, 300) } }, e.status || 400); }
});
app.delete('/api/v1/orgs/:id', (c) => {
  if (!operator(c)) return needOp(c);
  try {
    if (!deleteOrg(c.req.param('id'))) return json(c, { error: { code: 'not_found' } }, 404);
    return json(c, { data: { deleted: true, screened: rescreen() } });
  } catch (e) { return json(c, { error: { code: 'bad_request', message: e.message } }, 400); }
});
app.get('/api/v1/profile', (c) => {
  const o = getOrg(orgParam(c)) || defaultOrg();
  const p = getProfile(o.id);
  return json(c, { data: { ...p, crawling: crawlRunning(), niche_counts: nicheCounts(listOrgs().length > 1 ? o.id : undefined), ...(operator(c) ? { pages: pagesFor(p.domain || '') } : {}) } });
});
app.get('/api/v1/profile/search', (c) => json(c, { data: searchPages(c.req.query('q'), { limit: c.req.query('limit') }) }));
app.post('/api/v1/profile/crawl', async (c) => {
  if (!operator(c)) return needOp(c);
  const b = await c.req.json().catch(() => ({}));
  const o = getOrg(orgParam(c, b.org)) || defaultOrg();
  try { return json(c, { data: startCrawl(String(b.domain || o.domain || getProfile(o.id).domain || ''), Number(b.max_pages || 40), o.id) }, 202); } catch (e) { return json(c, { error: { code: 'bad_request', message: e.message } }, 400); }
});
/** Pages read elsewhere (the CLI's local c0mpute spider): {domain, org?, pages: [{url, title, description, headings, text, via}]}. */
app.post('/api/v1/profile/pages', async (c) => {
  if (!operator(c)) return needOp(c);
  const b = await c.req.json().catch(() => ({}));
  const pages = Array.isArray(b.pages) ? b.pages.filter((p) => p && typeof p.url === 'string').slice(0, 200) : [];
  if (!b.domain || !pages.length) return json(c, { error: { code: 'bad_request', message: 'Send {"domain": "...", "pages": [{"url", "title", "text", ...}]}' } }, 400);
  if (crawlRunning()) return json(c, { error: { code: 'busy', message: `already reading ${crawlRunning()}` } }, 409);
  try { return json(c, { data: await applyPages(String(b.domain), pages, { orgId: orgParam(c, b.org) || undefined }) }); } catch (e) { logRun('profile', false, String(e?.message || e).slice(0, 300)); return json(c, { error: { code: 'failed', message: String(e?.message || e).slice(0, 300) } }, 502); }
});
/** Edit: {org?, niches?, naics?, negative_keywords?, not_a_fit?, summary?}. Re-screens open bids. */
app.put('/api/v1/profile', async (c) => {
  if (!operator(c)) return needOp(c);
  const b = await c.req.json().catch(() => ({}));
  const o = getOrg(orgParam(c, b.org)) || defaultOrg();
  const cur = getProfile(o.id);
  const p = saveProfile({ ...cur, ...['niches', 'naics', 'negative_keywords', 'not_a_fit', 'summary', 'capabilities', 'company'].reduce((a, k) => (b[k] !== undefined ? { ...a, [k]: b[k] } : a), {}), source: cur.source?.startsWith('site:') && !cur.source.endsWith('+edited') ? `${cur.source}+edited` : cur.source === 'new' ? 'custom' : cur.source }, o.id);
  return json(c, { data: { org: o.id, profile: p, screened: rescreen() } });
});
app.get('/api/v1/sources', async (c) => json(c, { data: await listSources() }));
app.get('/api/v1/stats', (c) => json(c, { data: stats() }));
app.get('/api/v1/rules', (c) => json(c, { data: { needs_operator_authorization: NEEDS_AUTHORIZATION, human_only: HUMAN_ONLY, autopilot: operator(c) ? getAutopilot() : { note: 'operators can enable a standing authorization (Autopilot) to submit without a per-bid click' } } }));

app.get('/api/v1/interventions', (c) => {
  if (!operator(c)) return needOp(c);
  return json(c, { data: listInterventions({ status: c.req.query('status') || 'open', kind: c.req.query('kind'), niche: c.req.query('niche') || 'all', org: orgParam(c) }) });
});
app.get('/api/v1/interventions/:id', (c) => {
  if (!operator(c)) return needOp(c);
  const iv = getIntervention(c.req.param('id'));
  return iv ? json(c, { data: iv }) : json(c, { error: { code: 'not_found' } }, 404);
});
app.post('/api/v1/interventions/:id', async (c) => {
  const op = operator(c);
  if (!op) return needOp(c);
  const body = await c.req.json().catch(() => ({}));
  try {
    const r = resolveIntervention(c.req.param('id'), { status: body.status, note: body.note, by: op.coinpay_sub || op.id });
    return r ? json(c, { data: r }) : json(c, { error: { code: 'not_found' } }, 404);
  } catch (e) {
    return json(c, { error: { code: 'bad_request', message: e.message } }, 400);
  }
});
app.get('/api/v1/proposals/:id', (c) => {
  if (!operator(c)) return needOp(c);
  const p = getProposal(c.req.param('id')) || latestProposal(c.req.param('id'));
  if (!p) return json(c, { error: { code: 'not_found' } }, 404);
  if (c.req.query('format') === 'md') return c.body(p.markdown, 200, { 'content-type': 'text/markdown; charset=utf-8' });
  return json(c, { data: p });
});
app.post('/api/v1/solicitations/:id/draft', (c) => {
  if (!operator(c)) return needOp(c);
  try { return json(c, { data: startDraft(c.req.param('id')) }, 202); } catch { return json(c, { error: { code: 'not_found' } }, 404); }
});
app.post('/api/v1/solicitations/:id/submit', async (c) => {
  const op = operator(c);
  if (!op) return needOp(c);
  const body = await c.req.json().catch(() => ({}));
  try {
    return json(c, { data: subJson(startSubmission(c.req.param('id'), authOf(op), { price: priceOf(body.price) })) }, 202);
  } catch (e) {
    return json(c, { error: { code: e.code || 'bad_request', message: e.message } }, e.code === 'not_found' ? 404 : 409);
  }
});
app.get('/api/v1/submissions', (c) => {
  if (!operator(c)) return needOp(c);
  return json(c, { data: listSubmissions({ limit: c.req.query('limit') || 50 }), registrations: listRegistrations() });
});
app.get('/api/v1/submissions/:id', (c) => {
  if (!operator(c)) return needOp(c);
  const b = getSubmission(c.req.param('id'));
  return b ? json(c, { data: subJson(b) }) : json(c, { error: { code: 'not_found' } }, 404);
});
app.post('/api/v1/submissions/:id/continue', async (c) => {
  if (!operator(c)) return needOp(c);
  const body = await c.req.json().catch(() => ({}));
  const b = resumeSubmission(c.req.param('id'), body.note);
  return b ? json(c, { data: subJson(b) }) : json(c, { error: { code: 'not_found' } }, 404);
});
app.post('/api/v1/submissions/:id/cancel', (c) => {
  if (!operator(c)) return needOp(c);
  const b = cancelSubmission(c.req.param('id'));
  return b ? json(c, { data: subJson(b) }) : json(c, { error: { code: 'not_found' } }, 404);
});
/* Autopilot: the standing authorization. GET reads it; POST turns it on/off and sets guardrails. */
app.get('/api/v1/autopilot', (c) => {
  if (!operator(c)) return needOp(c);
  const ap = getAutopilot();
  return json(c, { data: { ...ap, eligible_now: ap.enabled ? eligibleForAutopilot(ap).length : null }, defaults: AUTOPILOT_DEFAULTS });
});
app.post('/api/v1/autopilot', async (c) => {
  const op = operator(c);
  if (!op) return needOp(c);
  const body = await c.req.json().catch(() => ({}));
  try {
    const ap = setAutopilot(body, { by: op.coinpay_sub || op.id });
    return json(c, { data: { ...ap, eligible_now: ap.enabled ? eligibleForAutopilot(ap).length : null } });
  } catch (e) {
    return json(c, { error: { code: e.code || 'bad_request', message: e.message } }, 400);
  }
});
app.post('/api/v1/ingest/digest', async (c) => {
  if (!operator(c)) return needOp(c);
  const ct = c.req.header('content-type') || '';
  const text = ct.includes('json') ? (await c.req.json().catch(() => ({}))).text : await c.req.text();
  if (!text || String(text).length > 200_000) return json(c, { error: { code: 'bad_request', message: 'Send the digest body as {"text": "..."} or text/plain (max 200 KB).' } }, 400);
  return json(c, { data: await ingestDigest(String(text)) });
});
app.post('/api/v1/run/:job', async (c) => {
  if (!operator(c)) return needOp(c);
  const job = c.req.param('job');
  try {
    if (job === 'work') return json(c, { data: await workTick() });
    const m = /^ingest-(\w+)$/.exec(job);
    if (m) return json(c, { data: await ingestSource(m[1]) });
    if (job === 'profile') return json(c, { data: startCrawl(getProfile().domain || process.env.PROFILE_DOMAIN || 'profullstack.com', Number(process.env.PROFILE_MAX_PAGES || 40)) }, 202);
    if (job === 'rescreen') return json(c, { data: rescreen() });
    return json(c, { error: { code: 'not_found', message: 'jobs: ingest-sam, ingest-lacounty, work, profile, rescreen' } }, 404);
  } catch (e) {
    return json(c, { error: { code: 'job_failed', message: String(e?.message || e).slice(0, 300) } }, 502);
  }
});
app.get('/api/v1/daemon', async (c) => {
  if (!operator(c)) return needOp(c);
  const d = getDaemon();
  return json(c, { data: d ? await d.status() : null, ai: aiStatus() });
});

app.all('/mcp', (c) => handleMcp(c.req.raw));

// CoinPay business webhook (payments are settled by the x402 gateway; this only acknowledges).
app.post('/hooks/coinpay', (c) => c.body(null, 204));

app.all('/api/*', (c) => json(c, { error: { code: 'not_found', message: 'See /docs#api' } }, 404));

/* ---------------------------------------------------------------- plumbing -- */

app.get('/health', (c) => c.json({ ok: true, version: VERSION }));
app.get('/manifest.webmanifest', (c) => c.body(JSON.stringify(MANIFEST), 200, { 'content-type': 'application/manifest+json' }));
app.get('/sw.js', (c) => c.body(SW, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' }));
app.get('/icon.svg', (c) => c.body(ICON, 200, { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=86400' }));
app.get('/robots.txt', (c) => c.text('User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /queue\nDisallow: /p/\nDisallow: /submissions\n'));
app.get('/.well-known/openwebring.json', (c) => c.json(descriptor({ site: SITE, name: 'gov.procurement', madeBy: 'both' })));
app.get('/llms.txt', (c) => c.text(`# gov.procurement

> Government contract opportunities (SAM.gov, County of Los Angeles, forwarded bid digests), read and scored for fit, with proposal drafts. An operator's one click has AI agents on a c0mpute browser price, register and submit a bid; CAPTCHAs, ID verification and codes stay with a person.

- API: ${SITE}api/v1/solicitations, ${SITE}api/v1/sources, ${SITE}api/v1/stats
- MCP: ${SITE}mcp (tools: ${TOOL_NAMES.join(', ')})
- CLI: npx @profullstack/gov-contracts
- Docs: ${SITE}docs
`));
app.get('/install.sh', (c) => c.body(`#!/bin/sh
# gov-contracts CLI + TUI. Needs Node 24+.
set -eu
if ! command -v node >/dev/null 2>&1; then echo "gov-contracts needs Node.js 24 or newer: https://nodejs.org" >&2; exit 1; fi
npm install -g @profullstack/gov-contracts@latest
echo "Installed. Try: gov-contracts search software"
`, 200, { 'content-type': 'text/x-shellscript; charset=utf-8' }));

app.notFound(async (c) => {
  const m = await messagePage({ title: 'Not found', message: 'Nothing here. <a href="/">Home</a>', status: 404 });
  return c.html(m.html, 404);
});
