/**
 * End-to-end check that the LinkedIn profile lookup keeps a lead's company name and title,
 * against a disposable database.
 *
 *   E2E_ALLOW=1 DATABASE_URL=postgres://postgres@127.0.0.1:55432/agentsdr_e2e DATABASE_SSL=disable \
 *     bun run --conditions=react-server scripts/e2e/linkedin-lookup-keeps-company.ts
 *
 * Runs the real `saveResolvedProfile` (the lookup's write: enrichPersonById, upsertCompany and the
 * Lead update) with profiles shaped like the ones seen on 3-8 Dec 2026, where a side role sits
 * above the job at the lead's company as a current job, and with a LinkedIn handle changed since
 * the import (the lookup that failed on 4 Dec). Unipile is never called. Prints PASS or FAIL per
 * check and exits non-zero when any fails.
 *
 * It refuses to run unless E2E_ALLOW=1 is set AND DATABASE_URL points at localhost: it writes
 * fixture data and must never touch a production database.
 */
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";

if (process.env.E2E_ALLOW !== "1") {
  console.error("Refusing to run: set E2E_ALLOW=1 to confirm DATABASE_URL is a disposable, non-production database.");
  process.exit(1);
}
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")) {
  console.error("Refusing to run: DATABASE_URL must point at a local, disposable database.");
  process.exit(1);
}

const { db } = await import("@/lib/db");
const { organizations } = await import("@/lib/auth/schema");
const { companies, people } = await import("@/lib/leads/schema");
const { leads } = await import("@/lib/linkedin/schema");
const { currentOrganizationId, runInOrganization } = await import("@/lib/tenancy/scope");
const { personVariables, variableValue } = await import("@/lib/leads/variables");
const { mapLinkedinProfile } = await import("@/services/unipile.service");
const { saveResolvedProfile } = await import("@/functions/resolveProfiles");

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

// ── Fixtures (made-up companies; each run uses its own organization) ─────
async function newCompany(domain: string, name: string | null) {
  const [row] = await db.insert(companies).values({
    organizationId: currentOrganizationId(), domain, name, source: "linkedin-lookup-e2e",
  }).returning();
  assert(row);
  return row;
}

type PersonFixture = {
  email: string | null;
  /** The stored LinkedIn handle; defaults to `<label>-<token>`, null for a provisional Person. */
  linkedinUrl?: string | null;
  title?: string | null;
  companyId?: string | null;
  raw?: Record<string, unknown>;
};

async function newPerson(label: string, person: PersonFixture) {
  const [row] = await db.insert(people).values({
    organizationId: currentOrganizationId(),
    email: person.email,
    linkedinUrl: person.linkedinUrl === undefined ? `${label}-${token}` : person.linkedinUrl,
    fullName: `${label} fixture`,
    title: person.title ?? null,
    companyId: person.companyId ?? null,
    raw: person.raw ?? {},
    source: "linkedin-lookup-e2e",
  }).returning();
  assert(row);
  return row;
}

/** A Person and a campaign Lead waiting for the lookup, which searches with `sourceSlug` (default `<label>-<token>`). */
async function newLead(label: string, person: PersonFixture, sourceSlug = `${label}-${token}`) {
  const personRow = await newPerson(label, person);
  const [leadRow] = await db.insert(leads).values({
    organizationId: currentOrganizationId(),
    personId: personRow.id,
    sourceLinkedinIdentifier: sourceSlug,
    status: "PENDING",
    updatedAt: new Date(),
  }).returning();
  assert(leadRow);
  return { slug: sourceSlug, personId: personRow.id, leadId: leadRow.id };
}

/** A Unipile profile as the lookup receives it; `slug` is the handle LinkedIn returns. */
function profile(slug: string, jobs: { position: string; company: string; current: boolean }[], email?: string) {
  return mapLinkedinProfile({
    provider_id: `ACoA-${slug}`,
    public_identifier: slug,
    first_name: "Pat",
    last_name: "Lee",
    headline: "Lender, author, farmer",
    ...(email ? { contact_info: { emails: [email] } } : {}),
    work_experience: jobs.map((job) => ({ ...job, start: null, end: job.current ? null : "2015" })),
  });
}

