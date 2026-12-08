# Plan: keep only outreach conversations from LinkedIn

- Track: Sales Automation, lender outbound (vault `Sales-Automation`)
- Status: approved, built on the branch, not committed or deployed
- Approved by VJ: 2026-12-08 ("Yes, build it": filter at storage and at display)
- Branch: `fix/linkedin-campaign-only-chats` (worktree `../agentsdr-wt/fix-linkedin-campaign-only-chats`), cut from `feat/lender-flow` at dad3892, the commit live on the VPS. PR: -

## Problem
Unipile sends every message on a connected LinkedIn account to our webhook. When the other person is not a campaign lead, the app still keeps the chat:
1. `src/app/api/webhooks/message-received/route.ts` logs the raw delivery in "WebhookEvent" (message text, names, attendees; its processing log also keeps the sender's name and the first 60 characters of the text), upserts a "Connection" row (name, headline, chat id) even for Arjun's own outgoing messages, and saves the inbound text in "Message".
2. `src/app/api/webhooks/connection-accepted/route.ts` records a "Connection" row (name, picture, profile URL) for anyone who accepts an invite, and looks up their chat in Unipile.
3. These rows show in /linkedin/messages ("Needs reply" and "Connections only"), on /linkedin/connections, through /api/linkedin/messages/thread by id, and on /linkedin/webhooks (raw bodies).
They never reach the CRM, so they never stop anything. There is no bulk chat sync: only what arrives by webhook is kept (`getAllRelations` and `getAllMessages` in `unipile.service.ts` have no callers). The replay job (`src/jobs/replayLinkedinWebhooks.ts`) re-runs the same two handlers, so it follows whatever rule they apply.

## What is stored now (live, read-only, 8 Dec 2026 IST)
| Arjun's account | Campaign leads | Everyone else |
|---|---|---|
| "Connection" rows | 2 (US lenders) | 11: 6 chats, 5 accepted-invite rows with only a name |
| "Message" rows | 4 (2 invitations, 2 acceptance messages), plus 16 invitations not yet in a chat | 11 received messages in 6 chats, all unread (4 to 8 Dec) |
| "WebhookEvent" raw bodies | 2 | 5 (7 to 8 Dec; the job deletes ok and skipped events after 1 day) |
| CRM LinkedIn conversations and messages | 0 | 0 |

None of the 11 matches a lead on any account. All 18 leads on Arjun's account are resolved. Email campaign c773d846 has 28 people: 24 are also LinkedIn leads, 4 have no LinkedIn URL.

## The rule
A LinkedIn conversation belongs in the app only when the other person is an outreach contact of the organization:
- (a) a lead on this LinkedIn account with that provider id (today's match, unchanged), or
- (b) a lead with that provider id in another LinkedIn campaign or on another sender account, or
- (c) a Person whose LinkedIn URL matches the sender's public identifier (Unipile sends `attendee_public_identifier`) and who is in any LinkedIn, email or WhatsApp campaign.
Anyone else is personal. Personal campaigns (type PERSONAL) keep today's handling: stored for their lead, never shown in Messages, never sent to the CRM.

## Recommendation: filter at storage and at display
Storage, so no new personal chat is kept:
- message-received: (a) unchanged: store, forward to the CRM, stop every sequence. (b) and (c): stored as today (connection without a lead, message, no CRM forward), and the public identifier is kept on the connection so the display can match it. Personal: no "Connection" row, no "Message" row, nothing about the person in the processing log; the ledger row keeps its dedupe key but its body is cut down to event, account and message id, and it is finished as skipped.
- connection-accepted: the same rule. A personal accept writes nothing and skips the Unipile chat lookup.
Display, so what is already stored is hidden at once and a future write path cannot leak:
- One SQL predicate (outreach conversation) used by every Messages tab, the thread and send routes (404 otherwise) and the Connections page. The Webhooks page relies on the ledger being cut down (see Deviations). The "Connections only" tab goes; an old link with that filter shows outreach conversations only.

Why not display only: personal messages would keep arriving and sit in the database and the ledger. Why not storage only: the 11 existing personal chats would stay visible until deleted.

## Reply detection
Path (a) does not change: `saveInboundMessage` with `forward` → `forwardReplyToAgentSdr` → CRM ingest → `ingestInboundReplyInTransaction`, which stops email, LinkedIn and WhatsApp for the Person. The classification runs only after today's lead lookup, so a lead's reply takes exactly the code path it takes now. A test proves a lead's reply still stops both the LinkedIn lead and the email enrollment, and that a personal message stores nothing and never calls the CRM.

## Personal data already stored
- Hidden as soon as the fix is deployed (display predicate); no data change needed for that.
- Recommended: delete it. One-off script `scripts/delete-non-outreach-linkedin-chats.ts`, dry run by default (prints counts only); `--apply` deletes non-outreach "Connection" rows and their "Message" rows, and finishes the ledger rows pointing at them with a cut-down body (status skipped, so a replay never runs them). Deleting is final, so it holds back, and counts as "held", any hidden row whose person is a lead on that account by provider id (a PERSONAL-campaign lead whose chat was stored before it was linked) or whose name is the name of someone in a campaign (old message rows kept no public identifier, so the identity rule cannot see them). On 8 Dec no hidden row matched any of the 29 people in campaigns by provider id, profile or name. Dry run on 8 Dec: 11 connections, 11 messages and 5 webhook rows (the daily job deletes those rows after a day, and new personal ones keep arriving until the deploy). Runs only with VJ's explicit OK, after the deploy.

## Files that change
- `src/lib/linkedin/outreachContact.ts` (new, pure): the (a)/(b)/(c)/personal decision and the ledger body cut-down; `outreachContact.server.ts` (new): the lookups and the shared SQL predicate.
- `src/app/api/webhooks/message-received/route.ts`, `src/app/api/webhooks/connection-accepted/route.ts`
- `src/lib/linkedin/webhooks/inbox.ts` (finish a delivery with a cut-down body)
- `src/lib/linkedin/messages/connectionList.server.ts`, `connectionList.ts`, `src/components/linkedin/MessagesLayout.tsx` (drop "Connections only")
- `src/app/api/linkedin/messages/thread/route.ts`, `src/app/api/linkedin/messages/send/route.ts` (through `findConnection`); `/api/linkedin/messages/connections` gets the rule through `buildConnectionListWhere`
- `src/app/linkedin/connections/page.tsx`
- `scripts/delete-non-outreach-linkedin-chats.ts` (new), `docs/linkedin/messages.mdx` (lines 15, 26 and 55 describe today's behaviour) and `CHANGELOG.md`
- Not touched: CRM, Master Inbox, MCP tools and `/api/v1` read no LinkedIn chats; analytics already ignore received messages without a lead.
- No schema change and no migration.

## Tests that prove it (written first, failing before the fix)
- Unit: the decision table ((a), (b), (c), personal, own echo, PERSONAL campaign); the ledger body cut-down keeps the dedupe key fields and drops text, names and attendees; `buildConnectionListWhere` applies the outreach predicate on every tab and no branch selects connections without a lead on its own.
- End to end on a disposable database (`scripts/e2e/linkedin-outreach-only-chats.ts`, refuses a non-local DATABASE_URL): post real message_received and new_relation bodies through the route handlers. A lead's reply is stored, reaches the CRM, sets the lead to REPLIED and stops the email enrollment; a (b) and a (c) message are stored and listed; a personal message and a personal accept leave no Connection or Message row and a cut-down ledger body; the Messages list, thread and send routes never return a personal chat.
- Repo verify: `bun test` (pass and fail counts against the unchanged branch, since the suite always ends with the Better Auth "Invalid URL" error), `npx tsc --noEmit`, `bun run lint`, `bun run db:check`.
- Live proof, read-only: run the new predicate against production in a READ ONLY transaction and print counts: conversations the Messages list would show now versus after (expected: 2 campaign chats shown, 11 personal hidden), with no names or text.

## Risks
- A real reply from someone we cannot match (not a lead and no LinkedIn URL on their Person; 4 of 28 email-campaign people today) is now dropped instead of sitting in "Needs reply". It never stopped their emails before either.
- Replies under (b) and (c) still do not stop sequences, as today (see Follow-ups).
- Unipile retries a delivery up to 5 times: the ledger row and its dedupe key stay, so a retry is still recognised.
- An errored personal delivery keeps its full body until the replay job reprocesses it (then it is cut down). One that fails 8 times ends "dead" and keeps its body: the daily job prunes only ok and skipped rows, and the clean-up only reaches rows linked to a stored chat. None exist today (0 errored, dead or stuck LinkedIn rows on 8 Dec); see Follow-ups.
- Rows stored from messages before the fix have no public identifier, so a person who is only in an email, WhatsApp or calling campaign and wrote before the deploy is hidden like a personal contact (the clean-up holds such a row back when the name matches).

## Rollback
Revert the commit and redeploy. There is no migration. Deleted personal rows cannot be restored from our side (the messages are still in LinkedIn itself).

## Results (8 Dec 2026, on a copy of the branch on the VPS, never the live app)
- `bun test`: 1,397 pass, 0 fail (unchanged branch: 1,383 pass, 0 fail; both end with the same Better Auth "Invalid URL" error, so the exit code is 1 on both).
- `npx tsc --noEmit`: 0 errors. ESLint: 0 errors (10 warnings, all in files this fix does not touch).
- End to end on a throwaway Postgres (`scripts/e2e/linkedin-outreach-only-chats.ts`): 15 of 15 pass. On the unchanged code the first version of the script gave 4 pass, 9 fail: the lead's reply already stopped the email, and every personal-chat check failed.
- Live data, read-only (one connection set READ ONLY for the whole session), counts only:

| Messages tab, Arjun's account | Before (unchanged code) | After (this branch) |
|---|---|---|
| Replied | 0 | 0 |
| Needs reply | 6, all personal | 0 |
| All | 2 campaign leads | 2 campaign leads |
| Connections only | 11, all personal | tab removed; an old link shows the 2 campaign leads |

  Of the 13 stored conversations, the rule keeps the 2 with a lead and hides the 11 without one; none of the 11 people is an outreach contact; all 21 leads now on the account (3 more were invited this evening) still match the webhook's lead lookup. Clean-up dry run: 11 connections, 11 messages, 0 messages on a lead, 5 webhook rows to cut down, 0 held back.

## Deviations
- The Webhooks page needed no code change: new personal deliveries are cut down when they arrive, the daily job deletes ok and skipped rows after 1 day, and the clean-up script cuts down any older row that points at a personal chat. An errored or dead row with no connection can still hold a body (see Risks).
- Our own message in a chat whose other person Unipile does not name (an "unresolved echo") is skipped as before when the chat is a kept conversation of that account, and cut down otherwise: whose chat it is cannot be told.
- An independent review (8 Dec) found no blocking bug and confirmed the lead path is unchanged; its five edge notes led to the clean-up's hold-back rule, finishing cut-down ledger rows as skipped, the kept-chat check on unresolved echoes, a case-insensitive profile URL match, and the dead-row follow-up.
- The dedupe key of an accept delivery contains the person's LinkedIn member id (`linkedin:...:new_relation:v1:<account>:<member id>:<timestamp>`); it stays on the cut-down row until the 1-day clean-up, because a Unipile retry is matched on it.
- Connections page: a row without a lead now says "In another campaign", and its profile link works (new rows keep the public identifier, not a full URL).
- An unknown Messages status value (such as an old "Connections only" link) is no longer passed to the lead-status enum, which used to fail the query.

## Follow-ups (not in this fix)
- Forward (b) and (c) replies to the CRM so a LinkedIn reply from someone on another sender account, or not yet invited, also stops their email.
- Existing gap found on the way: a message from a lead in status PENDING, FAILED or CANCELLED on this account is neither saved nor forwarded (message-received falls through; `src/lib/linkedin/replyStatus.ts` lists only post-invite statuses). Batch 3's 8 leads are PENDING until their invites go out today, and AR Capital and FundThrough are FAILED, so a LinkedIn message from them would not stop their email.
- Check whether WhatsApp numbers linked through Unipile keep personal chats the same way (they have a chat backfill).
- Dead ledger rows keep their body forever: either prune "dead" LinkedIn rows after some days, or have the clean-up also cut down dead rows whose sender is not a lead or outreach contact.
