# @profullstack/gov-contracts

Find government contract opportunities, read the RFP, score the fit, draft the proposal, and queue every step that needs a person. Hosted at **gov.procurement** (Moshpit name; clearnet relay `https://gov.procurement.pit.world`).

```
our website -> spider (c0mpute crawl.fetch) -> index (FTS5) -> AI names our niches   (weekly, /profile)
                                                                     |
ingest  ->  niche filter  ->  read the RFP  ->  score the fit  ->  draft a proposal  ->  human queue
(6 h)       out-of-niche      notice + PDFs      c0mpute AI          letter, approach,      price it, sign forms,
            bids stop here                       (OpenAI/Claude      compliance, forms,     register on the portal,
                                                  fallback)          pricing structure      review and SUBMIT BY HAND
```

## The hard line

The system **never** submits a proposal, registers a vendor account, signs or certifies anything, sets a price, or contacts an agency. Those are legal and business commitments, so each one is an intervention card a person works and marks done (with the confirmation number, UEI, vendor number...). There is no mail transport, portal login or form posting in this package, and `test/safety.test.js` keeps it that way. Source adapters only `GET`, from a fixed list of read-only hosts, politely (robots.txt, one request at a time per host, 2 s apart, 429 hold-back).

## Sources

Where to look comes from Datamart's contracts registry (the Profullstack connector's `contracts_sources`, served at `mcp.profullstack.com/contracts`). gov-contracts reads the ones with a public feed:

| Source | Level | How |
|---|---|---|
| SAM.gov contract opportunities | federal | Public search every 6 h (7 niche queries); the official Opportunities API instead when `SAM_API_KEY` is set. Full notice, NAICS, set-aside, contacts, up to 3 public PDF attachments read per notice. |
| County of Los Angeles (LACoBids) | county | The county's open-solicitations CSV every 6 h. |
| Forwarded bid digests (email) | any | `POST /api/v1/ingest/digest` or `gov-contracts digest < mail.txt`. MyGovWatch parsed exactly; other layouts by a model. Tracking links are dropped, never opened. |

Cal eProcure and most city portals block automated reads; their bids arrive through digests, and the queue tells a person where to look.

## Our niches, read from our website

Bids are filtered by what the bidder actually sells, read from its own site (`PROFILE_DOMAIN`, default `profullstack.com`), not a hand-written list:

1. **Spider** (`src/spider.js`): sitemap first, then same-site links, service and about pages first, up to `PROFILE_MAX_PAGES` (40). Each page is fetched through c0mpute's `crawl.fetch` workload first, via a `c0mpute jobs serve` bridge (`C0MPUTE_JOBS_URL` + `C0MPUTE_JOBS_TOKEN`) or the local `c0mpute crawl fetch` CLI (`C0MPUTE_CRAWL_CLI=1`). When the network has no free crawl worker (`network_busy`, twice) or neither is set, pages are read directly (robots.txt, public addresses only, one request at a time). Every page records which path read it.
2. **Index** (`src/profile.js`): pages go into SQLite with an FTS5 index (`/api/v1/profile/search`, MCP `search_profile_pages`), so a proposal can cite what the site says.
3. **Niches**: a model (c0mpute first, OpenAI/Claude fallback) names 3-8 niches, the words a bid title uses for each, NAICS codes and what is never a fit. A niche whose keywords never appear on the site is dropped; generic one-word keywords ("services", "solutions") are dropped; library niches the site clearly uses (`NICHE_LIBRARY` in `src/niche.js`: software development, software consulting, agentic engineering, automation, cybersecurity, cloud, GPU rental...) are added by name. With no model the library alone decides.
4. **Filter**: every bid gets a niche match (title first; body words count only with a tech title or one of our NAICS codes; never-a-fit words sink it). Out-of-niche bids are never read, scored or drafted. `/solicitations` and the queue show **Our niches** by default, with one chip per niche and "Everything". A new or edited profile re-screens every open bid.

