#!/usr/bin/env node
/**
 * gov-contracts CLI + TUI. Talks to the hosted API (GOV_CONTRACTS_API, default
 * https://gov.procurement.pit.world). Operator commands need GOV_CONTRACTS_KEY.
 * `serve` runs your own instance (API, MCP, PWA and the scheduled updater).
 * `submit` is the operator's one click: AI agents on a c0mpute browser price,
 * register and submit the bid. `done` records what a person did by hand.
 */
import { createInterface } from 'node:readline/promises';
import { readFileSync } from 'node:fs';

const API = (process.env.GOV_CONTRACTS_API || 'https://gov.procurement.pit.world').replace(/\/$/, '');
const KEY = process.env.GOV_CONTRACTS_KEY || '';
const [, , cmd = 'help', ...args] = process.argv;

const flags = {};
const pos = [];
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith('--')) {
    const k = args[i].slice(2);
    flags[k] = args[i + 1] && !args[i + 1].startsWith('--') ? args[++i] : true;
  } else pos.push(args[i]);
}

async function call(path, { method = 'GET', body, raw } = {}) {
  const headers = { accept: 'application/json' };
  if (KEY) headers.authorization = `Bearer ${KEY}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(`${API}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (raw) return r.text();
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message || j?.error?.code || `HTTP ${r.status}`);
  return j.data ?? j;
}

const out = (v) => (flags.json ? console.log(JSON.stringify(v, null, 2)) : null);
const line = (s) => `${s.fit_score != null ? String(s.fit_score).padStart(3) + '  ' : ''}${String(s.due_at || '').slice(0, 10).padEnd(10)}  ${s.title.slice(0, 80)}\n${' '.repeat(s.fit_score != null ? 5 : 0)}${' '.repeat(12)}${s.agency || ''} · ${s.id}`;
const stdin = async () => {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
};

const HELP = `gov-contracts: government contract opportunities, read and drafted. Submitting stays human.

  gov-contracts search [words] [--niche in|out|all|<name>] [--level federal|state|county|city] [--source sam|lacounty|digest] [--order fit|due|new|niche] [--limit N]
  gov-contracts orgs                   organizations that bid here (one instance can bid as several)
  gov-contracts niches [--org <id>]    an organization's niche profile (read from its website) and bids per niche
  gov-contracts site <words>           search our indexed website pages
  gov-contracts show <id>              one solicitation (e.g. sam:<notice id>, lacounty:50629)
  gov-contracts sources                where opportunities come from
  gov-contracts stats
operator (GOV_CONTRACTS_KEY):
  gov-contracts queue [--status open|done|dismissed|all] [--niche in|all|<name>]
  gov-contracts profile crawl [domain] [--pages 40] [--local]   re-read the site; --local crawls from here
                                       (c0mpute crawl.fetch via C0MPUTE_JOBS_URL or the c0mpute CLI, direct fallback)
  gov-contracts profile set --niches '[{"name":"...","keywords":["..."]}]' | --naics 541511,541512 | --off "Niche name"
  gov-contracts profile rescreen
  gov-contracts org add "<name>" [domain] [--niches "Sales and lead generation"]
  gov-contracts org set <id> --ein 12-3456789 --uei <12> --cage <5> --street .. --city .. --state .. --zip ..
                                       --contact_name .. --contact_email .. --phone .. --certifications "SB, WOSB" [--default]
  gov-contracts org show <id> | org rm <id>
  gov-contracts card <id>              one card, with the text to copy
  gov-contracts done <id> [note]       record that YOU did it (confirmation number, UEI...)
  gov-contracts dismiss <id> [note]
  gov-contracts proposal <id>          markdown of a draft (proposal id or solicitation id)
  gov-contracts draft <solicitation id>
  gov-contracts submit <solicitation id> [--price 12345]   one click: agents register + submit
  gov-contracts autopilot                show the standing authorization and its guardrails
  gov-contracts autopilot on|off [--min-fit 70 --max-price 50000|none --per-day 10 --concurrent 2 --orgs a,b --no-url --no-notify]
  gov-contracts submission <id>        status, steps, what the agent needs from you
  gov-contracts continue <id> [note]   after you did the step in the live browser
  gov-contracts submissions
  gov-contracts digest [file]          add the bids listed in a forwarded digest (or stdin)
  gov-contracts run ingest-sam|ingest-lacounty|work
  gov-contracts tui                    work the queue in the terminal
other:
  gov-contracts mcp                    stdio MCP bridge to ${API}/mcp
  gov-contracts serve                  run your own instance (PORT, DB_PATH, ...)
  --json for machine output. GOV_CONTRACTS_API=${API}`;

