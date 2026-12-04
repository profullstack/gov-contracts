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
import * as uk from './uk.js';
import * as canadabuys from './canadabuys.js';
import * as ted from './ted.js';
import * as austates from './austates.js';

export const REGISTRY_URL = process.env.CONTRACTS_REGISTRY_URL || 'https://mcp.profullstack.com/contracts';

/** Adapters by short source name. `provider` is the Datamart provider id. */
export const ADAPTERS = {
  sam: { provider: sam.ID, level: 'federal', name: 'SAM.gov contract opportunities', every: '6h', ingest: sam.ingest, readDocs: sam.readDocs, scheduled: true },
  lacounty: { provider: lacounty.ID, level: 'county', name: 'County of Los Angeles open solicitations (LACoBids)', every: '6h', ingest: lacounty.ingest, readDocs: lacounty.readDocs, scheduled: true, officialUrl: lacounty.LIST_URL },
  digest: { provider: digest.ID, level: 'any', name: 'Forwarded bid digests (email)', ingest: null, readDocs: digest.readDocs, scheduled: false },
  // English-speaking governments abroad (free, keyless feeds); each notice says whether a US supplier may bid (sources/intl.js).
  ukcf: { provider: uk.CF_ID, level: 'national', country: 'GB', name: 'UK Contracts Finder (England, all values)', every: '6h', ingest: uk.ingestContractsFinder, readDocs: uk.readDocs, scheduled: true, officialUrl: 'https://www.contractsfinder.service.gov.uk/' },
  ukfts: { provider: uk.FTS_ID, level: 'national', country: 'GB', name: 'UK Find a Tender (UK-wide, above threshold)', every: '6h', ingest: uk.ingestFindATender, readDocs: uk.readDocs, scheduled: true, officialUrl: 'https://www.find-tender.service.gov.uk/' },
  canadabuys: { provider: canadabuys.ID, level: 'national', country: 'CA', name: 'CanadaBuys open tender notices (Government of Canada)', every: '12h', ingest: canadabuys.ingest, readDocs: canadabuys.readDocs, scheduled: true, officialUrl: canadabuys.LIST_URL },
  ted: { provider: ted.ID, level: 'national', country: 'IE', name: 'Ireland contract notices (EU TED)', every: '12h', ingest: ted.ingest, readDocs: ted.readDocs, scheduled: true, officialUrl: 'https://ted.europa.eu/' },
  auvic: { provider: austates.STATES.vic.id, level: 'national', country: 'AU', name: 'Victoria (Australia) open tenders', every: '12h', ingest: austates.ingestFor('vic'), readDocs: austates.readDocs, scheduled: true, officialUrl: 'https://www.tenders.vic.gov.au/' },
};
// Not read (yet): federal Australia (AusTender 403s automated reads of open ATMs; its open API covers awards only),
// South Australia (list needs a login), NSW/WA (403), QLD (no list we may read), New Zealand (GETS publishes no feed). Their bids can arrive through digests.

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

export { digest, lacounty, sam, uk, canadabuys, ted, austates };
