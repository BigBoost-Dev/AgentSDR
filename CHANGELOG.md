# Changelog

All notable changes to AgentSDR are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Each release lists the database migrations it needs; see
[docs/maintainers/releasing.md](docs/maintainers/releasing.md).

## [Unreleased]

### Added

- **LinkedIn sequence timing and a fourth follow-up, 2026-11-20.** A LinkedIn
  campaign can now set how long each step waits: **Send after [n] days** for
  the acceptance message (0 to 30 days after the connection is accepted) and
  for each follow-up (1 to 60 days after the step before it), on the Sequence
  tab and through the campaign API. There is a **Follow-up 4** (sent from
  follow-up 3, after which the sequence completes). Every setting defaults to
  the old behaviour (acceptance message at once; follow-ups after 24, 48 and
  72 hours, and 4 days for the new one), so existing campaigns change
  nothing. A lead that accepts during an acceptance delay shows as
  **Connected** and the message goes out when it is due. See
  `docs/linkedin/campaigns.mdx`.
- **LinkedIn campaigns can withdraw an unaccepted invitation, 2026-11-20.**
  A campaign setting, **Withdraw an unaccepted invite after [n] working
  days** (1 to 60; empty = never, which is today's behaviour), on the Sequence
  tab and in the campaign API (`withdrawAfterWorkingDays`). Working days are
  counted in the sending account's time zone and work days; the send day is
  day 0. Each outreach run withdraws up to the new Sending rule
  **Invitation withdrawals per run** (default 2 to 4), spaced by the delay
  between invitations. A withdrawn lead shows as **Invite withdrawn**, is
  never re-invited by that account, and a message from it counts as a reply.
  The account's pending sent invitations are read once per run; an invite no
  longer on the list gets one profile check (accepted with no recorded accept
  creates the connection for the normal accept flow; not connected is marked
  withdrawn without a cancel call). If the invitation was accepted just as it
  was withdrawn, the lead continues as an accept within 2 days of the
  withdrawal; later accepts are left for a person. Temporary errors stop the
  run without using a retry. See `docs/linkedin/campaigns.mdx`.
- **LinkedIn leads can be handed to an email campaign, 2026-11-20.** A
  LinkedIn campaign can name two email campaigns on the Sequence tab and in
  the API: one for people whose invitation was withdrawn
  (`emailCampaignIfNotAcceptedId`, added an hour after the withdrawal so a
  racing accept wins) and one for people who finished the sequence with no
  reply (`emailCampaignAfterSequenceId`, added `emailAfterSequenceDelayDays`
  days after the last message, default 3). Both default to none. A person who
  replied on any channel, is Do Not Contact, has no email, is suppressed or is
  active in another email campaign is never added; the outcome shows on the
  lead panel. Each lead is decided once, once per outreach run for up to 50
  leads. If an invitation is accepted after the person was already added to
  email, the email enrollment is stopped and the decision is released (so the
  after-sequence email campaign can still follow). Any inbound reply,
  including an out-of-office, blocks the hand-off; Personal campaigns are
  excluded. Leads completed before the migration are never handed off. See `docs/linkedin/campaigns.mdx`.

### Fixed

- **A LinkedIn reply from any outreach contact stops their sequences,
  2026-12-09.** Only a lead of the account written to used to reach the CRM.
  A reply from a lead on another sender account or campaign, or from a Person
  with that LinkedIn URL in an email, WhatsApp or calling campaign, was stored
  but never forwarded, so their email kept going; it now goes to the CRM for
  that Person, which stops their email, LinkedIn, WhatsApp and calling. A
  sender who matches two different people, or whose profile URL matches a
  person known under another LinkedIn member id, is not guessed: the reply
  waits in the CRM identity review, and resolving it replays the reply. A
  message from a lead of that account in `PENDING`, `FAILED` or `CANCELLED`
  was neither saved nor forwarded; every lead status now has a decided
  outcome (`src/lib/linkedin/replyStatus.ts`): `PENDING` becomes Replied,
  `FAILED` and `CANCELLED` keep their status, and all three reach the CRM.
  Our own invitation note arriving as a message is an echo, not a reply: on a
  `PENDING`, `FAILED` or `CANCELLED` lead too, and from a contact without a
  lead when the note is one we stored (a lead deleted while its invitation was
  pending). A LinkedIn reply with no text (an attachment or voice note) used to
  fail the CRM step and retry until it gave up; it now reaches the CRM with a
  marker text, as WhatsApp replies do, so it stops the sequences too.
  Plan and results: `docs/plans/2026-12-09-linkedin-contact-reply-stops-sequences.md`.
- **LinkedIn keeps only outreach conversations, 2026-12-08.** Unipile sends
  every chat of a connected account, and AgentSDR stored and listed the
  owner's personal conversations too ("Needs reply", "Connections only",
  Connections, thread by id). Now a message or an accepted invitation from
  someone who is not an outreach contact (no lead with that provider id, and
  no Person with that LinkedIn URL in any LinkedIn, email, WhatsApp or calling
  campaign) writes no Connection or Message row, makes no Unipile chat lookup,
  and its webhook ledger row keeps only the delivery's own fields. Every
  Messages tab, the thread and send routes and the Connections page apply the
  same rule (`src/lib/linkedin/outreachContact.ts`), so chats stored before it
  are hidden; `scripts/delete-non-outreach-linkedin-chats.ts` deletes them
  (dry run first). The "Connections only" tab is gone. A lead's reply takes
  the same path as before, so it still stops every sequence for the person.
  See `docs/linkedin/messages.mdx`.
