/**
 * End-to-end check that a LinkedIn reply from any outreach contact stops that person's
 * sequences, against a disposable database.
 *
 *   E2E_ALLOW=1 DATABASE_URL=postgres://postgres@127.0.0.1:55432/agentsdr_e2e DATABASE_SSL=disable \
 *     bun run --conditions=react-server scripts/e2e/linkedin-contact-reply-stops-sequences.ts
 *
 * Posts real Unipile message_received bodies through the webhook route handler, then checks
 * each person's email enrollment, their LinkedIn leads and the CRM. A reply from a lead on the
 * account (as before), from (b) a lead on another sender account, from (c) a person who is only
 * in an email campaign, and from a lead on the account in FAILED, PENDING or CANCELLED must
 * each stop that person's email. A sender who matches two people must wait in the CRM identity
 * review and, once a person is picked there, stop only that person's email; so must a stranger
 * whose LinkedIn URL matches a person known under another member id. A reply with only an
 * attachment must stop the email like any reply. Our own message, the invitation note echoed
 * back (also a deleted lead's note) and a personal chat must stop nothing, and a personal chat
 * must store nothing. No provider is called. Prints PASS or FAIL per check and exits non-zero
 * when any fails.
 *
 * It refuses to run unless E2E_ALLOW=1 is set AND DATABASE_URL points at localhost: it writes
 * fixture data and must never touch a production database.
 */
import assert from "node:assert/strict";
import { and, eq, inArray } from "drizzle-orm";

if (process.env.E2E_ALLOW !== "1") {
  console.error("Refusing to run: set E2E_ALLOW=1 to confirm DATABASE_URL is a disposable, non-production database.");
  process.exit(1);
}
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")) {
  console.error("Refusing to run: DATABASE_URL must point at a local, disposable database.");
  process.exit(1);
}

const { NextRequest } = await import("next/server");
const { db } = await import("@/lib/db");
const { organizations } = await import("@/lib/auth/schema");
const { people } = await import("@/lib/leads/schema");
const { outreachCampaigns, outreachLeads } = await import("@/lib/outreach/schema");
const { crmConversationMessages, crmConversations, crmIdentityExceptions } = await import("@/lib/crm/schema");
const { campaigns, connections, leads, linkedInAccounts, messages, webhookEvents } = await import("@/lib/linkedin/schema");
const { currentOrganizationId, runInOrganization } = await import("@/lib/tenancy/scope");
const { ensureCrmDefaults } = await import("@/lib/crm/defaults");
const { resolveCrmIdentityException } = await import("@/lib/crm/identity");
const { markInternalWebhookReplay } = await import("@/lib/linkedin/webhooks/inbox");
const { POST: messageReceived } = await import("@/app/api/webhooks/message-received/route");
// New in the fix; loaded softly so a run against older code still reports every other check.
const crmText = await import("@/lib/linkedin/messages/crmReplyText").catch(() => null);
const requireFix = <T,>(mod: T | null): T => {
  assert(mod, "the fix's crmReplyText module is missing");
  return mod;
};

