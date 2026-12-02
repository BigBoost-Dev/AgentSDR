import "server-only";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { members, users } from "@/lib/auth/schema";
import { companies, people } from "@/lib/leads/schema";
import { channelRules } from "@/lib/channels/rules.server";
import { publicAppUrl } from "@/lib/http/publicAppUrl";
import { currentOrganizationId, inOrg } from "@/lib/tenancy/scope";
import { sendEmail } from "./gmail";
import { leadsInOrg } from "./orgScope";
import { mailboxes, outreachCampaigns, outreachEmails, outreachLeads } from "./schema";
import { buildUnsubscribeAlert, unsubscribeAlertRecipients, type UnsubscribeVia } from "./unsubscribeAlert";

export type UnsubscribeAlertOutcome = "sent" | "no_recipients" | "no_mailbox";

/**
 * Emails the organization's owners and admins that `email` just unsubscribed.
 * Runs in the organization's scope after the unsubscribe is saved, so a
 * failure here never undoes or delays the opt-out itself.
 *
 * Sent through Gmail from the mailbox that last emailed the person (else the
 * organization's first mailbox): the platform mailer (src/lib/auth/email.ts)
 * only writes to the log until Resend is configured, which would make the
 * alert silent.
 */
export async function sendUnsubscribeAlert(email: string, via: UnsubscribeVia, at: Date): Promise<UnsubscribeAlertOutcome> {
  const normalized = email.trim().toLowerCase();

  const team = await db
    .select({ email: users.email, role: members.role })
    .from(members)
    .innerJoin(users, eq(members.userId, users.id))
    .where(eq(members.organizationId, currentOrganizationId()));
  const to = unsubscribeAlertRecipients(team);
  if (to.length === 0) return "no_recipients";

  const enrollments = await db
    .select({
      leadId: outreachLeads.id,
      campaign: outreachCampaigns.name,
      fullName: people.fullName,
      firstName: people.firstName,
      lastName: people.lastName,
      company: companies.name,
    })
    .from(outreachLeads)
    .innerJoin(people, eq(outreachLeads.personId, people.id))
    .innerJoin(outreachCampaigns, eq(outreachLeads.campaignId, outreachCampaigns.id))
    .leftJoin(companies, eq(people.companyId, companies.id))
    .where(and(leadsInOrg(), inOrg(people), eq(people.email, normalized)))
    .orderBy(asc(outreachLeads.createdAt));

  const leadIds = enrollments.map((row) => row.leadId);
  const [last] = leadIds.length
    ? await db
        .select({ mailbox: mailboxes.emailAddress, step: outreachEmails.stepNumber, sentAt: outreachEmails.sentAt })
        .from(outreachEmails)
        .innerJoin(mailboxes, eq(outreachEmails.mailboxId, mailboxes.id))
        .where(and(inArray(outreachEmails.leadId, leadIds), eq(outreachEmails.status, "sent"), inOrg(mailboxes)))
        .orderBy(desc(outreachEmails.sentAt))
        .limit(1)
    : [];

  const from =
    last?.mailbox ??
    (await db.select({ emailAddress: mailboxes.emailAddress }).from(mailboxes).where(inOrg(mailboxes)).orderBy(asc(mailboxes.createdAt)).limit(1))[0]
      ?.emailAddress;
  if (!from) return "no_mailbox";

  const person = enrollments[0];
  const name = person ? person.fullName?.trim() || [person.firstName, person.lastName].filter(Boolean).join(" ").trim() || null : null;
  const { timeZone } = await channelRules("general");
  const appUrl = publicAppUrl();

  const alert = buildUnsubscribeAlert({
    email: normalized,
    name,
    company: enrollments.find((row) => row.company)?.company ?? null,
    campaigns: enrollments.map((row) => row.campaign),
    lastEmail: last?.sentAt ? { mailbox: last.mailbox, step: last.step, sentAt: last.sentAt } : null,
    via,
    at,
    timeZone,
    campaignsUrl: appUrl ? `${appUrl}/outreach/campaigns` : null,
  });

  await sendEmail({ from, fromName: "Unsubscribe alert", to, subject: alert.subject, text: alert.text, html: alert.html });
  return "sent";
}