- **A reply from a lead who finished the sequence now marks the LinkedIn lead
  Replied.** CRM reply ingest left `COMPLETED` leads out of the statuses it
  moves to `REPLIED`.
- **A reply from a lead in Connected status is no longer dropped.** The
  LinkedIn `message-received` webhook ignored messages from leads in
  `CONNECTED`, so such a reply neither reached the CRM nor stopped the
  sequence. The statuses that count as a reply are now one tested helper
  (`src/lib/linkedin/replyStatus.ts`).
- **The LinkedIn profile lookup no longer renames a lead's company or changes
  their title, 2026-12-08.** It replaced both with the first current job on
  the LinkedIn profile, which is often a side role (a personal business, a
  board seat), and renamed the shared company record, so `{{companyName}}`
  and `{{title}}` changed in approved copy. Now a company name or title that
  is already set (typed, or kept from the import) is never replaced, and an
  empty one is filled only from the current job at the lead's own company,
  matched by the company's name or domain
  (`src/lib/linkedin/profileEmployment.ts`). The LinkedIn headline is no
  longer used as a job title.
- **A LinkedIn lead whose handle changed after the import no longer fails the
  profile lookup, 2026-12-08.** LinkedIn redirects an old handle, so the
  lookup got the member's new handle back and refused it as "a different
  LinkedIn profile" for the Person still holding the old one; the lead was
  marked Failed after three tries. A Person whose stored handle is exactly
  the one the lookup searched with now takes the new handle; any other
  mismatch still fails (`identityBeforeLookup` in `src/lib/leads/records.ts`).

- **AI assistants (MCP), 2026-11-13.** AgentSDR is an MCP server at
  `/api/mcp`. Connect Claude (web and desktop), Claude Code, Cursor or any
  MCP client and work **CRM, Action required** from a chat: read the queue and
  records, review, edit and send drafts, correct classifications, move
  stages, snooze, close and set Do Not Contact. Each connection carries its
  own permissions (`crm:read`, `crm:write`, `crm:send`), actions are recorded
  as "name via AI assistant", and **Settings, AI assistants** shows the server
  URL, setup steps and each person's connections with Disconnect. API keys now
  have permissions too (`campaigns:read`, `campaigns:write`, and the CRM
  ones); keys created earlier keep full access. See `docs/mcp.mdx`.