/** Runs the lookup's write for one lead, from the same joined row resolveProfiles selects. */
async function resolve(leadId: string, returnedSlug: string, jobs: Parameters<typeof profile>[1], email?: string) {
  const [row] = await db
    .select({ lead: leads, person: people, company: companies })
    .from(leads)
    .innerJoin(people, eq(leads.personId, people.id))
    .leftJoin(companies, eq(people.companyId, companies.id))
    .where(eq(leads.id, leadId))
    .limit(1);
  assert(row, "pending lead exists");
  await saveResolvedProfile({ ...row.lead, person: row.person, company: row.company }, profile(returnedSlug, jobs, email), returnedSlug);
}

async function personRow(id: string) {
  const [row] = await db.select().from(people).where(eq(people.id, id)).limit(1);
  assert(row, "person exists");
  return row;
}

async function leadRow(id: string) {
  const [row] = await db.select().from(leads).where(eq(leads.id, id)).limit(1);
  assert(row, "lead exists");
  return row;
}

/** What the templates render for the person now. */
async function rendered(personId: string) {
  const [row] = await db.select({ person: people, company: companies }).from(people)
    .leftJoin(companies, eq(people.companyId, companies.id))
    .where(eq(people.id, personId)).limit(1);
  assert(row, "person exists");
  const variables = personVariables(row.person, row.company);
  return {
    person: row.person,
    company: row.company,
    companyName: variableValue(variables, "companyName"),
    title: variableValue(variables, "title"),
    jobTitle: variableValue(variables, "jobTitle"),
  };
}

async function companyName(id: string) {
  const [row] = await db.select({ name: companies.name }).from(companies).where(eq(companies.id, id)).limit(1);
  return row?.name ?? null;
}

const SIDE_ROLE = { position: "Author", company: "Pat Lee Writes", current: true };
const BOARD_SEAT = { position: "Board Member", company: "Sunrise Farms", current: true };