async function tui() {
  if (!KEY) throw new Error('tui needs GOV_CONTRACTS_KEY (the operator key).');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (;;) {
      const items = await call('/api/v1/interventions?status=open');
      console.log(`\n\x1b[1mgov.procurement queue\x1b[0m  ${items.length} open  (${API})\n`);
      items.slice(0, 30).forEach((iv, i) => console.log(`${String(i + 1).padStart(2)}. [${iv.kind}] ${iv.title.slice(0, 90)}${iv.due_at ? `  due ${String(iv.due_at).slice(0, 10)}` : ''}`));
      const a = (await rl.question('\nNumber to open, r = refresh, q = quit: ')).trim().toLowerCase();
      if (a === 'q' || a === '') break;
      if (a === 'r') continue;
      const iv = items[Number(a) - 1];
      if (!iv) continue;
      const full = await call(`/api/v1/interventions/${iv.id}`);
      console.log(`\n\x1b[1m${full.title}\x1b[0m\n${full.agency || ''}\n\n${full.body}\n${full.open_url ? `\nOpen: ${full.open_url}` : ''}`);
      if (full.copy_text) console.log(`\n--- text to copy (${full.copy_text.length} chars) ---\n${full.copy_text.slice(0, 3000)}${full.copy_text.length > 3000 ? '\n[...] (gov-contracts card ' + full.id + ' for all of it)' : ''}`);
      const act = (await rl.question('\nd = mark done, x = dismiss, enter = back: ')).trim().toLowerCase();
      if (act === 'd' || act === 'x') {
        const note = await rl.question('Note (confirmation number, UEI, reason): ');
        await call(`/api/v1/interventions/${iv.id}`, { method: 'POST', body: { status: act === 'd' ? 'done' : 'dismissed', note } });
        console.log('Recorded.');
      }
    }
  } finally {
    rl.close();
  }
}