- **AI assistants find any lead and write like the team, 2026-11-14.**
  `crm_list_action_required` is now `crm_list_records`: the queue by default,
  or every open lead (waiting, follow-ups exhausted) or closed ones, by stage,
  sub-stage, channel and search. New read-only `crm_get_writing_guide` (the
  drafter's reply rules, the team's draft instructions, the lead's sender,
  local time, sequence step and matching Knowledge) and `crm_get_knowledge`.
  The rules are the Langfuse prompt `mcp/writing-rules`; saving the Langfuse
  integration or `scripts/seed-langfuse-prompts.ts` creates it. ChatGPT apps
  created earlier need a refresh to see the new tools.
- **Public API with API keys.** Owners and admins create keys in Settings,
  API keys; another application uses one to list email campaigns
  (`GET /api/v1/campaigns`), add leads to a campaign
  (`POST /api/v1/campaigns/:id/leads`, the same duplicate and suppression
  rules as a sheet import) and stop a lead's sequence without suppressing
  them (`POST /api/v1/campaigns/:id/leads/stop`). See `docs/api.mdx`.

### Migrations

- `bun run scripts/create-api-keys.ts` creates the `api_keys` table.
- `bun run scripts/create-oauth-provider-tables.ts` creates `jwks` and the
  `oauth_*` tables for AI assistants (MCP).
- `bun run scripts/add-api-key-scopes.ts` adds `api_keys.scopes`.
- `bun run scripts/add-linkedin-sequence-timing.ts` adds `FOLLOW_UP_4` to
  `MessageType`, the campaign delay columns (with a CHECK), follow-up 4
  columns and `Lead.acceptedAt`, and rebuilds `Message_automated_lead_type_uq` to cover
  `FOLLOW_UP_4`. Run it before deploying the code. It is idempotent and ends
  with a self-check that fails if the index is incomplete.
- `bun run scripts/add-linkedin-invite-withdrawal.ts` adds `WITHDRAWN` to
  `LeadStatus`, `Campaign.withdrawAfterWorkingDays` (with a CHECK),
  `Lead.inviteWithdrawnAt` and `Lead.withdrawRetryCount`. Run it before
  deploying the code. It is idempotent and ends with a self-check.
- `bun run scripts/add-linkedin-email-handoff.ts` adds `Lead.completedAt`,
  `emailHandoffAt`, `emailHandoffCampaignId`, `emailHandoffResult` and
  `Campaign.emailCampaignIfNotAcceptedId`, `emailCampaignAfterSequenceId`
  (foreign keys to `outreach_campaigns`, ON DELETE SET NULL) and
  `emailAfterSequenceDelayDays` (default 3, CHECK 0 to 60). Run it before
  deploying the code. It is idempotent and ends with a self-check.

## [0.3.1] - 2026-10-08

### Fixed

- **`docker-compose.yml` names its release's image** (`0.3.1`) instead of
  `latest`. A server that had pulled an earlier `latest` kept running it with
  the new file: 0.2.0's image does not create the schema, so every query
  failed with `relation … does not exist`. Upgrade by downloading the new
  file; `AGENTSDR_VERSION` still overrides the tag.
- **First-run setup no longer loops.** On a fresh install the page bounced
  between `/sign-in` and `/setup` forever: the signed-in frame wrapped
  `/setup` and sent the session-less visitor to sign-in, which sent them back.
- **A rejected database password is explained at startup**: the bundled
  database keeps the password its volume was first created with, and the log
  now says so, with the two ways out.

## [0.3.0] - 2026-10-08

### Changed

- **Scheduled jobs run inside the app.** There is no cron container any more:
  Docker Compose is two containers, `db` and `app`. The jobs run in
  production only (never in `DEMO_MODE`); `INTERNAL_SCHEDULER=false` turns
  them off for an external cron, which calls the endpoints as before.
- **Database schema is created when the app starts.** The image creates it in
  an empty database before the server starts (there is no setup container). An
  existing database is only read, never changed. If this step fails the app
  does not start; `AGENTSDR_SKIP_DB_SETUP=true` skips it.
- **The daily rollover is per organization.** Each organization's email send
  queues, Gmail push watch renewal and LinkedIn daily-limit reset run at the
  start of its own day, set in Settings, Organization, Defaults (**Time zone**,
  default `UTC`, and **New day starts at**, default `00:00`). The first-run
  setup page stores the browser's time zone for the first organization.
