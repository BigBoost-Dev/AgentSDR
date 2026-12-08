/**
 * End-to-end check that AgentSDR keeps only outreach conversations from LinkedIn, against a
 * disposable database.
 *
 *   E2E_ALLOW=1 DATABASE_URL=postgres://postgres@127.0.0.1:55432/agentsdr_e2e DATABASE_SSL=disable \
 *     bun run --conditions=react-server scripts/e2e/linkedin-outreach-only-chats.ts
 *
 * Posts real Unipile message_received and new_relation bodies through the two webhook route
 * handlers, then checks what was stored, what the Messages list and the thread guard return,
 * and what the clean-up deletes. A lead's reply must still reach the CRM and stop the person's
 * email; a personal chat must leave nothing behind. No provider is called: Unipile is not
 * connected in this organization, and the one lookup an accept makes fails soft.
 * Prints PASS or FAIL per check and exits non-zero when any fails.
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
const { crmConversations } = await import("@/lib/crm/schema");
const { campaigns, connections, leads, linkedInAccounts, messages, webhookEvents } = await import("@/lib/linkedin/schema");
const { currentOrganizationId, runInOrganization } = await import("@/lib/tenancy/scope");
const { ensureCrmDefaults } = await import("@/lib/crm/defaults");
const { listConnectionsPage } = await import("@/lib/linkedin/messages/connectionList.server");
const { POST: messageReceived } = await import("@/app/api/webhooks/message-received/route");
const { POST: connectionAccepted } = await import("@/app/api/webhooks/connection-accepted/route");
// New in the fix; loaded softly so a run against the old code still reports every other check.
const outreach = await import("@/lib/linkedin/outreachContact.server").catch(() => null);
const pure = await import("@/lib/linkedin/outreachContact").catch(() => null);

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
const requireFix = <T,>(mod: T | null): T => {
  assert(mod, "the fix's outreachContact module is missing");
  return mod;
};

// ── Unipile bodies ───────────────────────────────────────────────────────
type Who = { providerId: string; name: string; publicIdentifier: string | null };
const ACCOUNT_A = `acc-a-${token}`;
const ACCOUNT_B = `acc-b-${token}`;
const OWNER: Who = { providerId: `owner-${token}`, name: "Owner Fixture", publicIdentifier: `owner-${token}` };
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
  attendees: [attendee(sender), attendee(other)].filter((a, i, all) => all.findIndex((b) => b.attendee_provider_id === a.attendee_provider_id) === i),
});
const inbound = (from: Who, text: string, messageId?: string) => messageBody(from, OWNER, text, false, messageId);
const echo = (to: Who, text: string) => messageBody(OWNER, to, text, true);
const acceptBody = (who: Who) => ({
  account_id: ACCOUNT_A,
  account_type: "LINKEDIN",
  event: "new_relation",
  webhook_name: "e2e",
  timestamp: new Date().toISOString(),
  user_full_name: who.name,
  user_provider_id: who.providerId,
  user_public_identifier: who.publicIdentifier ?? undefined,
  user_profile_url: who.publicIdentifier ? `https://www.linkedin.com/in/${who.publicIdentifier}/` : undefined,
  user_picture_url: "https://media.licdn.com/e2e-fixture.jpg",
});

async function post(handler: (req: InstanceType<typeof NextRequest>) => Promise<Response>, body: unknown): Promise<number> {
  const request = new NextRequest("http://localhost/api/webhooks/e2e", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
  return (await handler(request)).status;
}

// ── Reads ────────────────────────────────────────────────────────────────
const connectionOf = async (providerId: string) =>
  (await db.select().from(connections).where(and(eq(connections.organizationId, currentOrganizationId()), eq(connections.providerId, providerId))));
const messagesOn = async (connectionIds: string[]) =>
  connectionIds.length ? db.select().from(messages).where(inArray(messages.connectionId, connectionIds)) : [];
const ledgerRow = async (messageOrProviderKeyPart: string) => {
  const rows = await db.select().from(webhookEvents).where(eq(webhookEvents.organizationId, currentOrganizationId()));
  return rows.filter((row) => (row.providerEventKey ?? "").includes(messageOrProviderKeyPart));
};
const leadRow = async (id: string) => (await db.select().from(leads).where(eq(leads.id, id)))[0]!;
const enrollment = async (personId: string) => (await db.select().from(outreachLeads).where(eq(outreachLeads.personId, personId)))[0]!;
const crmConversationsOf = async (personId: string) =>
  db.select().from(crmConversations).where(and(eq(crmConversations.personId, personId), eq(crmConversations.channel, "linkedin")));

function assertNothingAbout(value: unknown, details: string[], what: string) {
  const text = JSON.stringify(value ?? null);
  for (const detail of details) assert(!text.includes(detail), `${what} still holds "${detail}"`);
}

// ── Fixtures ─────────────────────────────────────────────────────────────
async function person(label: string, withEmail = true) {
  const [row] = await db.insert(people).values({
    organizationId: currentOrganizationId(),
    email: withEmail ? `${label}-${token}@outreach-only.test` : null,
    linkedinUrl: `${label}-${token}`,
    fullName: `${label} fixture`,
    source: "linkedin-outreach-only-e2e",
  }).returning();
  assert(row);
  return row;
}

async function main() {
  await ensureCrmDefaults();
  const org = currentOrganizationId();
  const [accountA] = await db.insert(linkedInAccounts).values({ organizationId: org, linkedinId: ACCOUNT_A, username: `owner-${token}`, updatedAt: new Date() }).returning();
  const [accountB] = await db.insert(linkedInAccounts).values({ organizationId: org, linkedinId: ACCOUNT_B, username: `second-${token}`, updatedAt: new Date() }).returning();
  const [campaign] = await db.insert(campaigns).values({ organizationId: org, name: `US lenders ${token}`, status: "ACTIVE", updatedAt: new Date() }).returning();
  const [personalCampaign] = await db.insert(campaigns).values({ organizationId: org, name: `Personal ${token}`, status: "ACTIVE", type: "PERSONAL", updatedAt: new Date() }).returning();
  const [email] = await db.insert(outreachCampaigns).values({ organizationId: org, name: `Email ${token}`, status: "active" }).returning();
  assert(accountA && accountB && campaign && personalCampaign && email);

  // (a) a lead on account A, also in the email campaign.
  const leadPerson = await person("lead");
  const LEAD: Who = { providerId: `prov-lead-${token}`, name: "Lead Fixture", publicIdentifier: leadPerson.linkedinUrl };
  const [lead] = await db.insert(leads).values({
    organizationId: org, personId: leadPerson.id, campaignId: campaign.id, status: "ACCEPT_MESSAGE_SENT",
    providerId: LEAD.providerId, linkedinAccountId: accountA.id, updatedAt: new Date(),
  }).returning();
  await db.insert(outreachLeads).values({ personId: leadPerson.id, campaignId: email.id, sequenceStatus: "in_follow_up" });

  // (b) a lead of the same organization on account B, writing to account A.
  const elsewherePerson = await person("elsewhere");
  const ELSEWHERE: Who = { providerId: `prov-else-${token}`, name: "Elsewhere Fixture", publicIdentifier: elsewherePerson.linkedinUrl };
  await db.insert(leads).values({
    organizationId: org, personId: elsewherePerson.id, campaignId: campaign.id, status: "REQUEST_SENT",
    providerId: ELSEWHERE.providerId, linkedinAccountId: accountB.id, updatedAt: new Date(),
  });

  // (c) a Person only in the email campaign, matched by public identifier.
  const emailOnly = await person("email-only");
  const EMAIL_ONLY: Who = { providerId: `prov-email-${token}`, name: "Email Only Fixture", publicIdentifier: emailOnly.linkedinUrl };
  await db.insert(outreachLeads).values({ personId: emailOnly.id, campaignId: email.id, sequenceStatus: "in_follow_up" });
  const emailOnlyAccepter = await person("email-accept");
  const EMAIL_ACCEPT: Who = { providerId: `prov-email-accept-${token}`, name: "Email Accept Fixture", publicIdentifier: emailOnlyAccepter.linkedinUrl };
  await db.insert(outreachLeads).values({ personId: emailOnlyAccepter.id, campaignId: email.id, sequenceStatus: "pending" });

  // A lead of a PERSONAL campaign on account A: stored as today, never in Messages or the CRM.
  const personalPerson = await person("personal-campaign");
  const PERSONAL_LEAD: Who = { providerId: `prov-personal-${token}`, name: "Personal Campaign Fixture", publicIdentifier: personalPerson.linkedinUrl };
  const [personalLead] = await db.insert(leads).values({
    organizationId: org, personId: personalPerson.id, campaignId: personalCampaign.id, status: "ACCEPT_MESSAGE_SENT",
    providerId: PERSONAL_LEAD.providerId, linkedinAccountId: accountA.id, updatedAt: new Date(),
  }).returning();

  // People who are no outreach contact at all.
  const FRIEND: Who = { providerId: `prov-friend-${token}`, name: "Priya Friendfixture", publicIdentifier: `friend-${token}` };
  const FRIEND2: Who = { providerId: `prov-friend2-${token}`, name: "Ravi Friendfixture", publicIdentifier: `friend2-${token}` };
  const ACCEPTER: Who = { providerId: `prov-accepter-${token}`, name: "Kiran Acceptfixture", publicIdentifier: `accepter-${token}` };
  const PERSONAL_TEXT = `Dinner on Friday ${token}?`;

  // A personal chat stored before the fix (the rows that are on production now), with a ledger
  // row that failed and still holds the whole delivery.
  const [legacy] = await db.insert(connections).values({
    organizationId: org, providerId: `prov-legacy-${token}`, name: "Legacy Friendfixture", chatId: `chat-legacy-${token}`,
    linkedinAccountId: accountA.id, connectedAt: new Date(), updatedAt: new Date(),
  }).returning();
  await db.insert(messages).values({ organizationId: org, type: "RECEIVED", text: `Old personal note ${token}`, connectionId: legacy!.id, seen: false });
  const [legacyEvent] = await db.insert(webhookEvents).values({
    organizationId: org, providerEventKey: `e2e-legacy-${token}`, event: "message_received", accountType: "LINKEDIN",
    accountId: ACCOUNT_A, senderId: legacy!.providerId, chatId: legacy!.chatId, messageText: `Old personal note ${token}`,
    rawBody: { event: "message_received", account_id: ACCOUNT_A, message: `Old personal note ${token}`, sender: { attendee_name: "Legacy Friendfixture" } },
    connectionId: legacy!.id, processingStatus: "error", processingAttempt: 1,
  }).returning();

  // Old rows the rule hides but the clean-up must hold back: a chat stored before its person became
  // a PERSONAL-campaign lead on this account, and a chat with no profile whose name is the name of
  // someone in the email campaign.
  const personalTwoPerson = await person("personal-two");
  const PERSONAL_TWO: Who = { providerId: `prov-personal2-${token}`, name: "Personal Two Fixture", publicIdentifier: personalTwoPerson.linkedinUrl };
  await db.insert(leads).values({
    organizationId: org, personId: personalTwoPerson.id, campaignId: personalCampaign.id, status: "REQUEST_SENT",
    providerId: PERSONAL_TWO.providerId, linkedinAccountId: accountA.id, updatedAt: new Date(),
  });
  const [personalTwoOld] = await db.insert(connections).values({
    organizationId: org, providerId: PERSONAL_TWO.providerId, name: PERSONAL_TWO.name, chatId: `chat-${PERSONAL_TWO.providerId}`,
    linkedinAccountId: accountA.id, connectedAt: new Date(), updatedAt: new Date(),
  }).returning();
  await db.insert(messages).values({ organizationId: org, type: "RECEIVED", text: `Before the campaign ${token}`, connectionId: personalTwoOld!.id, seen: false });
  const namesake = await person("namesake");
  await db.insert(outreachLeads).values({ personId: namesake.id, campaignId: email.id, sequenceStatus: "in_follow_up" });
  const [namesakeOld] = await db.insert(connections).values({
    organizationId: org, providerId: `prov-namesake-${token}`, name: "Namesake Fixture", chatId: `chat-namesake-${token}`,
    linkedinAccountId: accountA.id, connectedAt: new Date(), updatedAt: new Date(),
  }).returning();
  await db.insert(messages).values({ organizationId: org, type: "RECEIVED", text: `Saw your email ${token}`, connectionId: namesakeOld!.id, seen: false });

  // ── Deliveries ────────────────────────────────────────────────────────
  const friendBody = inbound(FRIEND, PERSONAL_TEXT, `msg-${token}-friend`);
  const OWN_PERSONAL_TEXT = `See you soon ${token}`;
  const UNRESOLVED_PERSONAL_TEXT = `No counterpart ${token}`;
  const UNRESOLVED_LEAD_TEXT = `Following up on our chat ${token}`;
  const statuses = {
    leadReply: await post(messageReceived, inbound(LEAD, "Yes, tell me more")),
    elsewhere: await post(messageReceived, inbound(ELSEWHERE, "Saw your note")),
    emailOnly: await post(messageReceived, inbound(EMAIL_ONLY, "Got your email")),
    personalCampaign: await post(messageReceived, inbound(PERSONAL_LEAD, "Hi from a personal campaign lead")),
    friend: await post(messageReceived, friendBody),
    friendRetry: await post(messageReceived, friendBody),
    ownEcho: await post(messageReceived, echo(FRIEND2, OWN_PERSONAL_TEXT)),
    unresolvedEcho: await post(messageReceived, { ...echo(FRIEND2, UNRESOLVED_PERSONAL_TEXT), attendees: [attendee(OWNER)] }),
    // Our own message in the lead's chat (stored by the reply above) with no other person named.
    unresolvedLeadEcho: await post(messageReceived, { ...echo(LEAD, UNRESOLVED_LEAD_TEXT), attendees: [attendee(OWNER)] }),
    personalAccept: await post(connectionAccepted, acceptBody(ACCEPTER)),
    outreachAccept: await post(connectionAccepted, acceptBody(EMAIL_ACCEPT)),
  };

  await check("every delivery is acknowledged", async () => {
    for (const [name, status] of Object.entries(statuses)) assert.equal(status, 200, `${name} answered ${status}`);
  });

  // ── A lead's reply: unchanged ─────────────────────────────────────────
  await check("a lead's reply is stored on the lead, sets it REPLIED and stops the email (cross-channel stop)", async () => {
    const [conn] = await connectionOf(LEAD.providerId);
    assert(conn, "the lead's conversation is stored");
    assert.equal(conn.leadId, lead!.id);
    const stored = await messagesOn([conn.id]);
    assert(stored.some((m) => m.type === "RECEIVED" && m.leadId === lead!.id && m.text === "Yes, tell me more"), "reply saved on the lead");
    assert.equal((await leadRow(lead!.id)).status, "REPLIED");
    assert.equal((await enrollment(leadPerson.id)).sequenceStatus, "reply_received", "email enrollment stopped");
    assert.equal((await crmConversationsOf(leadPerson.id)).length, 1, "reply reached the CRM");
  });

  await check("a PERSONAL campaign lead keeps today's handling: stored, REPLIED, not sent to the CRM", async () => {
    const [conn] = await connectionOf(PERSONAL_LEAD.providerId);
    assert(conn && conn.leadId === personalLead!.id);
    assert.equal((await messagesOn([conn.id])).length, 1);
    assert.equal((await leadRow(personalLead!.id)).status, "REPLIED");
    assert.equal((await crmConversationsOf(personalPerson.id)).length, 0);
  });

  // ── Outreach contacts without a lead on this account: kept ────────────
  await check("(b) a lead on another sender account: conversation and message kept, no CRM forward (as today)", async () => {
    const [conn] = await connectionOf(ELSEWHERE.providerId);
    assert(conn, "conversation kept");
    assert.equal(conn.leadId, null);
    assert.equal((await messagesOn([conn.id])).length, 1);
    assert.equal((await crmConversationsOf(elsewherePerson.id)).length, 0);
  });

  await check("(c) a person in an email campaign: conversation kept with their public identifier", async () => {
    const [conn] = await connectionOf(EMAIL_ONLY.providerId);
    assert(conn, "conversation kept");
    assert.equal(conn.linkedinUrl, EMAIL_ONLY.publicIdentifier);
    assert.equal((await messagesOn([conn.id])).length, 1);
    assert.equal((await enrollment(emailOnly.id)).sequenceStatus, "in_follow_up", "known gap: not forwarded, email not stopped");
  });

  await check("(c) an email-campaign person who accepts an invite is recorded", async () => {
    const [conn] = await connectionOf(EMAIL_ACCEPT.providerId);
    assert(conn, "connection kept");
    assert.equal(conn.linkedinUrl, EMAIL_ACCEPT.publicIdentifier);
  });

  // ── Personal: nothing stored ──────────────────────────────────────────
  await check("a personal message stores no conversation and no message", async () => {
    assert.equal((await connectionOf(FRIEND.providerId)).length, 0, "no Connection row");
    const leaked = await db.select().from(messages).where(eq(messages.organizationId, org));
    assert(!leaked.some((m) => m.text === PERSONAL_TEXT), "no Message row with the text");
  });

  await check("the personal delivery's ledger row keeps no name, text or ids, once (retry recognised)", async () => {
    const rows = await ledgerRow(`msg-${token}-friend`);
    assert.equal(rows.length, 1, "one ledger row for the delivery and its retry");
    const row = rows[0]!;
    assert.equal(row.processingStatus, "skipped");
    assert.equal(row.messageText, null);
    assert.equal(row.senderId, null);
    assert.equal(row.chatId, null);
    assert.equal(row.connectionId, null);
    assertNothingAbout(row.rawBody, ["Priya", PERSONAL_TEXT, FRIEND.providerId, FRIEND.publicIdentifier!, "chat-"], "raw body");
    assertNothingAbout(row.processingLog, ["Priya", "Dinner", FRIEND.providerId], "processing log");
    if (pure) assert.deepEqual(row.rawBody, pure.redactedWebhookBody(friendBody));
  });

  await check("our own message in a personal chat stores nothing and keeps no text", async () => {
    assert.equal((await connectionOf(FRIEND2.providerId)).length, 0, "no Connection row");
    const rows = (await db.select().from(webhookEvents).where(eq(webhookEvents.organizationId, org)))
      .filter((row) => {
        const text = `${JSON.stringify(row.rawBody)} ${row.messageText ?? ""}`;
        return text.includes(FRIEND2.providerId) || text.includes(OWN_PERSONAL_TEXT) || text.includes(UNRESOLVED_PERSONAL_TEXT);
      });
    assert.equal(rows.length, 0, "no ledger row still names the chat or holds the text");
  });

  await check("our own message in a lead's chat with no other person named is skipped as before, body kept", async () => {
    const rows = (await db.select().from(webhookEvents).where(eq(webhookEvents.organizationId, org)))
      .filter((row) => row.messageText === UNRESOLVED_LEAD_TEXT);
    assert.equal(rows.length, 1, "the delivery is in the ledger with its text");
    assert.equal(rows[0]!.processingStatus, "skipped");
    assert.equal((await connectionOf(OWNER.providerId)).length, 0, "no Connection for our own account");
  });

  await check("a personal accept stores no connection and keeps no name or picture", async () => {
    assert.equal((await connectionOf(ACCEPTER.providerId)).length, 0, "no Connection row");
    const rows = (await db.select().from(webhookEvents).where(eq(webhookEvents.organizationId, org)))
      .filter((row) => row.event === "new_relation" && row.processingStatus === "skipped");
    assert(rows.length >= 1, "the accept is in the ledger as skipped");
    assertNothingAbout(rows.map((row) => [row.rawBody, row.processingLog, row.senderId]), ["Kiran", "licdn", `accepter-${token}`], "accept ledger row");
  });

  // ── What the app shows ────────────────────────────────────────────────
  const listed = async (status: string) => (await listConnectionsPage(1, { status })).connections.map((c) => c.providerId);
  await check("Messages lists outreach conversations on every tab and never a personal one", async () => {
    for (const status of ["all_leads", "unreplied", "connections_only"]) {
      const ids = await listed(status);
      for (const shown of [LEAD.providerId, ELSEWHERE.providerId, EMAIL_ONLY.providerId]) assert(ids.includes(shown), `${status} misses ${shown}`);
      for (const hidden of [legacy!.providerId, FRIEND.providerId, PERSONAL_LEAD.providerId, ACCEPTER.providerId, PERSONAL_TWO.providerId, namesakeOld!.providerId]) {
        assert(!ids.includes(hidden), `${status} shows ${hidden}`);
      }
    }
  });

  await check("the default Replied tab lists the replying lead and hides personal and PERSONAL-campaign chats", async () => {
    const ids = await listed("REPLIED");
    assert(ids.includes(LEAD.providerId), "the lead who replied is listed");
    for (const hidden of [legacy!.providerId, FRIEND.providerId, PERSONAL_LEAD.providerId, ELSEWHERE.providerId]) {
      assert(!ids.includes(hidden), `Replied shows ${hidden}`);
    }
  });

  await check("the thread and send guard refuse a personal conversation and allow the rest", async () => {
    const mod = requireFix(outreach);
    assert.equal(await mod.findKeptConnectionId(legacy!.id), null, "legacy personal chat refused");
    const [leadConn] = await connectionOf(LEAD.providerId);
    const [personalConn] = await connectionOf(PERSONAL_LEAD.providerId);
    assert.equal(await mod.findKeptConnectionId(leadConn!.id), leadConn!.id);
    assert.equal(await mod.findKeptConnectionId(personalConn!.id), personalConn!.id, "a PERSONAL campaign lead stays readable");
  });

  // ── The clean-up ──────────────────────────────────────────────────────
  await check("the clean-up counts, then deletes only the personal chats and holds back the doubtful ones", async () => {
    const mod = requireFix(outreach);
    const before = await mod.countNonOutreachChats();
    assert.equal(before.connections, 1, `connections to delete: ${before.connections}`);
    assert.equal(before.messages, 1, `messages to delete: ${before.messages}`);
    assert.equal(before.messagesOnLeads, 0);
    assert.equal(before.webhookEvents, 1, "the failed ledger row on the personal chat");
    assert.equal(before.held, 2, "the PERSONAL lead's old chat and the namesake's chat are held back");
    const done = await mod.deleteNonOutreachChats();
    assert.deepEqual(done, before);
    assert.equal((await connectionOf(legacy!.providerId)).length, 0, "legacy chat deleted");
    for (const kept of [LEAD, ELSEWHERE, EMAIL_ONLY, EMAIL_ACCEPT, PERSONAL_LEAD, PERSONAL_TWO]) {
      assert.equal((await connectionOf(kept.providerId)).length, 1, `${kept.name} kept`);
    }
    assert.equal((await connectionOf(namesakeOld!.providerId)).length, 1, "namesake's chat held back");
    const [event] = await db.select().from(webhookEvents).where(eq(webhookEvents.id, legacyEvent!.id));
    assert.equal(event!.processingStatus, "skipped", "the failed ledger row is finished, so no replay runs it");
    assert.equal(event!.connectionId, null);
    assertNothingAbout([event!.rawBody, event!.messageText, event!.senderId, event!.processingLog], ["Legacy Friendfixture", "Old personal note"], "the failed ledger row");
    const again = await mod.countNonOutreachChats();
    assert.equal(again.connections + again.messages, 0, "a second run finds nothing");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  console.log(failed > 0 ? "RESULT: FAIL" : "RESULT: PASS");
  return failed;
}

const [org] = await db.insert(organizations).values({ name: `Outreach-only chats e2e ${token}`, slug: `outreach-only-e2e-${token}` }).returning();
assert(org);
await runInOrganization(org.id, main).then(
  (failures) => process.exit(failures > 0 ? 1 : 0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
