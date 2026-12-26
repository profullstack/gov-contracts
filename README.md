# @profullstack/gov-contracts

Find government contract opportunities, read the RFP, score the fit, draft the proposal, and submit it in one click: AI agents on a c0mpute browser price it, register on the vendor portal and submit. Hosted at **gov.procurement** (Moshpit name; clearnet relay `https://gov.procurement.pit.world`).

```
our website -> spider (c0mpute crawl.fetch) -> index (FTS5) -> AI names our niches   (weekly, /profile)
                                                                     |
ingest  ->  niche filter  ->  read the RFP  ->  score the fit  ->  draft a proposal  ->  [Submit] one click
(6 h)       out-of-niche      notice + PDFs      c0mpute AI          letter, approach,      price, final PDF, rent a
            bids stop here                       (OpenAI/Claude      compliance, forms,     c0mpute browser, register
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

The pipeline itself (ingest, read, score, draft) never starts a submission on its own; `test/safety.test.js` keeps that true, along with operator-only submit surfaces. The only thing that starts a submission is an operator's authorization — the per-bid click, or Autopilot below.

## Autopilot: submit without the per-bid click

Autopilot is a **standing authorization**. An operator turns it on once, with guardrails, and the pipeline then submits every drafted bid that clears them — no per-bid click — using the exact same agents and flow as the one-click path. Turning it on records the operator and time as the authorization every auto-submission carries (`authorized_by` = `autopilot:<operator>`); turning it off clears it. It never changes what the agents do, the human-only line, or the price ceiling.

Guardrails (all optional, sane defaults):

| Guardrail | Default | Meaning |
| --- | --- | --- |
| `min_fit` | 70 | only bids the model scored at least this (0–100) |
| `max_price_usd` | 50000 | a bid the agents would price **above** this is not auto-submitted — it waits as a card. `null` = no ceiling |
| `require_url` | true | only bids with an official solicitation link; email/mail-only bids stay a card |
| `orgs` | all | restrict to chosen organization ids |
| `max_per_day` / `max_concurrent` | 10 / 2 | throttles, so a bad niche profile can't fan out |
| `notify` | true | on a human handoff (CAPTCHA/ID/2FA/fee/signature) or a ceiling stop, POST a short message to `GOV_NOTIFY_WEBHOOK` (Slack/Discord/any) with the take-over link |

Governments still impose steps no software can do — CAPTCHAs, Login.gov identity proofing, 2FA and emailed codes, fees, wet signatures. Autopilot does not remove those (nothing can); it makes them the *only* interruption, and pushes a notification with the live take-over link instead of stalling silently. Set it on `/queue` (the Autopilot panel), `POST /api/v1/autopilot`, or MCP `set_autopilot`; read it with `GET /api/v1/autopilot` or `get_autopilot`.

## Sources

Where to look comes from Datamart's contracts registry (the Profullstack connector's `contracts_sources`, served at `mcp.profullstack.com/contracts`). gov-contracts reads the ones with a public feed:

| Source | Level | How |
|---|---|---|
| SAM.gov contract opportunities | federal | Public search every 6 h (7 niche queries); the official Opportunities API instead when `SAM_API_KEY` is set. Full notice, NAICS, set-aside, contacts, up to 3 public PDF attachments read per notice. |
| County of Los Angeles (LACoBids) | county | The county's open-solicitations CSV every 6 h. |
| Forwarded bid digests (email) | any | `POST /api/v1/ingest/digest` or `gov-contracts digest < mail.txt`. MyGovWatch parsed exactly; other layouts by a model. Tracking links are dropped, never opened. |
| UK Contracts Finder | national (GB) | Free OCDS search, last 7 days every 6 h (England, all values, below-threshold included). |
| UK Find a Tender | national (GB) | Free OCDS release packages, last 14 days every 6 h, cursor-paged (UK-wide, above threshold). |
| CanadaBuys open tender notices | national (CA) | The Government of Canada's open-data CSV every 12 h (~900 open tenders). |
| Ireland via TED | national (IE) | The EU's TED Search API (anonymous; a read-only POST query), Irish contract notices, last 21 days every 12 h. |
| Victoria (Australia) open tenders | national (AU) | tenders.vic.gov.au's server-rendered open list (robots.txt allows it), every 12 h. Its firewall rejects Node fetch's extra headers, so this adapter uses node:https with `Accept: */*`. |

Cal eProcure and most city portals block automated reads; their bids arrive through digests, and the queue tells a person where to look. Not read yet: federal Australia (AusTender blocks automated reads of open tenders; its open API covers awards only), South Australia (list needs a login), NSW and WA (403), and New Zealand (GETS has no feed).

### Emailed bids

Some buyers take proposals only by email (Redwood City's permit/CRM RFP). The agent then answers with the exact address and subject line from the instructions; the address must appear in a page or RFP PDF it actually read, or it is refused. The proposal PDF goes out from the company mailbox (`GOV_SMTP_HOST/PORT/USER/PASS/FROM`, Forward Email) with a Bcc to the sender, and the message id is recorded as the confirmation. `src/mailer.js` is the only mail transport and `submit.js` (behind the Submit click) its only caller; `test/safety.test.js` enforces both.

### Bidding across borders

Every foreign notice carries a verdict for a US supplier (`src/sources/intl.js`), shown as a pill and written into the notice so the fit step weighs it:

| Country | US company can bid? | Register on |
|---|---|---|
| United Kingdom | Yes. Any supplier may bid under the Procurement Act 2023; on covered (GPA, above-threshold) tenders a US supplier has the same rights as a UK one. Below-threshold contracts may be reserved for UK suppliers or SMEs (flagged when the notice says so). | Central Digital Platform (Find a Tender), then the buyer's e-tendering portal |
| Canada | Yes when the tender lists the WTO GPA (about 40%). CFTA-only tenders may favour Canadian suppliers; security-cleared work needs a Canadian sponsor. | CanadaBuys (SAP Business Network) |
| Ireland | Yes: above-threshold EU tenders are open to GPA parties, the US included. | etenders.gov.ie |
| Australia (Victoria) | Yes: the Australia-US FTA and the WTO GPA cover state procurement above the thresholds; large projects add Local Jobs First. | tenders.vic.gov.au |

Bids abroad are priced in the buyer's currency (our USD rate at `FX_<CUR>`, rough defaults GBP 0.79, CAD 1.38, EUR 0.92), and the agents register on that country's portal.

## Our niches, read from our website

Bids are filtered by what the bidder actually sells, read from its own site (`PROFILE_DOMAIN`, default `profullstack.com`), not a hand-written list:

1. **Spider** (`src/spider.js`): sitemap first, then same-site links, service and about pages first, up to `PROFILE_MAX_PAGES` (40). Each page is fetched through c0mpute's `crawl.fetch` workload first, via a `c0mpute jobs serve` bridge (`C0MPUTE_JOBS_URL` + `C0MPUTE_JOBS_TOKEN`) or the local `c0mpute crawl fetch` CLI (`C0MPUTE_CRAWL_CLI=1`). When the network has no free crawl worker (`network_busy`, twice) or neither is set, pages are read directly (robots.txt, public addresses only, one request at a time). Every page records which path read it.
2. **Index** (`src/profile.js`): pages go into SQLite with an FTS5 index (`/api/v1/profile/search`, MCP `search_profile_pages`), so a proposal can cite what the site says.
3. **Niches**: a model (c0mpute first, OpenAI/Claude fallback) names 3-8 niches, the words a bid title uses for each, NAICS codes and what is never a fit. A niche whose keywords never appear on the site is dropped; generic one-word keywords ("services", "solutions") are dropped; library niches the site clearly uses (`NICHE_LIBRARY` in `src/niche.js`: software development, software consulting, agentic engineering, automation, cybersecurity, cloud, GPU rental...) are added by name. With no model the library alone decides.
4. **Filter**: every bid gets a niche match (title first; body words count only with a tech title or one of our NAICS codes; never-a-fit words sink it). Out-of-niche bids are never read, scored or drafted. `/solicitations` and the queue show **Our niches** by default, with one chip per niche and "Everything". A new or edited profile re-screens every open bid.

Operators edit it at `/profile` (switch niches off, change keywords, add a niche, NAICS, never-a-fit words); switched-off niches stay off after the weekly re-read. CLI: `gov-contracts niches`, `gov-contracts profile crawl profullstack.com --local` (crawl from your machine with the c0mpute spider, then upload), `gov-contracts profile set --off "Blockchain and payments"`.

## Organizations

One instance can bid as more than one organization: a software firm and a sales lead generation firm, or a client's company. Each organization (`src/orgs.js`) has its own:

- **Niches**, read from its own website or picked from the library (which includes "Sales and lead generation"). Every bid is matched against all organizations and belongs to the best match (the default organization on a tie). `/solicitations?org=` and `/queue?org=` filter by organization.
- **Company details**: legal name, DBA, entity type, EIN, SAM.gov UEI, CAGE, DUNS, state entity number, vendor IDs, certifications, address, contact, letterhead line and about paragraph. Identifiers are checked and formatted (an EIN is 9 digits, a UEI 12 characters, a CAGE code 5). The EIN, DUNS, street, ZIP and phone are private: agents type them into forms as placeholders, a model never sees them, and the public API and pages never return them.
- **Letterhead**: proposals for another organization carry its name and details, not the Profullstack mark.

Fit scoring, drafting, pricing, the PDF and the submission agents all run as the organization the bid belongs to. The default organization keeps reading `GOV_COMPANY` underneath what is saved, so details kept in the vault keep working.

Manage them at `/profile` (operators), `gov-contracts orgs` / `org add|set|show|rm`, the API (`/api/v1/orgs`) or MCP (`list_orgs`, `save_org`, `delete_org`).

There is no OpenOrg spec: the house convention for a business is an [OpenProfile.md](https://logicsrc.com/openprofile) with `Kind: organization`. Each organization is published at `/orgs/<id>/openprofile.md` (public fields only), and adding one with a website imports its details from that site's `/.well-known/openprofile.md` when it publishes one.

## Fit and drafts

The niche filter keeps the model to the bids that could matter. The model (c0mpute first via `@profullstack/ai-providers`, Anthropic/OpenAI fallback, short c0mpute timeout) returns a 0-100 score, verdict, requirements, forms and registrations. Brand-name license/renewal/maintenance buys are capped at 45 (they need an authorized reseller). 60+ gets a draft in three small parts; 40-59 gets a "worth a bid?" card. Drafts never contain a price, and only list forms whose names appear in what was read.

## Surfaces

- **Web / PWA**: `/` (stats, best fits in our niches), `/solicitations?niche=` (Submit per row), `/profile` (our niches), `/s/:id`, `/submissions/:id` (live), `/queue?niche=` (Sign in with CoinPay; operators by CoinPay `sub` allowlist, never email), `/p/:id` proposal. Installable.
- **HTTP API**: `/api/v1/solicitations?niche=in|out|all|<name>`, `/profile`, `/profile/search`, `/sources`, `/stats`; operator: `/interventions?niche=`, `/proposals/:id`, `/solicitations/:id/draft`, `/solicitations/:id/submit`, `/submissions/:id` (+ `/continue`, `/cancel`), `/autopilot` (GET/POST), `/ingest/digest`, `/run/:job` (`profile`, `rescreen`), `POST /profile/crawl`, `POST /profile/pages`, `PUT /profile`. See `/docs`.
- **MCP**: streamable HTTP at `/mcp`: `search_solicitations` (niche filter), `get_solicitation`, `list_sources`, `stats`, `get_profile`, `search_profile_pages`; operator (Bearer key): `list_interventions`, `get_proposal`, `resolve_intervention`, `draft_proposal`, `submit_bid`, `get_submission`, `continue_submission`, `cancel_submission`, `get_autopilot`, `set_autopilot`, `ingest_digest`, `crawl_profile`, `update_profile`.
- **CLI + TUI**: `npx @profullstack/gov-contracts search software --niche "Agentic engineering"`, `niches`, `site <words>`, `profile crawl|set|rescreen`, `submit <id>`, `submission <id>`, `continue <id>`, `queue`, `card`, `done`, `tui`, `mcp` (stdio bridge), `serve`.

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
| `GOV_NOTIFY_WEBHOOK` | optional: Autopilot posts a short message here (Slack/Discord/any) on a human handoff or price-ceiling stop |
| `COINPAY_X402_KEY`, `CRAWL_PAY_TO` | paid day pass past the free rate |
| `DRAFT_MIN_FIT` (60), `DECIDE_MIN_FIT` (40) | thresholds |
| `PROFILE_DOMAIN` (profullstack.com), `PROFILE_MAX_PAGES` (40), `PROFILE_EVERY` (7d), `PROFILE_DISABLED` | the website the niches are read from |
| `C0MPUTE_JOBS_URL`, `C0MPUTE_JOBS_TOKEN` / `C0MPUTE_CRAWL_CLI=1`, `C0MPUTE_CRAWL_TIMEOUT_MS` (25000), `C0MPUTE_CRAWL_MAX_PRICE` (0.01) | spider through c0mpute `crawl.fetch`; `C0MPUTE_CRAWL=0` reads directly |
| `C0MPUTE_ACCOUNT_KEY` | a full c0mpute account key (`c0k_`) that rents the agent's browser; OAuth app keys cannot rent |
| `GOV_COMPANY` | JSON company profile for forms: legal_name, street, city, state, zip, contact_name, contact_email, phone, uei, ein... |
| `GOV_PORTAL_LOGINS` | JSON `{"sam.gov": {"username","password"}, "*": {...}}` for portals we already have accounts on |
| `GOV_PORTAL_NEW_PASSWORD` | password the agent uses when it creates a portal account |
| `AGENT_MAX_STEPS` (120), `AGENT_HARD_STEPS` (360) | the agent's step budget is soft: it grows from the first to the second while the agent makes progress; when it is spent, or the agent repeats itself, the run pauses as `waiting_human` with the live browser open (finish it yourself or click Continue for a fresh budget) instead of failing |
| `GOV_RATE_USD_HOUR` (150), `AGENT_C0MPUTE_TIMEOUT_MS` (20000), `SUBMIT_BROWSER_MINUTES` (180), `HANDOFF_WAIT_MS` (45 min) | pricing and agent tuning |

Deploy: `sh deploy/deploy.sh` (c0mpute Apps, state in `/data`).

## License

MIT, Profullstack, Inc.