Operators edit it at `/profile` (switch niches off, change keywords, add a niche, NAICS, never-a-fit words); switched-off niches stay off after the weekly re-read. CLI: `gov-contracts niches`, `gov-contracts profile crawl profullstack.com --local` (crawl from your machine with the c0mpute spider, then upload), `gov-contracts profile set --off "Blockchain and payments"`.

## Fit and drafts

The niche filter keeps the model to the bids that could matter. The model (c0mpute first via `@profullstack/ai-providers`, Anthropic/OpenAI fallback, short c0mpute timeout) returns a 0-100 score, verdict, requirements, forms and registrations. Brand-name license/renewal/maintenance buys are capped at 45 (they need an authorized reseller). 60+ gets a draft in three small parts; 40-59 gets a "worth a bid?" card. Drafts never contain a price, and only list forms whose names appear in what was read.

## Surfaces

- **Web / PWA**: `/` (stats, best fits in our niches), `/solicitations?niche=`, `/profile` (our niches), `/s/:id`, `/queue?niche=` (Sign in with CoinPay; operators by CoinPay `sub` allowlist, never email), `/p/:id` proposal. Installable.
- **HTTP API**: `/api/v1/solicitations?niche=in|out|all|<name>`, `/profile`, `/profile/search`, `/sources`, `/stats`; operator: `/interventions?niche=`, `/proposals/:id`, `/solicitations/:id/draft`, `/ingest/digest`, `/run/:job` (`profile`, `rescreen`), `POST /profile/crawl`, `POST /profile/pages`, `PUT /profile`. See `/docs`.
- **MCP**: streamable HTTP at `/mcp`: `search_solicitations` (niche filter), `get_solicitation`, `list_sources`, `stats`, `get_profile`, `search_profile_pages`; operator (Bearer key): `list_interventions`, `get_proposal`, `resolve_intervention`, `draft_proposal`, `ingest_digest`, `crawl_profile`, `update_profile`.
- **CLI + TUI**: `npx @profullstack/gov-contracts search software --niche "Agentic engineering"`, `niches`, `site <words>`, `profile crawl|set|rescreen`, `queue`, `card`, `done`, `tui`, `mcp` (stdio bridge), `serve`.

Public reads: 60 a minute free, then a $1 USDC day pass (CoinPay / x402). Operators are not metered.

## Run your own

```sh
pnpm install
DB_PATH=./data/gov.db OPERATOR_API_KEY=... C0MPUTE_API_KEY=... node src/server.js
```

| Env | |
|---|---|
| `DB_PATH` | SQLite file (`/data/gov-contracts.db` in the image) |
| `OPERATOR_API_KEY` | Bearer key for operator API/MCP/CLI |
| `OPERATOR_SUBS` | CoinPay `sub`s allowed to work the queue (comma-separated) |
| `COINPAY_OAUTH_CLIENT_ID`, `COINPAY_OAUTH_CLIENT_SECRET` | Sign in with CoinPay |
| `C0MPUTE_API_KEY`, `C0MPUTE_MODELS`, `C0MPUTE_TIMEOUT_MS` | AI (c0mpute first) |
| `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` | AI fallback |
| `SAM_API_KEY` | optional: official SAM.gov API |
| `COINPAY_X402_KEY`, `CRAWL_PAY_TO` | paid day pass past the free rate |
| `DRAFT_MIN_FIT` (60), `DECIDE_MIN_FIT` (40) | thresholds |
| `PROFILE_DOMAIN` (profullstack.com), `PROFILE_MAX_PAGES` (40), `PROFILE_EVERY` (7d), `PROFILE_DISABLED` | the website the niches are read from |
| `C0MPUTE_JOBS_URL`, `C0MPUTE_JOBS_TOKEN` / `C0MPUTE_CRAWL_CLI=1`, `C0MPUTE_CRAWL_TIMEOUT_MS` (25000), `C0MPUTE_CRAWL_MAX_PRICE` (0.01) | spider through c0mpute `crawl.fetch`; `C0MPUTE_CRAWL=0` reads directly |

Deploy: `sh deploy/deploy.sh` (c0mpute Apps, state in `/data`).

## License

MIT, Profullstack, Inc.
