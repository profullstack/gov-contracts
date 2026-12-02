/**
 * Sources. WHERE to look is Datamart's contracts registry (the Profullstack
 * connector's `contracts_sources` tool, served at mcp.profullstack.com/contracts);
 * this package adds HOW to read the ones that have a public feed. A registry
 * entry without an adapter stays a link for a person.
 */
import { http } from '../http.js';
import * as digest from './digest.js';
import * as lacounty from './lacounty.js';
import * as sam from './sam.js';

export const REGISTRY_URL = process.env.CONTRACTS_REGISTRY_URL || 'https://mcp.profullstack.com/contracts';

/** Adapters by short source name. `provider` is the Datamart provider id. */
export const ADAPTERS = {
  sam: { provider: sam.ID, level: 'federal', name: 'SAM.gov contract opportunities', every: '6h', ingest: sam.ingest, readDocs: sam.readDocs, scheduled: true },
  lacounty: { provider: lacounty.ID, level: 'county', name: 'County of Los Angeles open solicitations (LACoBids)', every: '6h', ingest: lacounty.ingest, readDocs: lacounty.readDocs, scheduled: true, officialUrl: lacounty.LIST_URL },
  digest: { provider: digest.ID, level: 'any', name: 'Forwarded bid digests (email)', ingest: null, readDocs: digest.readDocs, scheduled: false },
};

export const adapterFor = (source) => ADAPTERS[source] || null;

let cache = { at: 0, providers: null };

/** Datamart's registry, cached for an hour; the last good copy on error. */
export async function registry({ fetcher = http() } = {}) {
  if (process.env.GOV_OFFLINE === '1') return cache.providers || [];
  if (cache.providers && Date.now() - cache.at < 3600_000) return cache.providers;
  try {
    const doc = await fetcher.json(REGISTRY_URL);
    cache = { at: Date.now(), providers: Array.isArray(doc?.providers) ? doc.providers : [] };
  } catch {
    cache.at = Date.now() - 3000_000; // retry in ~10 min
  }
  return cache.providers || [];
}

/** Registry entries joined with what gov-contracts can read today. */
export async function listSources(opts) {
  const providers = await registry(opts);
  const byProvider = Object.fromEntries(Object.entries(ADAPTERS).map(([key, a]) => [a.provider, { ...a, key }]));
  const rows = providers.map((p) => ({
    id: p.id,
    name: p.name,
    organization: p.organization,
    level: p.jurisdiction?.level ?? null,
    official_url: p.official_url ?? null,
    datamart_state: p.headline_state ?? null,
    gov_contracts: byProvider[p.id] ? { source: byProvider[p.id].key, ingest: byProvider[p.id].scheduled ? `every ${byProvider[p.id].every}` : 'on demand' } : null,
  }));
  for (const [name, a] of Object.entries(ADAPTERS)) {
    if (!rows.some((r) => r.id === a.provider)) {
      rows.push({ id: a.provider, name: a.name, organization: null, level: a.level, official_url: a.officialUrl ?? null, datamart_state: null, gov_contracts: { source: name, ingest: a.scheduled ? `every ${a.every}` : 'on demand' } });
    }
  }
  return rows;
}

export { digest, lacounty, sam };
