# Plan: a LinkedIn reply from any outreach contact stops their sequences

- Track: Sales Automation, lender outbound (vault `Sales-Automation`)
- Status: approved, built, verified on a copy of the branch, and committed on the branch (VJ, 9 Dec: "do it"); not merged, pushed or deployed.
- Approved by VJ: 2026-12-09 ("Yes, build it").
- Branch: `fix/linkedin-contact-reply-stops-sequences` (worktree `../agentsdr-wt/fix-linkedin-contact-reply-stops-sequences`), cut from `feat/lender-flow` at 438ac00, live on the VPS since 8 Dec 23:31 IST. PR: -
- Follows: the follow-ups listed in `2026-12-08-linkedin-campaign-only-chats.md`.

## Problem
Only one kind of LinkedIn message stops a person's sequences: a reply from a lead on the account they wrote to, in a status the webhook knows. That path is `saveInboundMessage` with `forward` → `forwardReplyToAgentSdr` → `processLinkedinInboundEvent` → `ingestInboundReply` → `ingestInboundReplyInTransaction`, which stops the person's email, LinkedIn (every lead, any account), WhatsApp and calling. Two gaps in `src/app/api/webhooks/message-received/route.ts`:

1. **Outreach contacts without a lead on that account are stored but never forwarded.** Since 438ac00 the webhook keeps their chat (rule (b): a lead with that LinkedIn member id elsewhere in the organization; rule (c): a Person with that LinkedIn URL in a LinkedIn, email, WhatsApp or calling campaign), but nothing reaches the CRM. Example: a lender in the email campaign who was invited from the second sender, or not invited yet, writes to Arjun. Their emails keep going.
2. **A lead on that account in PENDING, FAILED or CANCELLED is dropped.** The route handles REQUEST_SENT and the statuses in `src/lib/linkedin/replyStatus.ts`; anything else falls through, so the message is neither saved nor forwarded. FAILED is not only "never invited" (lookup or invite failed): a lead that already connected also ends FAILED when our follow-up keeps failing (`recordFollowUpSendFailure`, `inviteRetry.server.ts`) or the person is on the do-not-contact list (`sendFollowUps.ts`, `acceptanceMessage.ts`), so a reply there is likely. On 8 Dec AR Capital and FundThrough were FAILED and batch 3's 8 leads were PENDING until their invites went out (counts from the 8 Dec session, re-counted in the live check below).

## Fix
1. **(b) and (c) replies are forwarded like a lead's.** Look up the Person behind the sender with the same SQL that decides the chat is kept: rules (b) and (c) become two SQL pieces in `outreachContact.server.ts`, the keep rule is EXISTS over them (the SQL it runs today), and a new lookup returns the Person ids from the same pieces, so the two cannot drift.
   - One Person: save the message (no lead on it, as today) and forward it with that Person's id. The CRM step stops all their sequences, as for a lead.
   - More than one Person (two leads with the same member id belong to different people; a LinkedIn URL can belong to only one Person): save the message, do not forward, and put it in the CRM's identity review (`quarantineCrmIdentity`, the queue Gmail and WhatsApp replies already use). Picking the person there replays the reply into the CRM and stops their sequences.
2. **Every lead status has a decided outcome.** Replace the partial list with a mapping over every status; TypeScript then refuses a new status until it is decided.
   - PENDING: a reply. Saved, forwarded, lead set REPLIED, so no invite goes out after they wrote.
   - FAILED, CANCELLED: saved on the lead and forwarded; the lead keeps its status (the CRM step leaves these two alone as well).
   - REQUEST_SENT and the other statuses: unchanged.
   - The invitation-echo guard (our own note arriving after an accept is not a reply) also covers FAILED and CANCELLED, since a lead can fail after the accept.
3. Unchanged: PERSONAL campaigns are never forwarded; an accept still stops nothing (VJ, 2 Dec: only a reply stops); a personal chat stores nothing; no schema change, no migration.
4. Added after the independent code review (9 Dec), for three cases the first round opened up:
   - **Our own note coming back.** Deleting a lead or campaign does not withdraw a pending invitation, and the note stays stored (`"Message"."leadId"` is ON DELETE SET NULL). If that person is in another campaign and accepts, the note can arrive as an inbound message. A text equal to an invitation note we stored is now an echo for a contact without a lead (`isStoredInvitationNote`), and PENDING joins the lead echo statuses (a lead added again).
   - **A reply with no text** (an attachment or voice note). The CRM refuses an empty body, so such a reply returned an error and was retried until it gave up, on every path, the lead's own included. It now reaches the CRM with a marker text (`crmReplyText.ts`), as WhatsApp replies already do, so it stops the sequences.
   - **A profile URL that may belong to someone else now.** A match by URL alone, when the Person's leads carry a different LinkedIn member id, goes to identity review instead of being forwarded.
   - The retry test now also replays the delivery the way the replay job does, so it reaches the CRM step.

## Files
- `src/lib/linkedin/outreachContact.server.ts`: rule (b) and (c) pieces, `outreachIdentitySql` built from them, new Person lookup.
- `src/lib/linkedin/replyStatus.ts` (+ test): outcome per status, echo statuses.
- `src/app/api/webhooks/message-received/route.ts`: forward (b)/(c), identity review when ambiguous, all statuses handled.
- `src/lib/linkedin/messages/forwardToAgentSdr.ts` (identity-review step, no-text marker), `inboundMessage.ts` (`isStoredInvitationNote`), `crmReplyText.ts` (new, + test).
- `scripts/e2e/linkedin-contact-reply-stops-sequences.ts` (new); `scripts/e2e/linkedin-outreach-only-chats.ts`: its two checks that assert the old gap ("no CRM forward", "email not stopped") flip.
- `docs/linkedin/messages.mdx` (line 15 says other-campaign contacts create no CRM work), `CHANGELOG.md`.

