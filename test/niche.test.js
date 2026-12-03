import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';
process.env.GOV_OFFLINE = '1';
process.env.AI_DISABLED = '1';
process.env.SITE_URL = 'http://localhost';
process.env.OPERATOR_API_KEY = 'test-operator-key';
process.env.OPERATOR_SUBS = 'sub-operator';
process.env.COINPAY_OAUTH_CLIENT_ID = 'cp_test_client';
process.env.COINPAY_OAUTH_CLIENT_SECRET = 'cp_test_secret';

const N = await import('../src/niche.js');
const SP = await import('../src/spider.js');
const P = await import('../src/profile.js');
const S = await import('../src/store.js');
const { prefilter } = await import('../src/fit.js');
const { app } = await import('../src/app.js');

const OP = { authorization: 'Bearer test-operator-key', 'content-type': 'application/json' };
const soon = new Date(Date.now() + 10 * 86400_000).toISOString().slice(0, 10);

/** A small consulting site: agentic engineering + software consulting, nothing about GPUs or payments. */
const SITE = {
  'https://acme.example/': `<html><head><title>Acme Labs | Software consulting and agentic engineering</title>
    <meta name="description" content="We build AI agents and custom software for public agencies."></head>
    <body><nav><a href="/blog">Blog</a></nav><main><h1>Agentic engineering for government</h1>
    <p>Acme Labs is a software consulting firm. We design AI agents, LLM workflows and custom software development for agencies.</p>
    <a href="/services">Services</a> <a href="/about?utm_source=x">About</a> <a href="https://other.example/x">Other</a> <a href="/logo.png">logo</a> <a href="mailto:a@b.c">mail</a></main></body></html>`,
  'https://acme.example/services': `<html><head><title>Services</title></head><body><main><h2>AI agents</h2><p>Autonomous agents, large language models, chatbots and agentic automation.</p>
    <h2>Software consulting</h2><p>IT consulting, fractional CTO, technical advisory and custom software for case management.</p></main></body></html>`,
  'https://acme.example/about': `<html><head><title>About Acme</title></head><body><main><h1>About</h1><p>Software consulting since 2010. Agentic engineering, AI agents.</p></main></body></html>`,
  'https://acme.example/blog': `<html><head><title>Blog</title></head><body><main><p>Notes on generative AI and software engineering.</p></main></body></html>`,
};
const fakeFetch = async (url) => {
  if (!SITE[url]) throw new Error('HTTP 404');
  return { html: SITE[url], via: 'c0mpute:bridge' };
};
const noSitemap = async () => '';

test('niche match: names the niche, title leads, negatives sink, NAICS alone passes', () => {
  N.setActiveProfile(null);
  const a = N.nicheMatch({ title: 'Agentic AI pilot for benefits intake' });
  assert.ok(a.score > 0);
  assert.ok(a.niches.includes('Agentic engineering'));
  const c = N.nicheMatch({ title: 'Software consulting services for DMV' });
  assert.ok(c.niches.includes('Software consulting'));
  assert.equal(N.nicheMatch({ title: 'Janitorial services software' }).score, 0, 'a negative in the title sinks it');
  assert.equal(N.nicheMatch({ title: 'Supportive housing services', description: 'store it in the cloud workflow' }).score, 0, 'body boilerplate alone does not count');
  assert.equal(N.nicheMatch({ title: 'CMS durable medical equipment survey' }).score, 0, 'CMS (Medicare) is not a content management system');
  const naics = N.nicheMatch({ title: 'Support services', naics: '541512' });
  assert.deepEqual(naics.niches, [N.NAICS_NICHE]);
  assert.equal(prefilter({ title: 'Case Management System (CMS) Solution' }) > 0, true, 'prefilter is the niche score');
});

