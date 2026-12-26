/**
 * MCP server (streamable HTTP, stateless). Public tools read solicitations and
 * sources; operator tools (Bearer OPERATOR_API_KEY on the connection) work the
 * queue. submit_bid is the operator's one click: AI agents on a c0mpute browser
 * then price, register and submit. No tool emails anyone.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { bearerIsOperator } from './auth.js';
import { listSources } from './sources/index.js';
import { publicSolicitation, startDraft } from './service.js';
import { ingestDigest } from './pipeline.js';
import { applyPages, buildProfile, crawlRunning, getProfile, rescreen, saveProfile, searchPages } from './profile.js';
import { createOrg, deleteOrg, getOrg, listOrgs, publicOrg, renameOrg, saveCompany, setDefaultOrg } from './orgs.js';
import { NICHE_LIBRARY } from './niche.js';
import { cancelSubmission, resumeSubmission, startSubmission } from './submit.js';
import { getAutopilot, setAutopilot, eligibleForAutopilot } from './autopilot.js';
import {
  documentsFor, getProposal, getSolicitation, getSubmission, latestProposal, listInterventions, nicheCounts, orgCounts, resolveIntervention, searchSolicitations, stats,
} from './store.js';
import { VERSION } from './version.js';

const text = (v) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] });
const fail = (msg) => ({ isError: true, content: [{ type: 'text', text: msg }] });
const NEED_KEY = 'Operator tool: send the gov-contracts operator key as "Authorization: Bearer <key>" on the MCP connection.';

export const TOOL_NAMES = [
  'search_solicitations', 'get_solicitation', 'list_sources', 'stats',
  'list_interventions', 'get_proposal', 'resolve_intervention', 'draft_proposal', 'ingest_digest',
  'get_profile', 'search_profile_pages', 'crawl_profile', 'update_profile', 'list_orgs', 'save_org', 'delete_org',
  'submit_bid', 'get_submission', 'continue_submission', 'cancel_submission',
  'get_autopilot', 'set_autopilot',
];

export function buildMcpServer({ isOperator = false } = {}) {
  const server = new McpServer(
    { name: 'gov.procurement', version: VERSION },
    {
      instructions:
        'gov.procurement finds government contract opportunities (SAM.gov, LA County, forwarded bid digests), reads the RFP, scores fit for Profullstack and drafts proposals. ' +
        'Operators submit with one call: submit_bid starts AI agents on a c0mpute browser that price the bid, register on the vendor portal if needed and submit it. ' +
        'When get_submission shows waiting_human, a person must act in the live browser (CAPTCHA, ID verification, a code), then continue_submission. ' +
        'Typical loop: search_solicitations -> get_solicitation -> (operator) submit_bid -> get_submission until submitted.',
    },
  );
  const op = (fn) => async (args) => {
    if (!isOperator) return fail(NEED_KEY);
    try { return text(await fn(args)); } catch (e) { return fail(String(e?.message || e)); }
  };
  const pub = (fn) => async (args) => {
    try { return text(await fn(args)); } catch (e) { return fail(String(e?.message || e)); }
  };

  server.registerTool('search_solicitations', {
    description: 'Open government solicitations. Filter by keyword, level (federal|state|county|city), source (sam|lacounty|digest) and niche ("in" = any of our niches, the default; a niche name from get_profile; "out"; "all"). Ordered by fit (operators) or due date.',
    inputSchema: {
      q: z.string().optional(), level: z.enum(['federal', 'state', 'county', 'city']).optional(), source: z.enum(['sam', 'lacounty', 'digest']).optional(),
      niche: z.string().max(80).optional(), org: z.string().max(40).optional().describe('organization id from list_orgs: only its bids'), order: z.enum(['fit', 'due', 'new', 'niche']).optional(), limit: z.number().int().min(1).max(100).optional(),
    },
    annotations: { readOnlyHint: true },
  }, pub(({ q, level, source, niche, org, order, limit }) => searchSolicitations({ q, level, source, niche: niche || 'in', org: org && getOrg(org) ? org : undefined, order: order || (isOperator ? 'fit' : 'due'), limit: limit || 25 }).map((s) => publicSolicitation(s, isOperator))));

  server.registerTool('get_solicitation', {
    description: 'One solicitation by id (e.g. "sam:<notice id>", "lacounty:50629"), with the documents read for it.',
    inputSchema: { id: z.string() },
    annotations: { readOnlyHint: true },
  }, pub(({ id }) => {
    const s = getSolicitation(id);
    if (!s) throw new Error('not found');
    const p = isOperator ? latestProposal(id) : null;
    return { ...publicSolicitation(s, isOperator), documents: documentsFor(id, { withText: false }), ...(p ? { proposal: { id: p.id, version: p.version, status: p.status } } : {}) };
  }));

  server.registerTool('list_sources', {
    description: "Where contract opportunities come from: Datamart's contracts registry joined with the sources gov-contracts reads.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, pub(() => listSources()));

  server.registerTool('stats', { description: 'Counts by status, source and level, and the last run of each job.', inputSchema: {}, annotations: { readOnlyHint: true } }, pub(() => stats()));

  server.registerTool('list_interventions', {
    description: 'Operator: the human intervention queue (cards a person must work).',
    inputSchema: { status: z.enum(['open', 'done', 'dismissed', 'all']).optional(), kind: z.string().optional(), niche: z.string().max(80).optional().describe('"in" (default), a niche name, "out" or "all"') },
    annotations: { readOnlyHint: true },
  }, op(({ status, kind, niche }) => listInterventions({ status: status || 'open', kind, niche: niche || 'in' }).map(({ copy_text, ...iv }) => ({ ...iv, has_copy_text: !!copy_text }))));

  server.registerTool('get_proposal', {
    description: 'Operator: a proposal draft (markdown) by proposal id, or the latest for a solicitation id.',
    inputSchema: { id: z.string() },
    annotations: { readOnlyHint: true },
  }, op(({ id }) => {
    const p = getProposal(id) || latestProposal(id);
    if (!p) throw new Error('not found');
    return { id: p.id, solicitation_id: p.solicitation_id, version: p.version, status: p.status, markdown: p.markdown };
  }));

  server.registerTool('resolve_intervention', {
    description: 'Operator: record that a PERSON did (done) or skipped (dismissed) a card, with a note (confirmation number, UEI, reason). Does not perform the action.',
    inputSchema: { id: z.string(), status: z.enum(['done', 'dismissed', 'open']), note: z.string().max(2000).optional() },
  }, op(({ id, status, note }) => {
    const r = resolveIntervention(id, { status, note, by: 'mcp operator key' });
    if (!r) throw new Error('not found');
    return r;
  }));

  server.registerTool('draft_proposal', {
    description: 'Operator: (re)draft a proposal for a solicitation in the background; its cards appear in the queue when done.',
    inputSchema: { id: z.string() },
  }, op(({ id }) => startDraft(id)));

  server.registerTool('ingest_digest', {
    description: 'Operator: add every solicitation listed in a forwarded bid digest (plain text). Links in it are ignored.',
    inputSchema: { text: z.string().max(200_000) },
  }, op(({ text: body }) => ingestDigest(body)));

  server.registerTool('get_profile', {
    description: "The bidder's niche profile, read from its own website: niches with keywords, NAICS codes, what is never a fit, and how many open bids fall in each niche. Bids are filtered by it.",
    inputSchema: { org: z.string().max(40).optional().describe('organization id from list_orgs; the default organization when omitted') },
    annotations: { readOnlyHint: true },
  }, pub(({ org }) => ({ ...getProfile(org && getOrg(org) ? org : undefined), crawling: crawlRunning(), niche_counts: nicheCounts(org && getOrg(org) ? org : undefined) })));

  server.registerTool('search_profile_pages', {
    description: "Full-text search over the bidder's indexed website pages (evidence for a capability claim in a proposal).",
    inputSchema: { q: z.string().max(200), limit: z.number().int().min(1).max(50).optional() },
    annotations: { readOnlyHint: true },
  }, pub(({ q, limit }) => searchPages(q, { limit })));

  server.registerTool('crawl_profile', {
    description: "Operator: re-read a website (c0mpute crawl.fetch first, direct fallback), derive the niches with a model and re-screen every open bid. Runs in the background; poll get_profile. Pass pages instead to use pages you already read.",
    inputSchema: {
      domain: z.string().max(253),
      org: z.string().max(40).optional().describe('organization id; the default organization when omitted'),
      max_pages: z.number().int().min(1).max(200).optional(),
      pages: z.array(z.object({ url: z.string(), title: z.string().optional(), description: z.string().optional(), headings: z.array(z.string()).optional(), text: z.string().optional(), via: z.string().optional() })).max(200).optional(),
    },
  }, op(async ({ domain, org, max_pages, pages }) => {
    const orgId = org && getOrg(org) ? org : undefined;
    if (pages?.length) return applyPages(domain, pages, { orgId });
    if (crawlRunning()) return { status: 'already running', domain: crawlRunning() };
    buildProfile(domain, { maxPages: max_pages, orgId }).catch((e) => console.error('profile crawl failed', String(e?.message || e).slice(0, 200)));
    return { status: 'crawling', domain };
  }));

  server.registerTool('update_profile', {
    description: 'Operator: edit the niche profile (niches [{name, keywords, enabled}], naics, negative_keywords, not_a_fit, summary) and re-screen open bids.',
    inputSchema: {
      niches: z.array(z.object({ name: z.string(), keywords: z.array(z.string()), enabled: z.boolean().optional() })).max(20).optional(),
      naics: z.array(z.string()).max(20).optional(), negative_keywords: z.array(z.string()).max(120).optional(),
      not_a_fit: z.array(z.string()).max(12).optional(), summary: z.string().max(1500).optional(),
      org: z.string().max(40).optional().describe('organization id; the default organization when omitted'),
    },
  }, op(({ org, ...edits }) => {
    const orgId = org && getOrg(org) ? org : undefined;
    const cur = getProfile(orgId);
    const clean = Object.fromEntries(Object.entries(edits).filter(([, v]) => v !== undefined));
    const p = saveProfile({ ...cur, ...clean, source: cur.source?.startsWith('site:') && !cur.source.endsWith('+edited') ? `${cur.source}+edited` : cur.source === 'new' ? 'custom' : cur.source }, orgId);
    return { org: cur.org_id, profile: p, screened: rescreen() };
  }));

  server.registerTool('list_orgs', {
    description: 'The organizations that bid from here (one instance can bid as several companies or lines of business), each with its niches, NAICS codes and open bid count. Operators also get company details (EIN, UEI, CAGE, address, contact) and what is still missing for most bids.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, pub(() => { const n = orgCounts(); return listOrgs().map((o) => ({ ...publicOrg(o, isOperator), open_bids: n[o.id] || 0 })); }));

  server.registerTool('save_org', {
    description: 'Operator: add an organization (no id) or edit one (id). `niches` picks starting niches by library name (for example "Sales and lead generation"); with a `domain`, call crawl_profile with the returned id to read its website for niches. `company` sets details such as legal_name, ein, uei, cage, street, city, state, zip, contact_name, contact_email, phone, certifications; an empty string removes a field. Re-screens open bids.',
    inputSchema: {
      id: z.string().max(40).optional(), name: z.string().max(120).optional(), domain: z.string().max(253).optional(),
      niches: z.array(z.string().max(80)).max(20).optional(), company: z.record(z.string(), z.union([z.string(), z.boolean()])).optional(), make_default: z.boolean().optional(),
    },
  }, op(({ id, name, domain, niches, company, make_default }) => {
    let o;
    if (id) {
      if (!getOrg(id)) throw new Error('no such organization');
      if (company) saveCompany(id, company);
      if (name !== undefined || domain !== undefined) renameOrg(id, { name, domain });
      o = getOrg(id);
    } else {
      o = createOrg({ name, domain, niches: niches || [], company: company || {} }, { library: NICHE_LIBRARY });
    }
    if (make_default) setDefaultOrg(o.id);
    return { org: publicOrg(getOrg(o.id), true), screened: rescreen() };
  }));

  server.registerTool('delete_org', {
    description: 'Operator: remove an organization (never the default one). Its bids go back to whichever remaining organization they match.',
    inputSchema: { id: z.string().max(40) },
  }, op(({ id }) => {
    if (!deleteOrg(id)) throw new Error('no such organization');
    return { deleted: id, screened: rescreen() };
  }));

  server.registerTool('submit_bid', {
    description: 'Operator: the one click. AI agents on a c0mpute browser draft (if needed), price (or use `price`), register on the vendor portal if we are not on it, and submit the bid. Runs in the background; poll get_submission.',
    inputSchema: { id: z.string().describe('solicitation id'), price: z.number().positive().optional().describe('firm total in USD; omit to let the agent price it') },
  }, op(({ id, price }) => {
    const b = startSubmission(id, { by: 'mcp operator key', at: new Date().toISOString() }, { price });
    return { id: b.id, status: b.status, page: `/submissions/${b.id}` };
  }));

  server.registerTool('get_submission', {
    description: 'Operator: where a submission stands: status, price, the agent\'s recent steps, what a person must do if waiting_human, the confirmation number once submitted.',
    inputSchema: { id: z.string() },
  }, op(({ id }) => {
    const b = getSubmission(id);
    if (!b) throw new Error('not found');
    const { shot, takeover_url, final_markdown, log, ...rest } = b;
    return { ...rest, steps: log.slice(-25) };
  }));

  server.registerTool('continue_submission', {
    description: 'Operator: after a person finished the step the agent asked for, let the agent carry on (note: anything it should know, like a code).',
    inputSchema: { id: z.string(), note: z.string().max(1000).optional() },
  }, op(({ id, note }) => resumeSubmission(id, note)?.status ?? 'not found'));

  server.registerTool('cancel_submission', {
    description: 'Operator: stop a running submission and release its browser.',
    inputSchema: { id: z.string() },
  }, op(({ id }) => cancelSubmission(id)?.status ?? 'not found'));

  server.registerTool('get_autopilot', {
    description: 'Operator: read the standing authorization (Autopilot) and its guardrails, plus how many bids clear them right now.',
    inputSchema: {},
  }, op(() => { const ap = getAutopilot(); return { ...ap, eligible_now: ap.enabled ? eligibleForAutopilot(ap).length : null }; }));

  server.registerTool('set_autopilot', {
    description: 'Operator: turn Autopilot on/off and set guardrails. When enabled is true the pipeline submits every drafted bid that clears the guardrails with no per-bid click; this call is the standing authorization. A bid priced over max_price_usd is never auto-submitted (it waits as a card). Human steps (CAPTCHA, ID, 2FA, fees, wet signatures) still hand over the live browser.',
    inputSchema: {
      enabled: z.boolean().describe('turn Autopilot on or off'),
      min_fit: z.number().min(0).max(100).optional().describe('only bids the model scored at least this (default 70)'),
      max_price_usd: z.number().min(0).nullable().optional().describe('price ceiling in USD; null = no ceiling (default 50000)'),
      require_url: z.boolean().optional().describe('only bids with an official link (default true)'),
      orgs: z.array(z.string()).nullable().optional().describe('only these organization ids, or null for all'),
      max_per_day: z.number().min(1).max(100).optional(),
      max_concurrent: z.number().min(1).max(10).optional(),
      notify: z.boolean().optional().describe('push a notification (GOV_NOTIFY_WEBHOOK) on a human handoff'),
    },
  }, op((patch) => { const ap = setAutopilot(patch, { by: 'mcp operator key' }); return { ...ap, eligible_now: ap.enabled ? eligibleForAutopilot(ap).length : null }; }));

  return server;
}

export async function handleMcp(request) {
  const server = buildMcpServer({ isOperator: bearerIsOperator(request.headers.get('authorization')) });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
}
