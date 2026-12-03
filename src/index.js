/** @profullstack/gov-contracts: library entry. The hosted app is ./server (src/app.js). */
export { HUMAN_ONLY, NEEDS_AUTHORIZATION, READ_ONLY_HOSTS, DRAFT_BANNER, assertAuthorized } from './safety.js';
export { startSubmission, resumeSubmission, cancelSubmission, companyProfile, priceProposal, finalMarkdown } from './submit.js';
export { markdownToPdf, decodePng, textWidth } from './pdf.js';
export { brand, MEDIA_KIT } from './brand.js';
export { PROFILE, prefilter, scoreFit, keywordFit, FitSchema } from './fit.js';
export { ADAPTERS, listSources, registry, sam, lacounty, digest } from './sources/index.js';
export { parseDigest, parseMyGovWatch } from './sources/digest.js';
export { draftProposal, toMarkdown, vendorPortals, ProposalSchema } from './propose.js';
export { ingestSource, ingestDigest, workTick, startDaemon } from './pipeline.js';
export { makeAi, aiStatus } from './ai.js';
export { DEFAULT_PROFILE, NICHE_LIBRARY, nicheMatch, normalizeProfile, activeProfile, setActiveProfile } from './niche.js';
export { crawlSite, makePageFetcher, extractLinks, parseSitemap, pageSummary } from './spider.js';
export { buildProfile, applyPages, deriveProfile, getProfile, saveProfile, rescreen, searchPages } from './profile.js';
export { VERSION } from './version.js';
export { listOrgs, getOrg, createOrg, saveCompany, deleteOrg, setDefaultOrg, normalizeCompany, orgToOpenProfile, companyFromOpenProfile, COMPANY_FIELDS } from './orgs.js';
export { withOrg, currentOrg, matchBest } from './niche.js';
