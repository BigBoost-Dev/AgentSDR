import { and, eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { connections, linkedInAccounts, webhookEvents } from "@/lib/linkedin/schema";
import { withoutContentFields } from "@/lib/linkedin/webhooks/inbox";
import { currentOrganizationId, inOrg } from "@/lib/tenancy/scope";

/**
 * Server half of the rule in ./outreachContact: one SQL definition of an
 * outreach contact, used by the webhooks (is this sender one, and which Person?), the Messages
 * list, the thread and send routes, the Connections page, and the clean-up of
 * chats stored before the rule existed.
 */

/** Rule (b): the Person of each lead with this provider id (superseded leads and PERSONAL campaigns left out). */
function leadElsewhereSql(organizationId: string, providerId: SQL): SQL {
  return sql`SELECT oc_lead."personId" AS person_id FROM "Lead" oc_lead
      LEFT JOIN "Campaign" oc_campaign ON oc_campaign.id = oc_lead."campaignId"
      WHERE oc_lead."organizationId" = ${organizationId}
        AND oc_lead."providerId" = ${providerId}
        AND oc_lead."supersededByLeadId" IS NULL
        AND (oc_campaign.id IS NULL OR oc_campaign.type <> 'PERSONAL')`;
}

/** Rule (c): the Person with this LinkedIn URL, when in a LinkedIn (not PERSONAL), email, WhatsApp or calling campaign. */
function campaignPersonSql(organizationId: string, linkedinSlug: SQL): SQL {
  return sql`SELECT oc_person.id AS person_id FROM people oc_person
      WHERE oc_person.organization_id = ${organizationId}
        AND oc_person.linkedin_url = ${linkedinSlug}
        AND (
          EXISTS (
            SELECT 1 FROM "Lead" oc_person_lead
            LEFT JOIN "Campaign" oc_person_campaign ON oc_person_campaign.id = oc_person_lead."campaignId"
            WHERE oc_person_lead."personId" = oc_person.id
              AND (oc_person_campaign.id IS NULL OR oc_person_campaign.type <> 'PERSONAL')
          )
          OR EXISTS (SELECT 1 FROM outreach_leads oc_email WHERE oc_email.person_id = oc_person.id)
          OR EXISTS (SELECT 1 FROM whatsapp_campaign_leads oc_whatsapp WHERE oc_whatsapp.person_id = oc_person.id)
          OR EXISTS (SELECT 1 FROM call_campaign_contacts oc_call WHERE oc_call.person_id = oc_person.id)
        )`;
}

/**
 * SQL: the person behind (providerId, linkedinSlug) is an outreach contact of
 * the current organization by rule (b), a lead with that provider id, or (c),
 * a Person with that LinkedIn URL in any campaign. Rule (a), a lead linked to
 * the conversation itself, is the caller's.
 */
export function outreachIdentitySql(providerId: SQL, linkedinSlug: SQL): SQL {
  const organizationId = currentOrganizationId();
  return sql`(
    EXISTS (${leadElsewhereSql(organizationId, providerId)})
    OR EXISTS (${campaignPersonSql(organizationId, linkedinSlug)})
  )`;
}

/**
 * SQL: the ids of the Persons behind (providerId, linkedinSlug) by rule (b) or
 * (c): the very queries outreachIdentitySql tests for existence, so "is this an
 * outreach contact" and "who is it" cannot disagree.
 */
export function outreachContactPeopleSql(providerId: SQL, linkedinSlug: SQL): SQL {
  const organizationId = currentOrganizationId();
  return sql`${leadElsewhereSql(organizationId, providerId)} UNION ${campaignPersonSql(organizationId, linkedinSlug)}`;
}

export type OutreachContactPerson = {
  personId: string;
  /**
   * Matched by LinkedIn URL alone while their leads know them under a different
   * LinkedIn member id: the URL may since belong to someone else.
   */
  knownUnderOtherMemberId: boolean;
};

/**
 * The Persons a sender is an outreach contact as, by rule (b) or (c): none (a
 * personal contact), one (their reply goes to the CRM for that Person, unless
 * knownUnderOtherMemberId), or several (two leads with this provider id belong
 * to different people).
 */
export async function outreachContactPeople(input: { providerId: string; publicIdentifier: string | null }): Promise<OutreachContactPerson[]> {
  const rows = await db.execute(sql`
    SELECT oc_people.person_id,
      (
        EXISTS (SELECT 1 FROM "Lead" oc_known WHERE oc_known."personId" = oc_people.person_id
          AND oc_known."providerId" IS NOT NULL AND oc_known."providerId" <> ${input.providerId})
        AND NOT EXISTS (SELECT 1 FROM "Lead" oc_same WHERE oc_same."personId" = oc_people.person_id
          AND oc_same."providerId" = ${input.providerId})
      ) AS other_member_id
    FROM (
      ${outreachContactPeopleSql(sql`${input.providerId}`, sql`${input.publicIdentifier}`)}
    ) oc_people
    ORDER BY oc_people.person_id
  `);
  return (rows as unknown as Array<{ person_id: string; other_member_id: boolean }>)
    .map((row) => ({ personId: row.person_id, knownUnderOtherMemberId: row.other_member_id === true }));
}

/**
 * The public identifier a "Connection" row holds in linkedinUrl: a bare slug
 * on rows written since the rule, a profile URL on older accept rows. (Older
 * rows from messages have none, so only rule (b) can see them; the clean-up
 * holds those back by name, see cleanupHoldSql.)
 */
const connectionSlugSql = sql`lower(coalesce(substring(lower(${connections.linkedinUrl}) from 'linkedin\\.com/in/([^/?#]+)'), ${connections.linkedinUrl}))`;

/**
 * SQL on "Connection": a conversation the app keeps. Linked to a lead that
 * still exists (any campaign; the Messages list separately hides PERSONAL
 * ones, as before), or with an outreach contact by rule (b) or (c).
 */
export function keptConnectionSql(): SQL {
  return sql`(
    EXISTS (SELECT 1 FROM "Lead" kept_lead WHERE kept_lead.id = ${connections.leadId})
    OR ${outreachIdentitySql(sql`${connections.providerId}`, connectionSlugSql)}
  )`;
}

/** Is this sender an outreach contact by rule (b) or (c)? Rule (a) is the webhook's own lead lookup. */
export async function isOutreachContact(input: { providerId: string; publicIdentifier: string | null }): Promise<boolean> {
  const rows = await db.execute(
    sql`SELECT ${outreachIdentitySql(sql`${input.providerId}`, sql`${input.publicIdentifier}`)} AS outreach`,
  );
  return (rows as unknown as Array<{ outreach: boolean }>)[0]?.outreach === true;
}

/** The connection's id when it is a kept conversation of this organization, else null (the thread and send routes answer 404). */
export async function findKeptConnectionId(connectionId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: connections.id })
    .from(connections)
    .where(and(inOrg(connections), eq(connections.id, connectionId), keptConnectionSql()))
    .limit(1);
  return row?.id ?? null;
}