## Tests (written first, failing on today's code)
- Unit: the outcome for every status; the echo guard for FAILED and CANCELLED; the Person lookup and the keep rule render the same (b) and (c) conditions.
- End to end on a throwaway Postgres on the VPS (refuses a non-local database), real `message_received` bodies through the route:
  - (b) a lead on the second sender writes to Arjun: email stopped, their lead on the other account REPLIED, one CRM conversation;
  - (c) a person only in the email campaign writes: email stopped;
  - a FAILED lead writes: message on the lead, email stopped, lead stays FAILED; PENDING: REPLIED and email stopped; CANCELLED: email stopped, stays CANCELLED;
  - a FAILED lead's invitation echo is ignored; a retried (b) delivery gives one CRM message; our own message in a (b) chat forwards nothing;
  - ambiguous sender: nothing forwarded, one identity-review item, and resolving it stops that person's email;
  - a lead's reply on its own account works as before; a personal chat stores nothing.
- Run on today's code first (new checks fail), then on the fix, plus one mutation run (guard removed, a check must fail).
- Repo verify: `bun test` (pass and fail counts against the unchanged branch), tsc (node:22-alpine, 4.5 GB), eslint, `bun run db:check`.

## Live check (read-only, counts only, after the build)
- People whose LinkedIn reply would now stop their sequences: (b)/(c) contacts, and leads on Arjun's account in PENDING, FAILED or CANCELLED.
- Ambiguous member ids (expected 0).
- (b)/(c) replies stored since the 8 Dec deploy and never sent to the CRM: their sequences may still be running. If any exist, forwarding them is a separate data change for VJ's OK.

## Risks
- More CRM work: each (b)/(c) reply opens a CRM record and lands in Action required, like a lead's reply. With no AI classifier connected, an out-of-office from them now stops their email too (as it already does for leads).
- A FAILED or CANCELLED lead who replies keeps that status, so LinkedIn campaign stats count them there, not under Replied.
- A changed LinkedIn handle (AR Capital): if the Person holds the old handle and the lead has no member id, the sender matches neither rule and is still treated as personal. The sibling fix 237d363 plus a requeue covers that lead.
- Rollback: revert the commit and redeploy. No migration.

## Deploy (each step on VJ's word)
Merge with `fix/linkedin-lookup-keeps-company` into `feat/lender-flow` first (CHANGELOG.md will conflict), build the image on the PC, load it on the VPS, restart after 18:00 UTC (23:30 IST) or before 13:00 UTC.

## Results (9 Dec 2026, on a copy of the branch on the VPS, never the live app)
Final code (first round plus the review round):
- `bun test`: 1,405 pass, 0 fail. Unchanged code: 1,397 pass, 0 fail. Both end with the same Better Auth "Invalid URL" error, so both exit 1. Tests first, both rounds: the first round's new unit tests failed to load on unchanged code; the review round's 2 new ones failed on the first-round fix.
- `tsc --noEmit`: 0 errors. ESLint: 0 errors; the same 10 warnings as unchanged code, none in a file this fix touches. `db:check` needs a database, so it ran against the throwaway e2e database: all checks pass, as on unchanged code.
- New e2e (`scripts/e2e/linkedin-contact-reply-stops-sequences.ts`): 16 of 16 pass. Unchanged code (first-round checks): 5 of 13. First-round fix with the review round's checks: 12 of 16 (the attachment-only reply, which also answered with an error, the deleted lead's note and the stranger fail).
- Old e2e (`scripts/e2e/linkedin-outreach-only-chats.ts`): 15 of 15. Unchanged code: 13 of 15 (the two flipped checks).
- Mutation run: with four guards removed (identity review, FAILED/CANCELLED echo, stored-note echo, no-text marker), exactly the 7 checks covering them fail and the old e2e still passes 15 of 15; the files were put back (md5 checked).
- Independent code review (9 Dec): nothing blocking; the keep rule SQL means exactly what it did at 438ac00. Its three smaller findings are point 4 of the Fix.
- Live data, read-only (one connection set READ ONLY for the session), counts only; run after each round, same result:

| A LinkedIn message to Arjun's account from | People | Before | After |
|---|---|---|---|
| a lead on his account (19 invited, 2 accepted, 1 replied; all in the email campaign) | 22 | stops every sequence | same |
| someone in the email campaign with no lead on his account | 2 | kept, emails keep going | stops every sequence |
| someone with no LinkedIn URL or member id | 5 (4 in the email campaign) | cannot be matched | cannot be matched |

  Also 0 member ids shared by two people (no identity-review case today), 0 stored replies that missed the CRM (nothing to replay), no leads on his account in PENDING, FAILED or CANCELLED today, and 0 such messages in the webhook ledger.

## Deviations
- Point 4 above came from the code review, after VJ's OK on the plan. The no-text marker also changes a lead's own reply on its account (the plan said that path stays as it is): before, such a reply failed the CRM step and was retried until it gave up; now it stops the sequences like any reply.
- The identity-review step lives in `forwardToAgentSdr.ts` (`quarantineAmbiguousLinkedinReply`), next to the forward it stands in for. Its payload is the forward's own stored body, so the existing replay reads it unchanged.
- `docs/linkedin/messages.mdx` also changed at line 14 (a reply counts in any lead status) and in the CRM section (line 51).
- The old e2e keeps its check names for (c); only the assertions that encoded the gap flipped.