test('a profile narrows the filter: only the enabled niches pass', () => {
  const only = N.normalizeProfile({ niches: [{ name: 'Agentic engineering', keywords: ['ai agents?', 'agentic'] }], naics: ['541715'] });
  assert.ok(N.nicheMatch({ title: 'Agentic workflow pilot' }, only).score > 0);
  assert.equal(N.nicheMatch({ title: 'Website redesign' }, only).score, 0);
  const off = N.normalizeProfile({ niches: [{ name: 'Agentic engineering', keywords: ['agentic'], enabled: false }, { name: 'Web', keywords: ['website'] }] });
  assert.equal(N.nicheMatch({ title: 'Agentic workflow pilot' }, off).score, 0, 'a switched-off niche filters nothing in');
});

test('normalizeProfile: generic one-word keywords dropped, typed keywords are literal (no regex injection)', () => {
  const p = N.normalizeProfile({ niches: [{ name: 'X', keywords: ['services', 'solutions', 'c++ (dev', 'ai agents'] }] });
  assert.deepEqual(p.niches[0].keywords, ['c++ (dev', 'ai agents']);
  assert.ok(N.nicheMatch({ title: 'C++ (dev tooling)' }, p).score > 0, 'punctuation matched literally');
  assert.equal(N.nicheMatch({ title: 'Professional services' }, p).score, 0);
});

test('spider: same-site links only, tracking dropped, assets skipped; sitemap locs; page summary', () => {
  const links = SP.extractLinks(SITE['https://acme.example/'], 'https://acme.example/');
  assert.deepEqual(links.sort(), ['https://acme.example/about', 'https://acme.example/blog', 'https://acme.example/services']);
  assert.deepEqual(SP.parseSitemap('<urlset><url><loc> https://acme.example/a?x=1&amp;y=2 </loc></url></urlset>'), ['https://acme.example/a?x=1&y=2']);
  const s = SP.pageSummary('https://acme.example/', SITE['https://acme.example/']);
  assert.match(s.title, /Acme Labs/);
  assert.match(s.description, /AI agents/);
  assert.deepEqual(s.headings, ['Agentic engineering for government']);
  assert.ok(!/Blog/.test(s.text), 'nav is not page text');
  assert.throws(() => SP.siteRoot('localhost'), /not a public domain/);
  assert.equal(SP.siteRoot('Acme.example/path').toString(), 'https://acme.example/');
});

test('crawlSite: reads the site through the fetcher it is given, service pages first, records the path', async () => {
  const seen = [];
  const r = await SP.crawlSite('acme.example', { maxPages: 3, fetchPage: fakeFetch, fetchSitemap: noSitemap, onPage: (p) => seen.push(p.url) });
  assert.equal(r.pages.length, 3);
  assert.equal(seen[0], 'https://acme.example/');
  assert.equal(seen[1], 'https://acme.example/services', 'services before blog');
  assert.deepEqual(r.via, { 'c0mpute:bridge': 3 });
});

test('page fetcher: falls back to direct reads after c0mpute says the network is busy', async () => {
  const realFetch = globalThis.fetch;
  let bridgeCalls = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/v1/jobs')) { bridgeCalls++; return new Response(JSON.stringify({ error: 'network_busy' }), { status: 503 }); }
    return realFetch(url);
  };
  try {
    const f = SP.makePageFetcher({ C0MPUTE_JOBS_URL: 'http://bridge.invalid:8788', C0MPUTE_JOBS_TOKEN: 't', C0MPUTE_CRAWL_TIMEOUT_MS: '1000' });
    assert.equal(f.mode, 'bridge');
    // Direct reads are refused for a non-public host, which proves the fallback ran.
    for (let i = 0; i < 3; i++) await assert.rejects(f('https://acme.invalid/'));
    assert.equal(bridgeCalls, 2, 'after two busy answers the bridge is skipped');
    assert.match(f.notes[0], /network_busy/);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(SP.c0mputeCrawlMode({}), null);
  assert.equal(SP.c0mputeCrawlMode({ C0MPUTE_CRAWL_CLI: '1' }), 'cli');
});