/** Is this chat of this LinkedIn account a kept conversation? (Our own echo whose other person Unipile did not name.) */
export async function isKeptChat(accountLinkedinId: string, chatId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: connections.id })
    .from(connections)
    .innerJoin(linkedInAccounts, eq(linkedInAccounts.id, connections.linkedinAccountId))
    .where(and(
      inOrg(connections),
      eq(linkedInAccounts.linkedinId, accountLinkedinId),
      eq(connections.chatId, chatId),
      keptConnectionSql(),
    ))
    .limit(1);
  return Boolean(row);
}

/**
 * SQL on "Connection": a row the clean-up leaves alone although the rule does
 * not keep it. Deleting is final, so it errs towards keeping:
 *   - a lead on the same account has that provider id (any campaign, PERSONAL
 *     included: the webhook's rule (a)), but the row was stored before it was
 *     linked to that lead;
 *   - its name is the name of someone in a campaign. Rows stored from messages
 *     before the rule kept no public identifier, so rule (c) cannot see them.
 */
function cleanupHoldSql(): SQL {
  const organizationId = currentOrganizationId();
  return sql`(
    EXISTS (
      SELECT 1 FROM "Lead" hold_lead
      WHERE hold_lead."organizationId" = ${organizationId}
        AND hold_lead."providerId" = ${connections.providerId}
        AND hold_lead."linkedinAccountId" = ${connections.linkedinAccountId}
        AND hold_lead."supersededByLeadId" IS NULL
    )
    OR (
      btrim(coalesce(${connections.name}, '')) <> ''
      AND EXISTS (
        SELECT 1 FROM people hold_person
        WHERE hold_person.organization_id = ${organizationId}
          AND lower(btrim(coalesce(hold_person.full_name, concat_ws(' ', hold_person.first_name, hold_person.last_name))))
            = lower(btrim(${connections.name}))
          AND (
            EXISTS (SELECT 1 FROM "Lead" hold_person_lead WHERE hold_person_lead."personId" = hold_person.id)
            OR EXISTS (SELECT 1 FROM outreach_leads hold_email WHERE hold_email.person_id = hold_person.id)
            OR EXISTS (SELECT 1 FROM whatsapp_campaign_leads hold_whatsapp WHERE hold_whatsapp.person_id = hold_person.id)
            OR EXISTS (SELECT 1 FROM call_campaign_contacts hold_call WHERE hold_call.person_id = hold_person.id)
          )
      )
    )
  )`;
}

