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
import { NICHE_LIBRARY } from './niche.js';
import { markdownToPdf } from './pdf.js';
import { cancelSubmission, resumeSubmission, startSubmission, cleanForBuyer } from './submit.js';
import { getDaemon, ingestDigest, ingestSource, workTick } from './pipeline.js';
import { publicSolicitation, startDraft } from './service.js';
import { listSources } from './sources/index.js';
import {
  documentsFor, failInterruptedSubmissions, getIntervention, getProposal, getSolicitation, getSubmission, latestProposal, latestSubmission, latestSubmissionsFor,
  listInterventions, listRegistrations, listSubmissions, logRun, nicheCounts, openDb, resolveIntervention, searchSolicitations, stats, submissionEvents,
} from './store.js';
import { HUMAN_ONLY, NEEDS_AUTHORIZATION } from './safety.js';
import { VERSION } from './version.js';

openDb();
if (process.env.DB_PATH !== ':memory:') {
  const n = failInterruptedSubmissions();
  if (n) console.error(`${n} submission(s) were interrupted by a restart and marked failed`);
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
    c.header('access-control-allow-methods', 'GET, POST, OPTIONS');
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
  const rows = searchSolicitations({ q, level, source, niche, order: isOp ? 'fit' : 'due', limit: 200 }).map((s) => publicSolicitation(s, isOp));
  const subs = isOp ? latestSubmissionsFor(rows.map((s) => s.id)) : {};
  return html(c, solicitationsPage({ rows, q, level, source, niche, subs, niches: nicheCounts(), profile: getProfile(), signedIn: me(c), isOperator: isOp }));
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
    return c.body(markdownToPdf(cleanForBuyer(b.final_markdown, s), { title: `Proposal: ${s.title}` }), 200, {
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
  const all = listInterventions({ status: 'all', niche, limit: 500 });
  const counts = { open: 0, done: 0, dismissed: 0, all: all.length };
  for (const i of all) counts[i.status]++;
  const hidden = niche === 'all' ? 0 : listInterventions({ status, niche: 'all', limit: 500 }).length - (status === 'all' ? all.length : counts[status]);
  const items = status === 'all' ? all : all.filter((i) => i.status === status);
  const subs = latestSubmissionsFor([...new Set(items.map((i) => i.solicitation_id).filter(Boolean))]);
  return html(c, queuePage({ items, status, counts, niche, hidden, niches: nicheCounts(), profile: getProfile(), account: op, subs }));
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

app.get('/profile', (c) => {
  const isOp = !!operator(c);
  const p = getProfile();
  return html(c, profilePage({ p, pages: pagesFor(p.domain || ''), running: crawlRunning(), library: NICHE_LIBRARY, isOperator: isOp, signedIn: me(c), notice: c.req.query('notice') }));
});

/** Start a crawl in the background; the page shows "reading" until it finishes. */
function startCrawl(domain, maxPages) {
  if (crawlRunning()) return { status: 'already running', domain: crawlRunning() };
  buildProfile(domain, { maxPages }).catch((e) => console.error('profile crawl failed', String(e?.message || e).slice(0, 200)));
  return { status: 'crawling', domain, note: 'Reading the site, then deriving niches (1-5 minutes). GET /api/v1/profile for the result.' };
}

app.post('/profile', async (c) => {
  if (!operator(c)) return needOperatorPage(c);
  const f = await c.req.parseBody({ all: true });
  const one = (k) => (Array.isArray(f[k]) ? f[k][0] : f[k]);
  if (one('action') === 'crawl') {
    try { startCrawl(String(one('domain') || getProfile().domain || ''), Number(one('max_pages') || 40)); } catch (e) { return c.redirect(`/profile?notice=${encodeURIComponent(e.message)}`, 303); }
    return c.redirect('/profile?notice=Reading+the+site', 303);
  }
  const cur = getProfile();
  const on = new Set([].concat(f.enabled || []).map(String));
  const niches = cur.niches.map((n, i) => ({ ...n, enabled: on.has(String(i)), keywords: String(one(`kw_${i}`) ?? n.keywords.join(', ')).split(',').map((x) => x.trim()).filter(Boolean) }));
  const addName = String(one('new_name') || '').trim();
  const addKw = String(one('new_keywords') || '').split(',').map((x) => x.trim()).filter(Boolean);
  const lib = NICHE_LIBRARY.find((l) => l.name === addName);
  if (addName && (addKw.length || lib)) niches.push({ name: addName, keywords: addKw.length ? addKw : lib.keywords, enabled: true });
  const p = saveProfile({
    ...cur, niches, source: cur.source?.startsWith('site:') ? `${cur.source}+edited` : cur.source,
    naics: String(one('naics') ?? cur.naics.join(', ')).split(/[,\s]+/).filter(Boolean),
    negative_keywords: String(one('negative') ?? cur.negative_keywords.join(', ')).split(',').map((x) => x.trim()).filter(Boolean),
  });
  const r = rescreen(p);
  return c.redirect(`/profile?notice=${encodeURIComponent(`Saved. ${r.in_niche} of ${r.checked} open bids are in your niches (${r.entered} added, ${r.left} filtered out).`)}`, 303);
});

app.get('/docs', (c) => html(c, docsPage({ signedIn: me(c) })));

/* --------------------------------------------------------------------- API -- */

const json = (c, data, status = 200) => c.json(data, status);
const needOp = (c) => json(c, { error: { code: 'operator_only', message: 'Send Authorization: Bearer <operator key>, or sign in as an operator.' } }, 401);

app.get('/api/v1/solicitations', (c) => {
  const isOp = !!operator(c);
  const { q, level, source, order, limit, offset, status, min_fit, niche } = c.req.query();
  const rows = searchSolicitations({ q, level, source, niche, order: order || (isOp ? 'fit' : 'due'), limit, offset, status: isOp ? status : undefined, minFit: isOp && min_fit ? Number(min_fit) : null });
  return json(c, { data: rows.map((s) => publicSolicitation(s, isOp)), meta: { count: rows.length, version: VERSION } });
});
app.get('/api/v1/solicitations/:id', (c) => {
  const isOp = !!operator(c);
  const s = getSolicitation(c.req.param('id'));
  if (!s) return json(c, { error: { code: 'not_found' } }, 404);
  const p = isOp ? latestProposal(s.id) : null;
  return json(c, { data: { ...publicSolicitation(s, isOp), documents: documentsFor(s.id, { withText: false }), ...(p ? { proposal: { id: p.id, version: p.version, status: p.status } } : {}) } });
});
app.get('/api/v1/profile', (c) => {
  const p = getProfile();
  return json(c, { data: { ...p, crawling: crawlRunning(), niche_counts: nicheCounts(), ...(operator(c) ? { pages: pagesFor(p.domain || '') } : {}) } });
});
app.get('/api/v1/profile/search', (c) => json(c, { data: searchPages(c.req.query('q'), { limit: c.req.query('limit') }) }));
app.post('/api/v1/profile/crawl', async (c) => {
  if (!operator(c)) return needOp(c);
  const b = await c.req.json().catch(() => ({}));
  try { return json(c, { data: startCrawl(String(b.domain || getProfile().domain || ''), Number(b.max_pages || 40)) }, 202); } catch (e) { return json(c, { error: { code: 'bad_request', message: e.message } }, 400); }
});
/** Pages read elsewhere (the CLI's local c0mpute spider): {domain, pages: [{url, title, description, headings, text, via}]}. */
app.post('/api/v1/profile/pages', async (c) => {
  if (!operator(c)) return needOp(c);
  const b = await c.req.json().catch(() => ({}));
  const pages = Array.isArray(b.pages) ? b.pages.filter((p) => p && typeof p.url === 'string').slice(0, 200) : [];
  if (!b.domain || !pages.length) return json(c, { error: { code: 'bad_request', message: 'Send {"domain": "...", "pages": [{"url", "title", "text", ...}]}' } }, 400);
  if (crawlRunning()) return json(c, { error: { code: 'busy', message: `already reading ${crawlRunning()}` } }, 409);
  try { return json(c, { data: await applyPages(String(b.domain), pages) }); } catch (e) { logRun('profile', false, String(e?.message || e).slice(0, 300)); return json(c, { error: { code: 'failed', message: String(e?.message || e).slice(0, 300) } }, 502); }
});
/** Edit: {niches?, naics?, negative_keywords?, not_a_fit?, summary?}. Re-screens open bids. */
app.put('/api/v1/profile', async (c) => {
  if (!operator(c)) return needOp(c);
  const b = await c.req.json().catch(() => ({}));
  const cur = getProfile();
  const p = saveProfile({ ...cur, ...['niches', 'naics', 'negative_keywords', 'not_a_fit', 'summary', 'capabilities', 'company'].reduce((a, k) => (b[k] !== undefined ? { ...a, [k]: b[k] } : a), {}), source: cur.source?.startsWith('site:') && !cur.source.endsWith('+edited') ? `${cur.source}+edited` : cur.source });
  return json(c, { data: { profile: p, screened: rescreen(p) } });
});
app.get('/api/v1/sources', async (c) => json(c, { data: await listSources() }));
app.get('/api/v1/stats', (c) => json(c, { data: stats() }));
app.get('/api/v1/rules', (c) => json(c, { data: { needs_operator_click: NEEDS_AUTHORIZATION, human_only: HUMAN_ONLY } }));

app.get('/api/v1/interventions', (c) => {
  if (!operator(c)) return needOp(c);
  return json(c, { data: listInterventions({ status: c.req.query('status') || 'open', kind: c.req.query('kind'), niche: c.req.query('niche') || 'all' }) });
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
