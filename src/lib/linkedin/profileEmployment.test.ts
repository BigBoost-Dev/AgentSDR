import { describe, expect, test } from "bun:test";
import { currentLinkedinPositions, linkedinEmploymentFill, type LinkedinPosition } from "./profileEmployment";
import type { CompanyVariableSource, PersonVariableSource } from "@/lib/leads/variables";

function person(over: Partial<PersonVariableSource> = {}): PersonVariableSource {
  return { email: null, linkedinUrl: "pat-lee", firstName: "Pat", lastName: "Lee", fullName: "Pat Lee", title: null, raw: {}, ...over };
}

function company(over: Partial<CompanyVariableSource> = {}): CompanyVariableSource {
  return { domain: "northwindcapital.example", name: "Northwind Capital", linkedinUrl: null, raw: {}, ...over };
}

// The shape seen on 3-8 Dec 2026: a side role listed above the job at the lead's company.
const sideRoleFirst = currentLinkedinPositions({
  work_experience: [
    { position: "Author", company: "Pat Lee Writes", current: true, start: "1/2021", end: null },
    { position: "Chief Executive Officer", company: "Northwind Capital", current: true, start: "3/2015", end: null },
    { position: "Analyst", company: "Old Bank", current: false, start: "1/2010", end: "2/2015" },
  ],
});

describe("currentLinkedinPositions", () => {
  test("keeps every current job in profile order and drops ended ones", () => {
    expect(sideRoleFirst).toEqual([
      { company: "Pat Lee Writes", title: "Author" },
      { company: "Northwind Capital", title: "Chief Executive Officer" },
    ]);
  });

  test("a job without the current flag counts while it has no end date", () => {
    expect(currentLinkedinPositions({
      work_experience: [
        { position: "Founder", company: "Northwind Capital", start: "2015", end: null },
        { position: "Partner", company: "Old Fund", start: "2010", end: "2014" },
        { position: "Advisor", company: "Flagged Off", current: false, end: null },
        { position: "  ", company: "No Title Inc", current: true },
        { position: "Ghost", company: " ", current: true },
        null,
        "not a job",
      ],
    })).toEqual([
      { company: "Northwind Capital", title: "Founder" },
      { company: "No Title Inc", title: null },
    ]);
  });

  test("no work experience gives no jobs", () => {
    expect(currentLinkedinPositions({})).toEqual([]);
    expect(currentLinkedinPositions(null)).toEqual([]);
    expect(currentLinkedinPositions({ work_experience: "x" })).toEqual([]);
  });
});

describe("linkedinEmploymentFill: never replace what is set", () => {
  test("keeps a set company name and title when the first current job is a side role", () => {
    expect(linkedinEmploymentFill(person({ title: "CEO" }), company(), sideRoleFirst)).toEqual({ title: null, companyName: null });
  });

  test("keeps a company name and title kept only in the imported raw data", () => {
    expect(linkedinEmploymentFill(
      person({ raw: { jobTitle: "CEO", companyName: "Northwind Capital" } }),
      null,
      sideRoleFirst,
    )).toEqual({ title: null, companyName: null });
    expect(linkedinEmploymentFill(
      person({ raw: { Title: "CEO", company: "Northwind Capital" } }),
      null,
      sideRoleFirst,
    )).toEqual({ title: null, companyName: null });
  });

  test("keeps a set title while filling an empty company name, and the reverse", () => {
    expect(linkedinEmploymentFill(person({ title: "CEO" }), company({ name: null }), sideRoleFirst))
      .toEqual({ title: null, companyName: "Northwind Capital" });
    expect(linkedinEmploymentFill(person(), company(), sideRoleFirst))
      .toEqual({ title: "Chief Executive Officer", companyName: null });
  });
});