export type NonOutreachChats = {
  /** "Connection" rows with someone who is not an outreach contact: the clean-up deletes these. */
  connections: number;
  /** "Message" rows on those connections. */
  messages: number;
  /** Of those messages, how many point at a lead: expected 0, and the clean-up refuses to run otherwise. */
  messagesOnLeads: number;
  /** Ledger rows pointing at those connections; their bodies are cut down and they are finished, the rows stay. */
  webhookEvents: number;
  /** Rows the rule hides but the clean-up keeps (cleanupHoldSql): for a person to look at. */
  held: number;
};

type Executor = Pick<typeof db, "execute">;

const notKept = () => sql`NOT ${keptConnectionSql()}`;
const deletableConnections = () => and(inOrg(connections), notKept(), sql`NOT ${cleanupHoldSql()}`);

async function measure(executor: Executor, ids: string[], held: number): Promise<NonOutreachChats> {
  if (ids.length === 0) return { connections: 0, messages: 0, messagesOnLeads: 0, webhookEvents: 0, held };
  const idList = sql.join(ids.map((id) => sql`${id}`), sql`, `);
  const [row] = (await executor.execute(sql`
    SELECT
      (SELECT count(*)::int FROM "Message" m WHERE m."organizationId" = ${currentOrganizationId()} AND m."connectionId" IN (${idList})) AS messages,
      (SELECT count(*)::int FROM "Message" m WHERE m."organizationId" = ${currentOrganizationId()} AND m."connectionId" IN (${idList})
         AND m."leadId" IS NOT NULL AND EXISTS (SELECT 1 FROM "Lead" l WHERE l.id = m."leadId")) AS "messagesOnLeads",
      (SELECT count(*)::int FROM "WebhookEvent" w WHERE w."organizationId" = ${currentOrganizationId()} AND w."connectionId" IN (${idList})) AS "webhookEvents"
  `)) as unknown as Array<{ messages: number; messagesOnLeads: number; webhookEvents: number }>;
  return { connections: ids.length, messages: row!.messages, messagesOnLeads: row!.messagesOnLeads, webhookEvents: row!.webhookEvents, held };
}

async function heldCount(executor: Executor): Promise<number> {
  const [row] = (await executor.execute(sql`
    SELECT count(*)::int AS n FROM "Connection"
    WHERE "Connection"."organizationId" = ${currentOrganizationId()} AND ${notKept()} AND ${cleanupHoldSql()}
  `)) as unknown as Array<{ n: number }>;
  return row?.n ?? 0;
}

/** What deleteNonOutreachChats would remove in the current organization, and what it would hold back. Reads only. */
export async function countNonOutreachChats(): Promise<NonOutreachChats> {
  const ids = (await db.select({ id: connections.id }).from(connections).where(deletableConnections())).map((row) => row.id);
  return measure(db, ids, await heldCount(db));
}

/**
 * Deletes the chats kept before the rule for people who are not outreach
 * contacts (except those cleanupHoldSql holds back): their "Connection" rows
 * and the "Message" rows on them, and finishes the ledger rows pointing at
 * them with a cut-down body, so a replay can never run them again. One
 * transaction; refuses when any of those messages points at a lead.
 */
export async function deleteNonOutreachChats(): Promise<NonOutreachChats> {
  return db.transaction(async (tx) => {
    const ids = (await tx
      .select({ id: connections.id })
      .from(connections)
      .where(deletableConnections())
      .for("update")).map((row) => row.id);
    const counts = await measure(tx, ids, await heldCount(tx));
    if (ids.length === 0) return counts;
    if (counts.messagesOnLeads > 0) {
      throw new Error(`Refusing to delete: ${counts.messagesOnLeads} message(s) on these connections belong to a lead`);
    }
    const idList = sql.join(ids.map((id) => sql`${id}`), sql`, `);
    await tx.execute(sql`DELETE FROM "Message" WHERE "organizationId" = ${currentOrganizationId()} AND "connectionId" IN (${idList})`);
    const events = await tx
      .select({ id: webhookEvents.id, rawBody: webhookEvents.rawBody })
      .from(webhookEvents)
      .where(and(inOrg(webhookEvents), sql`${webhookEvents.connectionId} IN (${idList})`));
    for (const event of events) {
      await tx.update(webhookEvents)
        .set(withoutContentFields(event.rawBody, "Cut down by the clean-up: not an outreach contact"))
        .where(and(inOrg(webhookEvents), eq(webhookEvents.id, event.id)));
    }
    await tx.execute(sql`DELETE FROM "Connection" WHERE "organizationId" = ${currentOrganizationId()} AND id IN (${idList})`);
    return counts;
  });
}