- LinkedIn outreach now runs every 30 minutes, and the LinkedIn webhook replay
  every 10. The LinkedIn search queue is no longer scheduled: it runs when
  someone clicks Run.
- `CRON_SECRET` and `OUTREACH_TICK_SECRET` are optional: they are only needed
  to call the job endpoints from outside, and are no longer in
  `docker-compose.yml`. Unset, the endpoints refuse every secret call.
- The job endpoints skip work the in-app scheduler already did (organizations
  whose rollover ran today; a slot that already ran). `?force=1` skips that
  check.

### Fixed

- LinkedIn job logs: concurrent jobs no longer leave the console patched, so
  later lines landed in an old run's log. Log capture is now per run
  (`AsyncLocalStorage`).

### Migrations

- `bun scripts/create-scheduled-job-runs.ts` creates `scheduled_job_runs`,
  where each scheduled run is claimed. With Docker Compose:
  `docker compose exec app agentsdr-entrypoint bun scripts/create-scheduled-job-runs.ts`.
  A fresh install gets the table automatically. **Until the migration runs, no
  scheduled jobs run in-process** (the app logs a
  `[scheduler] Table scheduled_job_runs is missing` warning); the endpoints
  keep working.

**Upgrading a Docker Compose install from 0.2.0:**

1. Replace `docker-compose.yml` with the new one.
2. `docker compose up -d --remove-orphans` (removes the old `setup` and `cron`
   containers).
3. Run the migration above.

On Dokploy, nothing needs creating or scheduling any more; existing Schedule
Jobs are harmless and can be deleted. Keep `CRON_SECRET` and
`OUTREACH_TICK_SECRET` only if you keep calling the endpoints.

## [0.2.0] - 2026-10-08

**Upgrading a Docker Compose install from 0.1.0** (breaking): the new
`docker-compose.yml` no longer loads your whole `.env` into the containers;
it passes only the settings it lists by name. Before `docker compose up -d`:

1. Add `APP_URL=<your public address>` to `.env`. It replaces
   `BETTER_AUTH_URL` / `NEXT_PUBLIC_APP_URL`, which the new file does not
   read. Without it the app assumes `http://localhost:3000`.
2. Keep `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`,
   `INTEGRATION_CREDENTIALS_KEY`, `UNSUBSCRIBE_SECRET`, `CRON_SECRET` and
   `OUTREACH_TICK_SECRET` in `.env` exactly as they are.
3. Any other variable you relied on (a `PAUSE_*` switch, worker tuning,
   Apollo) must be added to the `environment` block of `docker-compose.yml`.

### Added

- **First-run setup page.** On a fresh install every visitor is sent to
  `/setup`: one form (name, organization, email, password) creates the first
  admin, already verified, and their organization, then signs them in. No
  email service is needed to get started. The page closes for good once an
  account exists.
- **Copy-and-run Docker Compose.** `docker-compose.yml` runs the published
  image (`ghcr.io/kandid-ai/agentsdr`), with no repository checkout and no
  files to mount. Every setting is listed by name in the file; the ones to
  replace are marked `# CHANGEME` and can be edited in place or set in a
  `.env`. It starts as-is on `localhost`; on any other `APP_URL` it refuses
  to start while a secret still has its placeholder. The scheduler runs from
  the same image. `docker-compose.build.yml` builds from source instead.
  The Docker guide is rewritten as numbered steps.
- **Public demo.** `DEMO_MODE=true` turns a separate deployment into a
  read-only AgentSDR anyone can open without signing in, and
  `bun run db:seed:demo` now fills it with Northwind, a fictional company's
  three months of email, LinkedIn and WhatsApp outbound, calls with
  transcripts, a full CRM pipeline with AI drafts awaiting review, Tables and
  Analytics. See docs/self-hosting/demo.mdx.

### Changed

- **License: MIT** (was AGPL-3.0-only). Anyone may use, modify, self-host,
  distribute and sell AgentSDR, including in closed-source products and
  hosted services, as long as the copyright and license notice is kept.