test('deriveProfile without a model: niches the site actually talks about', async () => {
  const { pages } = await SP.crawlSite('acme.example', { maxPages: 4, fetchPage: fakeFetch, fetchSitemap: noSitemap });
  const p = await P.deriveProfile('acme.example', pages, { ai: null });
  const names = p.niches.map((n) => n.name);
  assert.ok(names.includes('Agentic engineering'));
  assert.ok(names.includes('Software consulting'));
  assert.ok(!names.includes('GPU and compute rental'), 'nothing on the site about GPUs');
  assert.ok(!names.includes('Blockchain and payments'));
  assert.equal(p.method, 'library');
  assert.equal(p.domain, 'acme.example');
});

test('deriveProfile with a model: ungrounded niches dropped, generic keywords removed, library niches kept', async () => {
  const { pages } = await SP.crawlSite('acme.example', { maxPages: 4, fetchPage: fakeFetch, fetchSitemap: noSitemap });
  const ai = {
    generateObject: async () => ({
      provider: 'c0mpute',
      object: {
        company: 'Acme Labs', summary: 'Agentic engineering and software consulting.',
        niches: [
          { name: 'Agentic engineering', keywords: ['ai agents', 'agentic', 'services'], evidence: 'Agentic engineering for government' },
          { name: 'Satellite launch', keywords: ['rocket', 'launch vehicle'], evidence: 'made up' },
        ],
        capabilities: ['Build AI agents'], naics: ['541511', 'x', '5415'], not_a_fit: ['construction'],
      },
    }),
  };
  const p = await P.deriveProfile('acme.example', pages, { ai });
  const names = p.niches.map((n) => n.name);
  assert.ok(names.includes('Agentic engineering'));
  assert.ok(!names.includes('Satellite launch'), 'a niche the site never mentions is dropped');
  assert.ok(names.includes('Software consulting'), 'library niche the model missed is added');
  assert.ok(!p.niches.find((n) => n.name === 'Agentic engineering').keywords.includes('services'));
  assert.equal(p.naics[0], '541511', "the model's valid code first; 'x' and '5415' dropped");
  assert.ok(p.naics.includes('541715') && p.naics.includes('541512'), 'NAICS of the niches kept are added');
  assert.ok(p.naics.every((c) => /^\d{6}$/.test(c)));
  assert.equal(p.niches.filter((n) => /agentic/i.test(n.name)).length, 1, 'the library twin is merged, not duplicated');
  assert.equal(p.method, 'ai:c0mpute');
});

test('buildProfile: index, activate, re-screen open bids; filters and site search follow', async () => {
  S._reset();
  N.setActiveProfile(null);
  for (const [ext, title] of [['1', 'Agentic AI assistant for permit intake'], ['2', 'Website hosting and DevOps support'], ['3', 'Janitorial services'], ['4', 'GPU cluster rental']]) {
    S.upsertSolicitation({ source: 't', ext_id: ext, title, due_at: soon });
  }
  assert.equal(S.getSolicitation('t:2').status, 'new', 'default profile includes cloud/hosting');
  assert.equal(S.getSolicitation('t:4').status, 'new', 'default profile includes GPU rental');
  S.setSolicitation('t:4', { status: 'scored', fit_score: 70, fit: { method: 'ai', score: 70 } });
  S.queueIntervention({ key: 'decide_bid:t:4', kind: 'decide_bid', solicitation_id: 't:4', title: 'Worth a bid? GPU', body: 'x' });
  S.queueIntervention({ key: 'decide_bid:t:1', kind: 'decide_bid', solicitation_id: 't:1', title: 'Worth a bid? Agentic', body: 'x' });

  const r = await P.buildProfile('acme.example', { maxPages: 4, fetchPage: fakeFetch, fetchSitemap: noSitemap, ai: null });
  assert.equal(r.pages, 4);
  assert.deepEqual(r.via, { 'c0mpute:bridge': 4 });
  assert.equal(N.activeProfile().domain, 'acme.example');
  assert.equal(S.getSolicitation('t:2').status, 'skipped', 'hosting is not in Acme\'s niches: filtered out before any read');
  assert.equal(S.getSolicitation('t:1').status, 'new');
  assert.equal(S.getSolicitation('t:4').status, 'scored', 'scored work is kept');

  const inNiche = S.searchSolicitations({ niche: 'in' }).map((s) => s.id);
  assert.deepEqual(inNiche, ['t:1']);
  assert.deepEqual(S.searchSolicitations({ niche: 'Agentic engineering' }).map((s) => s.id), ['t:1']);
  assert.ok(S.searchSolicitations({ niche: 'out' }).map((s) => s.id).includes('t:4'));
  assert.deepEqual(S.listInterventions({ niche: 'in' }).map((i) => i.solicitation_id), ['t:1'], 'the GPU card is filtered out of the queue');
  assert.equal(S.listInterventions({ niche: 'all' }).length, 2);
  assert.ok(S.stats().by_niche['Agentic engineering'] >= 1);

  const hits = P.searchPages('fractional cto');
  assert.equal(hits[0].url, 'https://acme.example/services');

  // A switched-off niche stays off after a re-read.
  P.saveProfile({ ...N.activeProfile(), niches: N.activeProfile().niches.map((n) => (n.name === 'Agentic engineering' ? { ...n, enabled: false } : n)) });
  await P.buildProfile('acme.example', { maxPages: 4, fetchPage: fakeFetch, fetchSitemap: noSitemap, ai: null });
  assert.equal(N.activeProfile().niches.find((n) => n.name === 'Agentic engineering').enabled, false);
  N.setActiveProfile(null);
});