const token = crypto.randomUUID().slice(0, 8);
let passed = 0;
let failed = 0;
async function check(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}`);
    console.log(`      ${error instanceof Error ? error.message : String(error)}`);
  }
}

// ── Unipile bodies ───────────────────────────────────────────────────────
type Who = { providerId: string; name: string; publicIdentifier: string | null };
const ACCOUNT_A = `acc-a-${token}`;
const ACCOUNT_B = `acc-b-${token}`;
const OWNER: Who = { providerId: `owner-${token}`, name: "Owner Fixture", publicIdentifier: `owner-${token}` };
const INVITATION = `Hi, I work with US lenders on growth ${token}. Open to connect?`;
let seq = 0;
const attendee = (who: Who) => ({
  attendee_name: who.name,
  attendee_provider_id: who.providerId,
  attendee_public_identifier: who.publicIdentifier,
  attendee_specifics: { occupation: `${who.name} occupation` },
});
const messageBody = (sender: Who, other: Who, text: string, isSender: boolean, messageId = `msg-${token}-${++seq}`) => ({
  account_id: ACCOUNT_A,
  account_type: "LINKEDIN",
  account_info: { type: "LINKEDIN", user_id: OWNER.providerId },
  event: "message_received",
  webhook_name: "e2e",
  timestamp: new Date().toISOString(),
  message_id: messageId,
  // One chat per person we talk to, whoever wrote the message.
  chat_id: `chat-${(sender.providerId === OWNER.providerId ? other : sender).providerId}`,
  message: text,
  is_sender: isSender,
  is_group: false,
  sender: attendee(sender),
  attendees: [attendee(sender), attendee(other)],
});
const inbound = (from: Who, text: string, messageId?: string) => messageBody(from, OWNER, text, false, messageId);
const ownMessage = (to: Who, text: string) => messageBody(OWNER, to, text, true);

const request = (body: unknown) => new NextRequest("http://localhost/api/webhooks/e2e", {
  method: "POST",
  body: JSON.stringify(body),
  headers: { "content-type": "application/json" },
});
async function post(body: unknown): Promise<number> {
  return (await messageReceived(request(body))).status;
}
/** The replay job's way in: runs the stored delivery again past the webhook log, so it reaches the forward. */
async function replay(body: unknown, messageId: string): Promise<number> {
  const rows = await db.select({ id: webhookEvents.id, key: webhookEvents.providerEventKey }).from(webhookEvents)
    .where(eq(webhookEvents.organizationId, currentOrganizationId()));
  const row = rows.find((r) => (r.key ?? "").includes(messageId));
  assert(row, "the delivery's webhook log row");
  const replayRequest = request(body);
  markInternalWebhookReplay(replayRequest, row.id);
  return (await messageReceived(replayRequest)).status;
}

// ── Reads ────────────────────────────────────────────────────────────────
const connectionOf = async (providerId: string) =>
  db.select().from(connections).where(and(eq(connections.organizationId, currentOrganizationId()), eq(connections.providerId, providerId)));
const receivedOn = async (providerId: string) => {
  const ids = (await connectionOf(providerId)).map((c) => c.id);
  return ids.length ? db.select().from(messages).where(and(inArray(messages.connectionId, ids), eq(messages.type, "RECEIVED"))) : [];
};
const leadStatus = async (id: string) => (await db.select({ status: leads.status }).from(leads).where(eq(leads.id, id)))[0]!.status;
const emailStatus = async (personId: string) =>
  (await db.select({ status: outreachLeads.sequenceStatus }).from(outreachLeads).where(eq(outreachLeads.personId, personId)))[0]!.status;
const crmConversationsOf = async (personId: string) =>
  db.select().from(crmConversations).where(and(eq(crmConversations.personId, personId), eq(crmConversations.channel, "linkedin")));
const crmInboundCount = async (conversationId: string) =>
  (await db.select({ id: crmConversationMessages.id }).from(crmConversationMessages)
    .where(and(eq(crmConversationMessages.conversationId, conversationId), eq(crmConversationMessages.direction, "inbound")))).length;
const identityReviewFor = async (providerId: string) =>
  db.select().from(crmIdentityExceptions).where(and(
    eq(crmIdentityExceptions.organizationId, currentOrganizationId()),
    eq(crmIdentityExceptions.channel, "linkedin"),
    eq(crmIdentityExceptions.identityValue, providerId),
  ));

// ── Fixtures ─────────────────────────────────────────────────────────────
async function person(label: string) {
  const [row] = await db.insert(people).values({
    organizationId: currentOrganizationId(),
    email: `${label}-${token}@contact-reply.test`,
    linkedinUrl: `${label}-${token}`,
    fullName: `${label} fixture`,
    source: "linkedin-contact-reply-e2e",
  }).returning();
  assert(row);
  return row;
}
const who = (row: { linkedinUrl: string | null }, label: string): Who =>
  ({ providerId: `prov-${label}-${token}`, name: `${label} fixture`, publicIdentifier: row.linkedinUrl });

async function main() {
  await ensureCrmDefaults();
  const org = currentOrganizationId();
  const [accountA] = await db.insert(linkedInAccounts).values({ organizationId: org, linkedinId: ACCOUNT_A, username: `owner-${token}`, updatedAt: new Date() }).returning();
  const [accountB] = await db.insert(linkedInAccounts).values({ organizationId: org, linkedinId: ACCOUNT_B, username: `second-${token}`, updatedAt: new Date() }).returning();
  const [campaign] = await db.insert(campaigns).values({ organizationId: org, name: `US lenders ${token}`, status: "ACTIVE", invitationMessage: INVITATION, updatedAt: new Date() }).returning();
  const [secondCampaign] = await db.insert(campaigns).values({ organizationId: org, name: `US lenders wave 2 ${token}`, status: "ACTIVE", invitationMessage: INVITATION, updatedAt: new Date() }).returning();
  const [email] = await db.insert(outreachCampaigns).values({ organizationId: org, name: `Email ${token}`, status: "active" }).returning();
  assert(accountA && accountB && campaign && secondCampaign && email);

  const inEmailCampaign = (personId: string) => db.insert(outreachLeads).values({ personId, campaignId: email.id, sequenceStatus: "in_follow_up" });
  const linkedinLead = async (personId: string, sender: Who, account: { id: string }, status: "ACCEPT_MESSAGE_SENT" | "REQUEST_SENT" | "FAILED" | "PENDING" | "CANCELLED", campaignId = campaign.id) => {
    const [row] = await db.insert(leads).values({
      organizationId: org, personId, campaignId, status, providerId: sender.providerId, linkedinAccountId: account.id, updatedAt: new Date(),
    }).returning();
    assert(row);
    return row;
  };

  // (a) a lead on account A, as before.
  const leadPerson = await person("lead");
  const LEAD = who(leadPerson, "lead");
  const lead = await linkedinLead(leadPerson.id, LEAD, accountA, "ACCEPT_MESSAGE_SENT");
  await inEmailCampaign(leadPerson.id);

  // (b) a lead on account B who writes to account A.
  const elsewherePerson = await person("elsewhere");
  const ELSEWHERE = who(elsewherePerson, "elsewhere");
  const elsewhereLead = await linkedinLead(elsewherePerson.id, ELSEWHERE, accountB, "REQUEST_SENT");
  await inEmailCampaign(elsewherePerson.id);

  // (c) a person only in the email campaign, matched by their LinkedIn URL.
  const emailOnlyPerson = await person("email-only");
  const EMAIL_ONLY = who(emailOnlyPerson, "email-only");
  await inEmailCampaign(emailOnlyPerson.id);

  // Leads on account A in the statuses the webhook used to drop.
  const failedPerson = await person("failed");
  const FAILED = who(failedPerson, "failed");
  const failedLead = await linkedinLead(failedPerson.id, FAILED, accountA, "FAILED");
  await inEmailCampaign(failedPerson.id);
  const pendingPerson = await person("pending");
  const PENDING = who(pendingPerson, "pending");
  const pendingLead = await linkedinLead(pendingPerson.id, PENDING, accountA, "PENDING");
  await inEmailCampaign(pendingPerson.id);
  const cancelledPerson = await person("cancelled");
  const CANCELLED = who(cancelledPerson, "cancelled");
  const cancelledLead = await linkedinLead(cancelledPerson.id, CANCELLED, accountA, "CANCELLED");
  await inEmailCampaign(cancelledPerson.id);

  // A FAILED lead whose chat receives our own invitation note: an echo, not a reply.
  const echoPerson = await person("failed-echo");
  const FAILED_ECHO = who(echoPerson, "failed-echo");
  const echoLead = await linkedinLead(echoPerson.id, FAILED_ECHO, accountA, "FAILED");
  await inEmailCampaign(echoPerson.id);

  // Two people whose leads on account B carry the same LinkedIn member id: whose reply is it?
  const ambiguousOne = await person("ambiguous-one");
  const ambiguousTwo = await person("ambiguous-two");
  const AMBIGUOUS: Who = { providerId: `prov-ambiguous-${token}`, name: "Ambiguous fixture", publicIdentifier: `ambiguous-${token}` };
  await linkedinLead(ambiguousOne.id, AMBIGUOUS, accountB, "REQUEST_SENT");
  await linkedinLead(ambiguousTwo.id, AMBIGUOUS, accountB, "REQUEST_SENT", secondCampaign.id);
  await inEmailCampaign(ambiguousOne.id);
  await inEmailCampaign(ambiguousTwo.id);

  // An email-campaign person Arjun writes to himself: our own message stops nothing.
  const writtenToPerson = await person("written-to");
  const WRITTEN_TO = who(writtenToPerson, "written-to");
  await inEmailCampaign(writtenToPerson.id);

  // A reply with only an attachment, from a person only in the email campaign.
  const attachmentPerson = await person("attachment");
  const ATTACHMENT = who(attachmentPerson, "attachment");
  await inEmailCampaign(attachmentPerson.id);

  // Our invitation note to a lead deleted while the invitation was pending (the note stays stored:
  // "Message"."leadId" is ON DELETE SET NULL), echoed back once the person, who is also in the
  // email campaign, accepts.
  const notePerson = await person("deleted-lead-note");
  const NOTE_SENDER = who(notePerson, "deleted-lead-note");
  const DELETED_LEAD_NOTE = `Hi there, I work with lenders like yours ${token}. Open to connect?`;
  const noteLead = await linkedinLead(notePerson.id, NOTE_SENDER, accountA, "REQUEST_SENT");
  await db.insert(messages).values({ organizationId: org, type: "INVITATION", text: DELETED_LEAD_NOTE, leadId: noteLead.id, seen: true });
  await db.delete(leads).where(eq(leads.id, noteLead.id));
  await inEmailCampaign(notePerson.id);

  // A person whose stored LinkedIn URL now belongs to another LinkedIn member: their lead knows them
  // under a different member id than the stranger who writes.
  const renamedPerson = await person("renamed");
  await linkedinLead(renamedPerson.id, who(renamedPerson, "renamed"), accountB, "REQUEST_SENT");
  await inEmailCampaign(renamedPerson.id);
  const STRANGER: Who = { providerId: `prov-stranger-${token}`, name: "Stranger fixture", publicIdentifier: renamedPerson.linkedinUrl };

  // Someone who is no outreach contact at all.
  const FRIEND: Who = { providerId: `prov-friend-${token}`, name: "Priya Friendfixture", publicIdentifier: `friend-${token}` };
  const PERSONAL_TEXT = `Dinner on Friday ${token}?`;

  // ── Deliveries ────────────────────────────────────────────────────────
  const elsewhereBody = inbound(ELSEWHERE, "Saw your note on LinkedIn", `msg-${token}-elsewhere`);
  const statuses = {
    lead: await post(inbound(LEAD, "Yes, tell me more")),
    elsewhere: await post(elsewhereBody),
    elsewhereRetry: await post(elsewhereBody),
    elsewhereReplay: await replay(elsewhereBody, `msg-${token}-elsewhere`),
    emailOnly: await post(inbound(EMAIL_ONLY, "Got your email, happy to talk")),
    failed: await post(inbound(FAILED, "Happy to chat")),
    pending: await post(inbound(PENDING, "Hi Arjun, saw your profile")),
    cancelled: await post(inbound(CANCELLED, "Is this still on?")),
    failedEcho: await post(inbound(FAILED_ECHO, INVITATION)),
    ambiguous: await post(inbound(AMBIGUOUS, "Who is this?")),
    ownMessage: await post(ownMessage(WRITTEN_TO, "Following up on my email")),
    attachmentOnly: await post({ ...inbound(ATTACHMENT, ""), attachments: [{ id: `att-${token}`, type: "img", file_name: "photo.jpg" }] }),
    deletedLeadNote: await post(inbound(NOTE_SENDER, DELETED_LEAD_NOTE)),
    stranger: await post(inbound(STRANGER, "Hello, who is this?")),
    friend: await post(inbound(FRIEND, PERSONAL_TEXT)),
  };

  await check("every delivery is acknowledged", async () => {
    for (const [name, status] of Object.entries(statuses)) assert.equal(status, 200, `${name} answered ${status}`);
  });

  await check("a lead's reply on its own account works as before: REPLIED, email stopped, one CRM conversation", async () => {
    assert.equal(await leadStatus(lead.id), "REPLIED");
    assert.equal(await emailStatus(leadPerson.id), "reply_received");
    assert.equal((await crmConversationsOf(leadPerson.id)).length, 1);
  });

  await check("(b) a lead on another sender account: the reply stops their email and their LinkedIn lead there, and reaches the CRM", async () => {
    const [conn] = await connectionOf(ELSEWHERE.providerId);
    assert(conn, "conversation kept on account A");
    assert.equal(conn.leadId, null, "the lead is on account B, not on this conversation");
    assert.equal((await receivedOn(ELSEWHERE.providerId)).length, 1, "message saved");
    assert.equal(await emailStatus(elsewherePerson.id), "reply_received", "email enrollment stopped");
    assert.equal(await leadStatus(elsewhereLead.id), "REPLIED", "their lead on account B stopped");
    const conversations = await crmConversationsOf(elsewherePerson.id);
    assert.equal(conversations.length, 1, "reply reached the CRM");
    assert.equal(conversations[0]!.accountRef, ACCOUNT_A);
  });

  await check("(b) the same delivery again, as a Unipile retry and as a replay that reaches the CRM step, gives one message and one CRM message", async () => {
    assert.equal((await receivedOn(ELSEWHERE.providerId)).length, 1);
    const [conversation] = await crmConversationsOf(elsewherePerson.id);
    assert(conversation, "reply reached the CRM");
    assert.equal(await crmInboundCount(conversation.id), 1);
  });

  await check("(c) a person only in an email campaign: the reply stops their email and reaches the CRM", async () => {
    assert.equal((await receivedOn(EMAIL_ONLY.providerId)).length, 1, "message saved");
    assert.equal(await emailStatus(emailOnlyPerson.id), "reply_received", "email enrollment stopped");
    assert.equal((await crmConversationsOf(emailOnlyPerson.id)).length, 1, "reply reached the CRM");
  });

  await check("a FAILED lead on this account: the reply is saved on the lead and stops their email; the lead stays FAILED", async () => {
    const received = await receivedOn(FAILED.providerId);
    assert(received.some((m) => m.leadId === failedLead.id && m.text === "Happy to chat"), "reply saved on the lead");
    assert.equal(await emailStatus(failedPerson.id), "reply_received", "email enrollment stopped");
    assert.equal(await leadStatus(failedLead.id), "FAILED");
    assert.equal((await crmConversationsOf(failedPerson.id)).length, 1, "reply reached the CRM");
  });

  await check("a PENDING lead who writes before being invited: REPLIED, so no invitation goes out, and their email stops", async () => {
    assert((await receivedOn(PENDING.providerId)).some((m) => m.leadId === pendingLead.id), "reply saved on the lead");
    assert.equal(await leadStatus(pendingLead.id), "REPLIED");
    assert.equal(await emailStatus(pendingPerson.id), "reply_received", "email enrollment stopped");
  });

  await check("a CANCELLED lead: the reply is saved and stops their email; the lead stays CANCELLED", async () => {
    assert((await receivedOn(CANCELLED.providerId)).some((m) => m.leadId === cancelledLead.id), "reply saved on the lead");
    assert.equal(await emailStatus(cancelledPerson.id), "reply_received", "email enrollment stopped");
    assert.equal(await leadStatus(cancelledLead.id), "CANCELLED");
  });

  await check("our invitation note arriving in a FAILED lead's chat is an echo: nothing stops", async () => {
    assert.equal((await receivedOn(FAILED_ECHO.providerId)).length, 0, "no message saved");
    assert.equal(await emailStatus(echoPerson.id), "in_follow_up", "email keeps going");
    assert.equal(await leadStatus(echoLead.id), "FAILED");
    assert.equal((await crmConversationsOf(echoPerson.id)).length, 0);
  });

  await check("a sender who matches two people: kept, not forwarded, and waiting in the CRM identity review", async () => {
    assert.equal((await receivedOn(AMBIGUOUS.providerId)).length, 1, "message saved");
    for (const row of [ambiguousOne, ambiguousTwo]) {
      assert.equal(await emailStatus(row.id), "in_follow_up", "no guess: neither email stopped");
      assert.equal((await crmConversationsOf(row.id)).length, 0);
    }
    const review = await identityReviewFor(AMBIGUOUS.providerId);
    assert.equal(review.length, 1, "one identity review item");
    assert.equal(review[0]!.status, "open");
    assert.equal(review[0]!.accountRef, ACCOUNT_A);
  });

  await check("picking the person in the identity review replays the reply and stops only their email", async () => {
    const [item] = await identityReviewFor(AMBIGUOUS.providerId);
    assert(item, "identity review item");
    await resolveCrmIdentityException({ id: item.id, status: "resolved", personId: ambiguousOne.id });
    assert.equal(await emailStatus(ambiguousOne.id), "reply_received");
    assert.equal(await emailStatus(ambiguousTwo.id), "in_follow_up");
    assert.equal((await crmConversationsOf(ambiguousOne.id)).length, 1);
  });

  await check("our own message to an outreach contact stops nothing", async () => {
    assert.equal((await receivedOn(WRITTEN_TO.providerId)).length, 0);
    assert.equal(await emailStatus(writtenToPerson.id), "in_follow_up");
    assert.equal((await crmConversationsOf(writtenToPerson.id)).length, 0);
  });

  await check("a reply with only an attachment stops their email; the CRM gets the no-text marker", async () => {
    const mod = requireFix(crmText);
    assert.equal(await emailStatus(attachmentPerson.id), "reply_received", "email enrollment stopped");
    const [conversation] = await crmConversationsOf(attachmentPerson.id);
    assert(conversation, "reply reached the CRM");
    const bodies = await db.select({ bodyText: crmConversationMessages.bodyText }).from(crmConversationMessages)
      .where(and(eq(crmConversationMessages.conversationId, conversation.id), eq(crmConversationMessages.direction, "inbound")));
    assert.deepEqual(bodies.map((b) => b.bodyText), [mod.LINKEDIN_NO_TEXT_BODY]);
  });

  await check("our invitation note to a deleted lead, echoed back by someone in the email campaign, stops nothing", async () => {
    assert.equal((await receivedOn(NOTE_SENDER.providerId)).length, 0, "no message saved");
    assert.equal(await emailStatus(notePerson.id), "in_follow_up", "email keeps going");
    assert.equal((await crmConversationsOf(notePerson.id)).length, 0);
  });

  await check("a stranger whose LinkedIn URL matches a person known under another member id: not forwarded, sent to identity review", async () => {
    assert.equal(await emailStatus(renamedPerson.id), "in_follow_up", "no guess: email keeps going");
    assert.equal((await crmConversationsOf(renamedPerson.id)).length, 0);
    const review = await identityReviewFor(STRANGER.providerId);
    assert.equal(review.length, 1, "one identity review item");
    assert.equal(review[0]!.status, "open");
  });

  await check("a personal chat still stores nothing", async () => {
    assert.equal((await connectionOf(FRIEND.providerId)).length, 0, "no Connection row");
    const stored = await db.select({ text: messages.text }).from(messages).where(eq(messages.organizationId, org));
    assert(!stored.some((m) => m.text === PERSONAL_TEXT), "no Message row with the text");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  console.log(failed > 0 ? "RESULT: FAIL" : "RESULT: PASS");
  return failed;
}

const [org] = await db.insert(organizations).values({ name: `Contact reply e2e ${token}`, slug: `contact-reply-e2e-${token}` }).returning();
assert(org);
await runInOrganization(org.id, main).then(
  (failures) => process.exit(failures > 0 ? 1 : 0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