// ── The checks ───────────────────────────────────────────────────────────
async function main() {
  const northwind = await newCompany("northwindcapital.example", "Northwind Capital");
  const harbor = await newCompany("harborlending.example", null);

  const a = await newLead("named", { email: `pat-${token}@northwindcapital.example`, title: "Chief Executive Officer", companyId: northwind.id });
  const b = await newLead("unnamed", { email: `sam-${token}@harborlending.example`, companyId: harbor.id });
  const c = await newLead("no-company", { email: `alex-${token}@northwindcapital.example` });
  const d = await newLead("raw-only", { email: `jo-${token}@gmail.com`, raw: { companyName: "Harbor Lending", jobTitle: "Founder" } });

  await resolve(a.leadId, a.slug, [SIDE_ROLE, { position: "CEO", company: "Northwind Capital Services - Parent Leasing Group", current: true }]);
  await resolve(b.leadId, b.slug, [BOARD_SEAT, { position: "Managing Director", company: "Harbor Lending", current: true }, { position: "Analyst", company: "Old Bank", current: false }]);
  await resolve(c.leadId, c.slug, [{ position: "VP Sales", company: "Northwind Capital Services - Parent Leasing Group", current: true }]);
  await resolve(d.leadId, d.slug, [BOARD_SEAT, { position: "Founder", company: "Harbor Lending", current: true }]);

  await check("a named company keeps its name when the first current job is a side role", async () => {
    assert.equal(await companyName(northwind.id), "Northwind Capital");
    assert.equal((await rendered(a.personId)).companyName, "Northwind Capital");
  });

  await check("a set title stays when the first current job is a side role", async () => {
    const now = await rendered(a.personId);
    assert.equal(now.person.title, "Chief Executive Officer");
    assert.equal(now.title, "Chief Executive Officer");
    assert.equal(now.person.companyId, northwind.id);
  });

  await check("the lead is still resolved (provider id, public slug, source identifier cleared)", async () => {
    const [lead] = await db.select().from(leads).where(eq(leads.id, a.leadId)).limit(1);
    assert(lead);
    assert.equal(lead.providerId, `ACoA-${a.slug}`);
    assert.equal(lead.linkedinUrl, a.slug);
    assert.equal(lead.sourceLinkedinIdentifier, null);
    assert.equal(lead.resolveRetryCount, 0);
  });

  await check("an unnamed company is named after the job at the lead's company, not the first current job", async () => {
    assert.equal(await companyName(harbor.id), "Harbor Lending");
    assert.equal((await rendered(b.personId)).companyName, "Harbor Lending");
  });

  await check("an empty title is filled from the job at the lead's company, not the first current job", async () => {
    const now = await rendered(b.personId);
    assert.equal(now.person.title, "Managing Director");
    assert.equal(now.person.companyId, harbor.id);
  });

  await check("a lead with no company record, linked by its work email, does not rename the company another lead named", async () => {
    assert.equal(await companyName(northwind.id), "Northwind Capital");
    const now = await rendered(c.personId);
    assert.equal(now.person.companyId, northwind.id);
    assert.equal(now.companyName, "Northwind Capital");
    assert.equal(now.person.title, "VP Sales");
  });

  await check("a company name and title kept only in the imported raw data stay", async () => {
    const now = await rendered(d.personId);
    assert.equal(now.companyName, "Harbor Lending");
    assert.equal(now.jobTitle, "Founder");
    assert.equal(now.person.title, null);
    assert.equal(now.person.companyId, null);
    assert.equal(now.person.raw?.company, undefined);
  });

  // A LinkedIn handle changed since the import (failed on 4 Dec): the lookup searches with the old
  // handle, LinkedIn redirects it, and Unipile returns the new one.
  const riverbank = [{ position: "Owner", company: "Riverbank Funding", current: true }];
  const renamed = await newLead("riley", { email: `riley-${token}@riverbankfunding.example`, title: "Owner", linkedinUrl: `riley-old-${token}` }, `riley-old-${token}`);
  const jordan = await newPerson("jordan", { email: `jordan-${token}@riverbankfunding.example`, title: "CFO", linkedinUrl: `jordan-old-${token}` });
  const provisional = await newLead("provisional", { email: null, linkedinUrl: null }, `jordan-old-${token}`);
  const mismatch = await newLead("casey", { email: `casey-${token}@riverbankfunding.example`, linkedinUrl: `casey-stored-${token}` }, `casey-imported-${token}`);

  await check("a changed LinkedIn handle replaces the old one on the lead's own person, and the lead resolves", async () => {
    await resolve(renamed.leadId, `riley-new-${token}`, riverbank);
    const person = await personRow(renamed.personId);
    assert.equal(person.linkedinUrl, `riley-new-${token}`);
    assert.equal(person.email, `riley-${token}@riverbankfunding.example`);
    const lead = await leadRow(renamed.leadId);
    assert.equal(lead.personId, renamed.personId);
    assert.equal(lead.linkedinUrl, `riley-new-${token}`);
    assert.equal(lead.sourceLinkedinIdentifier, null);
  });

  await check("a changed handle on another person found by the profile's email is replaced there, and the lead moves to that person", async () => {
    await resolve(provisional.leadId, `jordan-new-${token}`, [{ position: "Chief Financial Officer", company: "Riverbank Funding", current: true }], `jordan-${token}@riverbankfunding.example`);
    const person = await personRow(jordan.id);
    assert.equal(person.linkedinUrl, `jordan-new-${token}`);
    assert.equal(person.email, `jordan-${token}@riverbankfunding.example`);
    assert.equal(person.title, "CFO");
    const lead = await leadRow(provisional.leadId);
    assert.equal(lead.personId, jordan.id);
    assert.equal(lead.sourceLinkedinIdentifier, null);
  });

  await check("a person holding a handle other than the one searched with still fails, and nothing is written", async () => {
    await assert.rejects(resolve(mismatch.leadId, `casey-imported-${token}`, riverbank), /different LinkedIn profile/);
    assert.equal((await personRow(mismatch.personId)).linkedinUrl, `casey-stored-${token}`);
    const lead = await leadRow(mismatch.leadId);
    assert.equal(lead.sourceLinkedinIdentifier, `casey-imported-${token}`);
    assert.equal(lead.providerId, null);
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  return failed;
}

const [org] = await db.insert(organizations).values({ name: `LinkedIn lookup e2e ${token}`, slug: `linkedin-lookup-e2e-${token}` }).returning();
assert(org);
await runInOrganization(org.id, main).then(
  (failures) => process.exit(failures > 0 ? 1 : 0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
