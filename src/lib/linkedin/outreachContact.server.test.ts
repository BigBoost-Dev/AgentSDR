import { describe, expect, test } from "bun:test";
import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { outreachContactPeopleSql, outreachIdentitySql } from "./outreachContact.server";
import { runInOrganization } from "@/lib/tenancy/scope";

const ORG = "00000000-0000-0000-0000-00000000000a";

/** Rendered SQL, the same text whatever the parameter numbers and line breaks. */
const render = (build: () => SQL): string =>
  runInOrganization(ORG, () => new PgDialect().sqlToQuery(build()).sql)
    .replace(/\$\d+/g, "$?")
    .replace(/\s+/g, " ")
    .replace(/\( /g, "(")
    .replace(/ \)/g, ")")
    .trim();

describe("the Person behind a LinkedIn reply is found by the rule that keeps the conversation", () => {
  const provider = sql`'ACoSender'`;
  const slug = sql`'sender-slug'`;

  test("the lookup returns Person ids by rule (b) and rule (c), and nothing else", () => {
    const parts = render(() => outreachContactPeopleSql(provider, slug)).split(" UNION ");
    expect(parts).toHaveLength(2);
    const [leadElsewhere, campaignPerson] = parts as [string, string];
    expect(leadElsewhere.startsWith(`SELECT oc_lead."personId" AS person_id`)).toBe(true);
    expect(leadElsewhere).toContain(`oc_lead."providerId" = 'ACoSender'`);
    expect(leadElsewhere).toContain(`oc_lead."supersededByLeadId" IS NULL`);
    expect(leadElsewhere).toContain(`oc_campaign.type <> 'PERSONAL'`);
    expect(campaignPerson.startsWith(`SELECT oc_person.id AS person_id`)).toBe(true);
    expect(campaignPerson).toContain(`oc_person.linkedin_url = 'sender-slug'`);
    for (const enrolment of ["outreach_leads", "whatsapp_campaign_leads", "call_campaign_contacts", `oc_person_campaign.type <> 'PERSONAL'`]) {
      expect(campaignPerson).toContain(enrolment);
    }
  });

  test("the rule that keeps a conversation is EXISTS over the very same two queries, so the two cannot drift", () => {
    const [leadElsewhere, campaignPerson] = render(() => outreachContactPeopleSql(provider, slug)).split(" UNION ") as [string, string];
    const identity = render(() => outreachIdentitySql(provider, slug));
    expect(identity).toContain(`EXISTS (${leadElsewhere})`);
    expect(identity).toContain(`EXISTS (${campaignPerson})`);
  });
});