/** stdio <-> streamable HTTP: one JSON-RPC message per line. */
async function mcpBridge() {
  const rl = createInterface({ input: process.stdin });
  for await (const l of rl) {
    if (!l.trim()) continue;
    let msg;
    try { msg = JSON.parse(l); } catch { continue; }
    try {
      const r = await fetch(`${API}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(KEY ? { authorization: `Bearer ${KEY}` } : {}) },
        body: JSON.stringify(msg),
      });
      const t = await r.text();
      if (msg.id === undefined) continue;
      const data = t.startsWith('event:') || t.startsWith('data:') ? t.split('\n').filter((x) => x.startsWith('data:')).map((x) => x.slice(5).trim()).join('') : t;
      process.stdout.write((data || JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: `HTTP ${r.status}` } })) + '\n');
    } catch (e) {
      if (msg.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: String(e.message || e) } }) + '\n');
    }
  }
}

const commands = {
  async help() { console.log(HELP); },
  async search() {
    const p = new URLSearchParams();
    if (pos.length) p.set('q', pos.join(' '));
    for (const k of ['level', 'source', 'order', 'limit', 'niche', 'org']) if (flags[k]) p.set(k, flags[k]);
    const rows = await call(`/api/v1/solicitations?${p}`);
    if (flags.json) return out(rows);
    rows.forEach((s) => console.log(line(s)));
    if (!rows.length) console.log('No open solicitations match.');
  },
  async show() {
    const s = await call(`/api/v1/solicitations/${encodeURIComponent(pos[0] || '')}`);
    if (flags.json) return out(s);
    console.log(`${s.title}\n${s.agency || ''}\nNumber: ${s.number || 'n/a'}  Due: ${s.due_at || 'n/a'}  Level: ${s.level}\n${s.url || ''}\n\n${(s.description || '').slice(0, 2500)}`);
    if (s.fit) console.log(`\nFit ${s.fit_score}/100 (${s.fit.verdict}): ${s.fit.summary}`);
  },
  async sources() {
    const rows = await call('/api/v1/sources');
    if (flags.json) return out(rows);
    rows.forEach((r) => console.log(`${r.gov_contracts ? '●' : '○'} ${r.name}  [${r.level || ''}]  ${r.gov_contracts ? r.gov_contracts.ingest : 'link only'}\n  ${r.official_url || ''}`));
  },
  async orgs() {
    const rows = await call('/api/v1/orgs');
    if (flags.json) return out(rows);
    for (const o of rows) {
      console.log(`${o.default ? '●' : '○'} ${o.name}  [${o.id}]  ${o.domain || 'no website'}  ${o.open_bids} open bids\n    ${o.niches.join(', ') || 'no niches yet'}`);
      if (o.missing?.length) console.log(`    missing for most bids: ${o.missing.join(', ')}`);
    }
  },
  async org() {
    const sub = pos[0];
    const FIELDS = ['legal_name', 'dba', 'entity_type', 'state_of_incorporation', 'year_founded', 'employees', 'ein', 'uei', 'cage', 'duns', 'state_entity_number', 'state_vendor_ids', 'certifications', 'small_business', 'street', 'city', 'state', 'zip', 'country', 'contact_name', 'contact_title', 'contact_email', 'phone', 'website', 'tagline', 'boilerplate'];
    const company = Object.fromEntries(FIELDS.filter((k) => flags[k] !== undefined).map((k) => [k, flags[k] === true ? 'true' : String(flags[k])]));
    if (sub === 'add') {
      if (!pos[1]) throw new Error('org add "<name>" [domain] [--niches "A,B"] [--ein ...]');
      return console.log(JSON.stringify(await call('/api/v1/orgs', { method: 'POST', body: { name: pos[1], domain: pos[2], niches: flags.niches ? String(flags.niches).split(',').map((x) => x.trim()) : [], company } }), null, 2));
    }
    if (sub === 'set') {
      if (!pos[1]) throw new Error('org set <id> --ein 12-3456789 --uei ... --street ... (see `gov-contracts help`)');
      return console.log(JSON.stringify(await call(`/api/v1/orgs/${encodeURIComponent(pos[1])}`, { method: 'PUT', body: { company, ...(flags.name ? { name: flags.name } : {}), ...(flags.domain ? { domain: flags.domain } : {}), ...(flags.default ? { default: true } : {}) } }), null, 2));
    }
    if (sub === 'rm') return console.log(JSON.stringify(await call(`/api/v1/orgs/${encodeURIComponent(pos[1] || '')}`, { method: 'DELETE' }), null, 2));
    if (sub === 'show') return console.log(JSON.stringify(await call(`/api/v1/orgs/${encodeURIComponent(pos[1] || '')}`), null, 2));
    throw new Error('org add | set | show | rm');
  },
  async niches() {
    const p = await call(`/api/v1/profile${flags.org ? `?org=${encodeURIComponent(flags.org)}` : ''}`);
    if (flags.json) return out(p);
    console.log(`${p.company} (${p.domain || 'no site'})  source: ${p.source}${p.method ? ` · ${p.method}` : ''}${p.crawled_at ? ` · read ${p.crawled_at.slice(0, 16)}` : ''} · ${p.indexed_pages} pages${p.crawling ? ` · reading ${p.crawling} now` : ''}\n${p.summary}\n`);
    const counts = Object.fromEntries((p.niche_counts || []).map((r) => [r.niche, r.n]));
    for (const n of p.niches) console.log(`${n.enabled === false ? '○' : '●'} ${n.name}  (${counts[n.name] || 0} open bids)\n    ${n.keywords.slice(0, 12).join(', ')}`);
    console.log(`\nNAICS ${p.naics.join(', ')}`);
  },
  async site() {
    const rows = await call(`/api/v1/profile/search?q=${encodeURIComponent(pos.join(' '))}`);
    if (flags.json) return out(rows);
    rows.forEach((r) => console.log(`${r.title || r.url}\n  ${r.url}\n  ${r.snippet}`));
    if (!rows.length) console.log('No indexed page matches.');
  },
  async profile() {
    const sub = pos[0] || 'show';
    if (sub === 'show') return commands.niches();
    if (sub === 'rescreen') return console.log(JSON.stringify(await call('/api/v1/run/rescreen', { method: 'POST' }), null, 2));
    if (sub === 'crawl') {
      const domain = pos[1] || (await call('/api/v1/profile')).domain;
      const maxPages = Number(flags.pages || 40);
      if (!flags.local) return console.log(JSON.stringify(await call('/api/v1/profile/crawl', { method: 'POST', body: { domain, max_pages: maxPages, org: flags.org } }), null, 2));
      if (!process.env.C0MPUTE_JOBS_URL && process.env.C0MPUTE_CRAWL_CLI === undefined) process.env.C0MPUTE_CRAWL_CLI = '1';
      process.env.GOV_CONTRACTS_LOCAL = '1';
      const { crawlSite, makePageFetcher } = await import('../src/spider.js');
      const fetchPage = makePageFetcher();
      console.error(`reading ${domain} (up to ${maxPages} pages; c0mpute ${fetchPage.mode || 'off'}, direct fallback)`);
      const crawl = await crawlSite(domain, { maxPages, fetchPage, onPage: (p) => console.error(`  ${p.via.padEnd(14)} ${p.url}`) });
      for (const n of crawl.notes) console.error(`  note: ${n}`);
      if (!crawl.pages.length) throw new Error(`no readable pages: ${crawl.errors.map((e) => e.error).slice(0, 3).join('; ')}`);
      console.error(`read ${crawl.pages.length} pages ${JSON.stringify(crawl.via)}; uploading`);
      return console.log(JSON.stringify(await call('/api/v1/profile/pages', { method: 'POST', body: { domain, pages: crawl.pages, org: flags.org } }), null, 2));
    }
    if (sub === 'set') {
      const body = {};
      if (flags.niches) body.niches = JSON.parse(flags.niches);
      if (flags.naics) body.naics = String(flags.naics).split(',');
      if (flags.negative) body.negative_keywords = String(flags.negative).split(',');
      if (flags.off || flags.on) {
        const cur = await call('/api/v1/profile');
        const flip = (name, on) => { const n = cur.niches.find((x) => x.name.toLowerCase() === String(name).toLowerCase()); if (!n) throw new Error(`no niche named ${name}`); n.enabled = on; };
        if (flags.off) flip(flags.off, false);
        if (flags.on) flip(flags.on, true);
        body.niches = cur.niches;
      }
      return console.log(JSON.stringify((await call('/api/v1/profile', { method: 'PUT', body })).screened, null, 2));
    }
    throw new Error('profile show | crawl [domain] [--local] | set ... | rescreen');
  },
  async stats() { console.log(JSON.stringify(await call('/api/v1/stats'), null, 2)); },
  async queue() {
    const rows = await call(`/api/v1/interventions?status=${flags.status || 'open'}&niche=${encodeURIComponent(flags.niche || 'in')}${flags.org ? `&org=${encodeURIComponent(flags.org)}` : ''}`);
    if (flags.json) return out(rows);
    rows.forEach((iv) => console.log(`${iv.id}  [${iv.kind}] ${iv.title.slice(0, 90)}${iv.due_at ? `  due ${String(iv.due_at).slice(0, 10)}` : ''}`));
    if (!rows.length) console.log('Nothing waiting.');
  },
  async card() {
    const iv = await call(`/api/v1/interventions/${pos[0]}`);
    if (flags.json) return out(iv);
    console.log(`${iv.title}\n\n${iv.body}\n${iv.open_url ? `\nOpen: ${iv.open_url}\n` : ''}${iv.copy_text ? `\n${iv.copy_text}` : ''}`);
  },
  async done() { console.log(JSON.stringify(await call(`/api/v1/interventions/${pos[0]}`, { method: 'POST', body: { status: 'done', note: pos.slice(1).join(' ') } }), null, 2)); },
  async dismiss() { console.log(JSON.stringify(await call(`/api/v1/interventions/${pos[0]}`, { method: 'POST', body: { status: 'dismissed', note: pos.slice(1).join(' ') } }), null, 2)); },
  async proposal() { process.stdout.write(await call(`/api/v1/proposals/${encodeURIComponent(pos[0] || '')}?format=md`, { raw: true })); },
  async draft() { console.log(JSON.stringify(await call(`/api/v1/solicitations/${encodeURIComponent(pos[0] || '')}/draft`, { method: 'POST' }), null, 2)); },
  async submit() { console.log(JSON.stringify(await call(`/api/v1/solicitations/${encodeURIComponent(pos[0] || '')}/submit`, { method: 'POST', body: flags.price ? { price: Number(flags.price) } : {} }), null, 2)); },
  async autopilot() {
    // `autopilot` reads; `autopilot on|off [--min-fit --max-price --per-day --concurrent --orgs a,b --no-url --no-notify]` sets.
    const sub = (pos[0] || '').toLowerCase();
    if (sub !== 'on' && sub !== 'off') return console.log(JSON.stringify(await call('/api/v1/autopilot'), null, 2));
    const body = { enabled: sub === 'on' };
    if (flags['min-fit'] != null) body.min_fit = Number(flags['min-fit']);
    if (flags['max-price'] != null) body.max_price_usd = flags['max-price'] === 'none' ? null : Number(flags['max-price']);
    if (flags['per-day'] != null) body.max_per_day = Number(flags['per-day']);
    if (flags.concurrent != null) body.max_concurrent = Number(flags.concurrent);
    if (flags.orgs != null) body.orgs = String(flags.orgs).split(',').map((s) => s.trim()).filter(Boolean);
    body.require_url = !flags['no-url'];
    body.notify = !flags['no-notify'];
    console.log(JSON.stringify(await call('/api/v1/autopilot', { method: 'POST', body }), null, 2));
  },
  async submission() {
    const b = await call(`/api/v1/submissions/${encodeURIComponent(pos[0] || '')}`);
    if (flags.json) return out(b);
    console.log(`${b.status}${b.confirmation ? `  confirmation ${b.confirmation}` : ''}${b.price ? `  $${b.price.total}` : ''}${b.error ? `\nerror: ${b.error}` : ''}${b.human_reason ? `\nneeds you: ${b.human_reason}\nopen ${API}/submissions/${b.id}` : ''}`);
    for (const e of (b.log || []).slice(-15)) console.log(`  ${String(e.at).slice(11, 19)} ${e.stage || ''} ${e.action || ''} ${e.result || ''}`);
  },
  async continue() { console.log(JSON.stringify(await call(`/api/v1/submissions/${encodeURIComponent(pos[0] || '')}/continue`, { method: 'POST', body: { note: pos.slice(1).join(' ') } }), null, 2)); },
  async submissions() {
    for (const b of await call('/api/v1/submissions')) console.log(`${b.status.padEnd(14)} ${String(b.due_at || '').slice(0, 10).padEnd(10)} ${b.title.slice(0, 70)}  ${b.id}`);
  },
  async digest() {
    const text = pos[0] ? readFileSync(pos[0], 'utf8') : await stdin();
    if (!text.trim()) throw new Error('Give a file or pipe the digest text on stdin.');
    console.log(JSON.stringify(await call('/api/v1/ingest/digest', { method: 'POST', body: { text } }), null, 2));
  },
  async run() { console.log(JSON.stringify(await call(`/api/v1/run/${pos[0] || 'work'}`, { method: 'POST' }), null, 2)); },
  tui,
  mcp: mcpBridge,
  async serve() { await import('../src/server.js'); },
};

const fn = commands[cmd] || commands.help;
fn().catch((e) => {
  console.error(`gov-contracts: ${e.message || e}`);
  process.exit(1);
});
