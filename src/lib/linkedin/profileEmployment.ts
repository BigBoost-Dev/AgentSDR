/**
 * Which job on a looked-up LinkedIn profile belongs to the lead, and what the
 * profile lookup may fill in from it. Pure; no database.
 *
 * A profile often lists several current jobs (a side business, a board seat, a
 * book), and the first one is not necessarily the job at the company we are
 * writing to. The company name and title feed approved copy through
 * {{companyName}} and {{title}}, so the lookup never replaces one that is
 * already set, and fills an empty one only from the current job at the lead's
 * own company.
 */
import { inferCompanyDomainFromEmail, normalizeCompanyDomain } from "@/lib/leads/identity";
import { personVariables, variableValue, type CompanyVariableSource, type PersonVariableSource } from "@/lib/leads/variables";

export type LinkedinPosition = { company: string; title: string | null };

export type LinkedinEmploymentFill = {
  /** A title to write onto an empty one; null leaves the title as it is. */
  title: string | null;
  /** A company name to write onto an empty one; null leaves the company as it is. */
  companyName: string | null;
};

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * The current jobs on a raw Unipile profile, in profile order. A job is current
 * when Unipile marks it so, or has no end date when the flag is missing.
 */
export function currentLinkedinPositions(profile: unknown): LinkedinPosition[] {
  const work = profile && typeof profile === "object" ? (profile as { work_experience?: unknown }).work_experience : null;
  if (!Array.isArray(work)) return [];
  const positions: LinkedinPosition[] = [];
  for (const item of work) {
    if (!item || typeof item !== "object") continue;
    const job = item as Record<string, unknown>;
    const current = typeof job.current === "boolean" ? job.current : !job.end;
    const company = text(job.company);
    if (current && company) positions.push({ company, title: text(job.position) });
  }
  return positions;
}

const LEGAL_WORDS = new Set(["inc", "incorporated", "llc", "llp", "lp", "ltd", "limited", "corp", "corporation", "co", "company", "plc", "pllc"]);
const GENERIC_DOMAIN_LABELS = new Set(["www", "co", "com", "net", "org", "gov", "edu", "ac"]);

/** Lower-case words of a company name, without accents, punctuation, legal suffixes or a leading "the". */
function companyWords(name: string): string[] {
  const words = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .split(/[^a-z0-9]+/)
    .filter((word) => word && !LEGAL_WORDS.has(word));
  return words[0] === "the" ? words.slice(1) : words;
}

/** The name part of a domain: "mobilizationfunding" for go.mobilization-funding.com, "acme" for acme.co.uk. */
function domainName(domain: string): string | null {
  const labels = (normalizeCompanyDomain(domain) ?? "").split(".").filter(Boolean).slice(0, -1);
  while (labels.length > 1 && GENERIC_DOMAIN_LABELS.has(labels[labels.length - 1])) labels.pop();
  return labels.at(-1)?.replace(/-/g, "") || null;
}

/** 2 = the same company, 1 = one name is the start of the other word for word, 0 = no match. */
function nameMatch(leadCompany: string | null, jobCompany: string): number {
  if (!leadCompany) return 0;
  const lead = companyWords(leadCompany);
  const job = companyWords(jobCompany);
  if (!lead.length || !job.length) return 0;
  if (lead.join("") === job.join("")) return 2;
  const shared = Math.min(lead.length, job.length);
  return lead.slice(0, shared).every((word, index) => word === job[index]) ? 1 : 0;
}

/** 2 = the domain spells the whole company name, 1 = it spells its first words, 0 = no match. */
function domainMatch(domain: string | null, jobCompany: string): number {
  const name = domain ? domainName(domain) : null;
  if (!name) return 0;
  const words = companyWords(jobCompany);
  let spelled = "";
  for (const [index, word] of words.entries()) {
    spelled += word;
    if (spelled === name) return index === words.length - 1 ? 2 : 1;
    if (spelled.length >= name.length) break;
  }
  return 0;
}

/**
 * The current job at the lead's company: the closest match by name or domain,
 * then profile order. With nothing known about the company, the only current
 * job, since several leave no way to tell the main one.
 */
function positionAtCompany(positions: readonly LinkedinPosition[], known: { name: string | null; domain: string | null }) {
  if (!known.name && !known.domain) return positions.length === 1 ? positions[0] : null;
  let best: { position: LinkedinPosition; score: number } | null = null;
  for (const position of positions) {
    const score = Math.max(nameMatch(known.name, position.company), domainMatch(known.domain, position.company));
    if (score > 0 && (!best || score > best.score)) best = { position, score };
  }
  return best?.position ?? null;
}

/**
 * What the LinkedIn lookup may write onto the lead: a title or company name only
 * where the templates render none today (the typed column, or the value kept
 * from the import in the person's raw data), taken from the current job at the
 * lead's own company, matched by the company's name or domain (else the work
 * email's domain).
 */
export function linkedinEmploymentFill(
  person: PersonVariableSource,
  company: CompanyVariableSource | null,
  positions: readonly LinkedinPosition[],
): LinkedinEmploymentFill {
  const variables = personVariables(person, company);
  const rendered = (key: string) => variableValue(variables, key)?.trim() || null;
  const title = rendered("title") ?? rendered("jobTitle");
  const companyName = rendered("companyName") ?? rendered("company");
  if (title && companyName) return { title: null, companyName: null };
  const position = positionAtCompany(positions, {
    name: companyName,
    domain: company?.domain ?? inferCompanyDomainFromEmail(person.email),
  });
  return {
    title: title ? null : position?.title ?? null,
    companyName: companyName ? null : position?.company ?? null,
  };
}
