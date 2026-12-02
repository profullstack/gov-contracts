# @profullstack/gov-contracts

Find government contract opportunities, read the RFP, score the fit, draft the proposal, and queue every step that needs a person. Hosted at **gov.procurement** (Moshpit name; clearnet relay `https://gov.procurement.pit.world`).

```
ingest  ->  read the RFP  ->  score the fit  ->  draft a proposal  ->  human queue
(6 h)       notice + PDFs      c0mpute AI          letter, approach,      price it, sign forms,
                                (OpenAI/Claude      compliance, forms,     register on the portal,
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

## Fit and drafts

A free keyword pre-filter (whole words, title-led, our NAICS codes) keeps the model to the bids that could matter. The model (c0mpute first via `@profullstack/ai-providers`, Anthropic/OpenAI fallback, short c0mpute timeout) returns a 0-100 score, verdict, requirements, forms and registrations. Brand-name license/renewal/maintenance buys are capped at 45 (they need an authorized reseller). 60+ gets a draft in three small parts; 40-59 gets a "worth a bid?" card. Drafts never contain a price, and only list forms whose names appear in what was read.

## Surfaces

- **Web / PWA**: `/` (stats, best fits), `/solicitations`, `/s/:id`, `/queue` (Sign in with CoinPay; operators by CoinPay `sub` allowlist, never email), `/p/:id` proposal. Installable.
- **HTTP API**: `/api/v1/solicitations`, `/sources`, `/stats`; operator: `/interventions`, `/proposals/:id`, `/solicitations/:id/draft`, `/ingest/digest`, `/run/:job`. See `/docs`.
- **MCP**: streamable HTTP at `/mcp`: `search_solicitations`, `get_solicitation`, `list_sources`, `stats`; operator (Bearer key): `list_interventions`, `get_proposal`, `resolve_intervention`, `draft_proposal`, `ingest_digest`.
- **CLI + TUI**: `npx @profullstack/gov-contracts search software`, `queue`, `card`, `done`, `tui`, `mcp` (stdio bridge), `serve`.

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

Deploy: `sh deploy/deploy.sh` (c0mpute Apps, state in `/data`).

## License

MIT, Profullstack, Inc.