- **Email recipients**: inbound Gmail keeps every To and Cc, replies can go
  to all, and a colleague's reply joins the lead's thread.
  `scripts/backfill-email-recipients.ts` (optional, dry run by default)
  restores recipients on messages stored before.
- **Tables**: about 70 fixes across columns, AI and enrichment runs and the
  grid.
- **The app is only the app.** The marketing website, blog theme and launch
  film moved to their own repository (agentsdr.ai). `/` now opens the
  workspace (sign-in first), and the app asks search engines not to index it.
- **Call recorder 0.15.0**: the built-in hosted address is now
  `https://app.agentsdr.ai`. Self-hosted addresses are still added on the
  extension's Options page.

## [0.1.0] - 2026-10-06

The first public release.

### Added

- **Accounts, organizations and teams** with Better Auth: email and
  password sign-up with verification, Google sign-in, password reset,
  invitations, owner / admin / member roles, an organization switcher.
  Sign-up is invite-only by default (`AUTH_SIGNUP=open` opens it); the first
  account on a fresh install can always be created.
- **Multi-tenancy**: every record belongs to an organization; an isolation
  test suite (`scripts/e2e/tenancy-isolation.ts`) proves one organization
  cannot see, change or count another's data.
- **Per-organization integrations** configured in Settings — Unipile
  (LinkedIn and WhatsApp), Google Workspace (Gmail), Cloudflare R2,
  OpenRouter — with credentials encrypted at rest.
- Lead database with custom fields, email outreach with sequences and
  mailbox rotation, LinkedIn campaigns and search, WhatsApp messaging and
  recorded calls, an AI-assisted CRM inbox with reply classification and
  drafted responses, Tables with enrichment providers.
- **Fresh installs**: `bun run db:setup` creates the schema in an empty
  database from `db/schema.sql`; `bun run db:seed:demo` adds a demo
  organization with fictional data.
- **Unipile webhooks register themselves**: saving the Unipile integration
  registers the LinkedIn and WhatsApp webhooks in your Unipile workspace,
  each carrying your organization and a generated secret.
- **Settings by channel**: Email, LinkedIn and WhatsApp each have their
  accounts, their Connection (the integration they run on) and their
  **Sending rules** — the limits that used to be hardcoded (emails a day and
  the gap between them, sending hours, LinkedIn invitations a day and per run,
  delays, search leads a day, WhatsApp warm-up, new chats a day, seconds
  between sends) — with today's values as defaults, hard ceilings and a
  warning past the safe edge. A LinkedIn account or WhatsApp number can set
  its own daily limit; the default phone country is per organization.
  `/settings/integrations` redirects to the new pages.
- **Call recorder Options page**: add your own AgentSDR address in the
  extension; a self-hosted deployment no longer needs its own build.
- Docker Compose self-hosting, CI, and the project's community documents,
  including [responsible use](docs/responsible-use.md).
- **Public website** at [agentsdr.ai](https://agentsdr.ai): product pages for
  each channel, the AI CRM and the data tools, solutions for founders,
  agencies and sales teams, comparisons, guides and this changelog, with a
  sitemap and structured data for search.

### Migrations

- Existing single-workspace installations: follow
  [docs/multi-tenancy/cutover.md](docs/multi-tenancy/cutover.md)
  (`scripts/create-auth-tables.ts`, `scripts/add-organization-scope.ts`,
  then `scripts/finalize-organization-scope.ts` after deploying).
- Sending rules: `bun run scripts/add-channel-settings.ts` (additive; run it
  before deploying). The `WHATSAPP_*` sending variables are no longer read —
  set those limits in Settings → WhatsApp → Sending rules.

[Unreleased]: https://github.com/Kandid-ai/AgentSDR/compare/v0.3.1...HEAD
[0.3.1]: https://github.com/Kandid-ai/AgentSDR/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/Kandid-ai/AgentSDR/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/Kandid-ai/AgentSDR/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Kandid-ai/AgentSDR/releases/tag/v0.1.0
