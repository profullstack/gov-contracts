# @profullstack/gov-contracts

Find government contract opportunities, read the RFP, score the fit, draft the proposal, and submit it in one click: AI agents on a c0mpute browser price it, register on the vendor portal and submit. Hosted at **gov.procurement** (Moshpit name; clearnet relay `https://gov.procurement.pit.world`).

```
ingest  ->  read the RFP  ->  score the fit  ->  draft a proposal  ->  [Submit] one click
(6 h)       notice + PDFs      c0mpute AI          letter, approach,      price, final PDF, rent a
                                (OpenAI/Claude      compliance, forms,     c0mpute browser, register
                                 fallback)          pricing structure      on the portal, submit,
                                                                           record the confirmation
```

## One-click submit

An operator clicks **Submit** on `/solicitations` or `/s/:id` (or `POST /api/v1/solicitations/:id/submit`, MCP `submit_bid`, CLI `gov-contracts submit <id>`). The click is the authorization, recorded on the submission with who and when. Then, in the background:

1. **Draft** the proposal if there is none.
2. **Price** it: the model prices the draft's pricing structure at `GOV_RATE_USD_HOUR` (default $150/h), or the operator types a price next to the button.
3. **Final text + PDF**: the draft banner and `[TO CONFIRM]` placeholders come out, the price table and contact block go in.
4. **Rent a c0mpute browser** (DIP 0041: a real TronBrowser on a c0mpute node, `POST c0mpute.com/api/v1/rentals {kind: "browser"}`, driven over CDP through the gateway's `/browse/v1/ws`).
5. **Register** on each vendor portal we are not on yet (SAM.gov, LA County WebVen, Cal eProcure), then **submit** on the solicitation's own page or portal: sign in or sign up, upload the PDF, enter the price, acknowledge addenda, accept the standard certifications, read back the confirmation number.
6. **Record it**: submission `submitted` with the confirmation, proposal `submitted`, the queue cards closed, the browser stopped.

`/submissions/:id` shows it live: status, every agent step, a **Watch live** link (c0mpute.com/browse, watch only) and **Take over**. When a page needs a person (CAPTCHA, Login.gov identity proofing, a 2FA or emailed code, a wet signature, a fee), the run pauses as `waiting_human`, a card lands in the queue with the take-over link, and **Continue** (with an optional note such as a code) resumes the agent in the same browser. Bids that can only be emailed or mailed become a card with the final text; there is no mail transport.

The agent (`src/agent.js`) observes the page (numbered elements in the page and same-origin frames, visible text), asks the model for one JSON action (goto, click, type, select, check, upload, key, human, done, fail) and does it with trusted CDP input. AI is c0mpute first, Anthropic/OpenAI fallback, with backoff when a provider rate-limits. **Secrets never reach a model**: portal passwords and sensitive company fields (EIN, bank, street, ZIP, phone) appear in prompts only as `{{placeholders}}`, are substituted when typed, and are redacted if a page echoes them.

The pipeline itself (ingest, read, score, draft) never starts a submission; `test/safety.test.js` keeps that true, along with operator-only submit surfaces and no mail transport.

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

- **Web / PWA**: `/` (stats, best fits), `/solicitations` (Submit per row), `/s/:id`, `/submissions/:id` (live), `/queue` (Sign in with CoinPay; operators by CoinPay `sub` allowlist, never email), `/p/:id` proposal. Installable.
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
| `C0MPUTE_ACCOUNT_KEY` | a full c0mpute account key (`c0k_`) that rents the agent's browser; OAuth app keys cannot rent |
| `GOV_COMPANY` | JSON company profile for forms: legal_name, street, city, state, zip, contact_name, contact_email, phone, uei, ein... |
| `GOV_PORTAL_LOGINS` | JSON `{"sam.gov": {"username","password"}, "*": {...}}` for portals we already have accounts on |
| `GOV_PORTAL_NEW_PASSWORD` | password the agent uses when it creates a portal account |
| `GOV_RATE_USD_HOUR` (150), `AGENT_C0MPUTE_TIMEOUT_MS` (20000), `SUBMIT_BROWSER_MINUTES` (180), `HANDOFF_WAIT_MS` (45 min) | pricing and agent tuning |

Deploy: `sh deploy/deploy.sh` (c0mpute Apps, state in `/data`).

## License

MIT, Profullstack, Inc.