describe("linkedinEmploymentFill: fill an empty field from the job at the lead's company", () => {
  test("fills an empty title from the job at the lead's company, not the first current job", () => {
    expect(linkedinEmploymentFill(person(), company(), sideRoleFirst).title).toBe("Chief Executive Officer");
  });

  test("fills an empty company name from the job whose company matches the domain, not the first one", () => {
    expect(linkedinEmploymentFill(person(), company({ name: null }), sideRoleFirst))
      .toEqual({ title: "Chief Executive Officer", companyName: "Northwind Capital" });
  });

  test("a work email's domain identifies the company when there is no company record", () => {
    expect(linkedinEmploymentFill(person({ email: "pat@northwindcapital.example" }), null, sideRoleFirst))
      .toEqual({ title: "Chief Executive Officer", companyName: "Northwind Capital" });
  });

  test("matches a longer LinkedIn page name of the same company, by name and by domain", () => {
    const positions: LinkedinPosition[] = [
      { company: "Sunrise Farms", title: "Board Member" },
      { company: "Northwind Capital Services - Parent Leasing Group", title: "President" },
    ];
    expect(linkedinEmploymentFill(person(), company(), positions).title).toBe("President");
    expect(linkedinEmploymentFill(person({ title: "CEO" }), company({ name: null }), positions).companyName)
      .toBe("Northwind Capital Services - Parent Leasing Group");
  });

  test("ignores legal suffixes, case, punctuation and spacing when comparing names", () => {
    const positions: LinkedinPosition[] = [
      { company: "Sunrise Farms", title: "Board Member" },
      { company: "NORTHWIND CAPITAL, LLC", title: "Owner" },
    ];
    expect(linkedinEmploymentFill(person(), company({ name: "Northwind Capital Inc." }), positions).title).toBe("Owner");
    expect(linkedinEmploymentFill(
      person(),
      company({ name: "Bright Line", domain: "brightline.example" }),
      [{ company: "Sunrise Farms", title: "Board Member" }, { company: "BrightLine", title: "COO" }],
    ).title).toBe("COO");
  });

  test("prefers the closest match when several current jobs match", () => {
    const positions: LinkedinPosition[] = [
      { company: "Northwind Capital Foundation", title: "Trustee" },
      { company: "Northwind Capital", title: "Chief Executive Officer" },
    ];
    expect(linkedinEmploymentFill(person(), company(), positions).title).toBe("Chief Executive Officer");
  });

  test("fills nothing when no current job is at the lead's company", () => {
    const sideRolesOnly: LinkedinPosition[] = [
      { company: "Pat Lee Writes", title: "Author" },
      { company: "Sunrise Farms", title: "Board Member" },
    ];
    expect(linkedinEmploymentFill(person(), company(), sideRolesOnly)).toEqual({ title: null, companyName: null });
    expect(linkedinEmploymentFill(person(), company({ name: null }), sideRolesOnly)).toEqual({ title: null, companyName: null });
  });

  test("does not match a company that only shares its first letters", () => {
    expect(linkedinEmploymentFill(
      person(),
      company({ name: "Pipe", domain: "pipe.example" }),
      [{ company: "Pipeline Partners", title: "Advisor" }],
    )).toEqual({ title: null, companyName: null });
  });

  test("with nothing known about the company, uses the only current job and never guesses between several", () => {
    const one: LinkedinPosition[] = [{ company: "Northwind Capital", title: "Chief Executive Officer" }];
    expect(linkedinEmploymentFill(person(), null, one))
      .toEqual({ title: "Chief Executive Officer", companyName: "Northwind Capital" });
    expect(linkedinEmploymentFill(person({ email: "pat@gmail.com" }), null, one))
      .toEqual({ title: "Chief Executive Officer", companyName: "Northwind Capital" });
    expect(linkedinEmploymentFill(person(), null, sideRoleFirst)).toEqual({ title: null, companyName: null });
  });

  test("a job with no title fills only the company name", () => {
    expect(linkedinEmploymentFill(person(), company({ name: null }), [{ company: "Northwind Capital", title: null }]))
      .toEqual({ title: null, companyName: "Northwind Capital" });
  });
});