test('HTTP: profile is public, edits need the operator key and re-screen; niche filter on API and pages', async () => {
  S._reset();
  P.saveProfile({ domain: 'acme.example', niches: [{ name: 'Agentic engineering', keywords: ['agentic', 'ai agents?'] }], naics: ['541715'] });
  S.upsertSolicitation({ source: 't', ext_id: 'a', title: 'Agentic case worker assistant', due_at: soon });
  S.upsertSolicitation({ source: 't', ext_id: 'w', title: 'Website redesign', due_at: soon });

  const pub = await (await app.request('/api/v1/profile')).json();
  assert.equal(pub.data.domain, 'acme.example');
  assert.equal(pub.data.pages, undefined, 'page list is operator-only');
  assert.equal((await app.request('/api/v1/profile', { method: 'PUT', body: '{}' })).status, 401);
  assert.equal((await app.request('/api/v1/profile/crawl', { method: 'POST', body: '{}' })).status, 401);

  const ids = async (q) => (await (await app.request(`/api/v1/solicitations?${q}`)).json()).data.map((s) => s.id);
  assert.deepEqual(await ids('niche=in'), ['t:a']);
  assert.equal((await ids('niche=all')).length, 2);

  const put = await app.request('/api/v1/profile', { method: 'PUT', headers: OP, body: JSON.stringify({ niches: [{ name: 'Agentic engineering', keywords: ['agentic'] }, { name: 'Web', keywords: ['website'] }] }) });
  assert.equal(put.status, 200);
  const j = await put.json();
  assert.equal(j.data.screened.in_niche, 2);
  assert.equal(S.getSolicitation('t:w').status, 'new', 'website bid came back in');

  const pushed = await app.request('/api/v1/profile/pages', { method: 'POST', headers: OP, body: JSON.stringify({ domain: 'acme.example', pages: [{ url: 'https://acme.example/', title: 'Acme', text: 'Agentic engineering and AI agents. Software consulting, IT consulting, fractional CTO.', via: 'c0mpute:cli' }] }) });
  assert.equal(pushed.status, 200);
  const pj = await pushed.json();
  assert.deepEqual(pj.data.via, { 'c0mpute:cli': 1 });

  const page = await (await app.request('/profile')).text();
  assert.match(page, /Organizations and niches/);
  assert.match(page, /acme\.example/);
  const sols = await (await app.request('/solicitations')).text();
  assert.match(sols, /Only bids in our niches/);
  N.setActiveProfile(null);
});

test('MCP lists the profile tools', async () => {
  const r = await app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });
  const names = (await r.json()).result.tools.map((t) => t.name);
  for (const t of ['get_profile', 'search_profile_pages', 'crawl_profile', 'update_profile']) assert.ok(names.includes(t), t);
});
