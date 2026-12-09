# Plan: the LinkedIn profile lookup keeps a lead's company name and title

- Track: Sales Automation, lender outbound (vault `Sales-Automation`)
- Status: built and committed on the branch, tested on a copy on the VPS; not pushed or deployed (both need VJ's OK)
- Changed LinkedIn handle (AR Capital) added to this fix: VJ, 8 Dec 2026 ("Yes, fix it here")
- Branch: `fix/linkedin-lookup-keeps-company` (worktree `../agentsdr-wt/fix-linkedin-lookup-keeps-company`), cut from `feat/lender-flow` at dad3892, the commit live on the VPS. PR: -

## Problem
`resolveProfiles` (src/functions/resolveProfiles.ts) looks up each new LinkedIn lead on Unipile and writes the profile onto the lead's Person:
1. `title: profile.currentTitle ?? profile.headline` replaces the Person's title.
2. `company: { domain, name: profile.currentCompanyName ?? lead.company.name }` goes to `upsertCompany`, which sets `name = incoming ?? existing`, so the shared company record is renamed. A lead without a company record gets the LinkedIn name in `raw.company` / `raw.companyName` instead, replacing the imported one.
3. `currentTitle` and `currentCompanyName` come from `mapLinkedinProfile`: the first job with `current: true`, else the first job. LinkedIn lists side roles (a personal business, a board seat, a book) as current jobs too, often above the main one.

Every channel renders `{{companyName}}`, `{{company}}`, `{{title}}` and `{{jobTitle}}` from those records (`personVariables` in src/lib/leads/variables.ts), so the approved copy changed after the lookup. Seen 3 to 8 Dec 2026 on 6 of 29 US lender leads: three companies were renamed after the contact's side role (a writing business, a farm board seat) with that role as the title, and three after a longer LinkedIn page name of the same lender. Four emails went out with the LinkedIn name. The stored profile (`people.raw.work_experience`) still lists the lender job as current in every case. The names were put back by hand on 8 Dec; every future batch hits the same code.

## The rule
- Never replace a company name or a title that is already set. "Set" means what the templates render today: the typed column (`people.title`, `companies.name`) or the value kept from the import in the Person's raw data (`title` / `jobTitle`, `companyName` / `company`).
- Fill an empty one only from a current job at the lead's own company. A job is current when Unipile marks it `current`, or has no end date when the flag is missing. It belongs to the lead's company when:
  - by name: the words match after dropping legal suffixes (Inc, LLC, Ltd, Corp and similar), or one name is the start of the other word for word ("Oakmont Capital" and "Oakmont Capital Services"), or they match with spaces removed ("QualiFi" and "Quali Fi");
  - by domain: the domain's name equals the job's company with spaces removed, word for word from the start (`mobilizationfunding.com` and "Mobilization Funding", `torro.com` and "Torro Funding Group"). The domain is the company record's, else the work email's.
  When several current jobs match, the closest match wins, then the order on the profile.
- When nothing is known about the lead's company (no name, no domain, no work email), the profile's only current job is used; with several current jobs nothing is filled, since there is no way to tell the main one.
- The LinkedIn headline is no longer used as a job title.

## Design
- `src/lib/linkedin/profileEmployment.ts` (new, pure): `currentLinkedinPositions(profile)` reads the current jobs from the raw Unipile profile; `linkedinEmploymentFill(person, company, positions)` returns the title and company name to fill, each `null` when it must stay as it is. It reads "set" through `personVariables`, so it sees exactly what the templates render.
- `src/services/unipile.service.ts`: `LinkedInProfile` drops `currentTitle` and `currentCompanyName` (the first-current-job pick that caused this) and carries `currentPositions` instead.
- `src/functions/resolveProfiles.ts`: the write for one lead moves into `saveResolvedProfile(lead, profile, publicIdentifier)` (same code, so the end-to-end check can run it without calling Unipile). It passes a title only to fill an empty one, passes no company at all when there is nothing to fill (the Person keeps its company link), and passes `keepTitleAndCompanyName`.
- `src/lib/leads/records.ts`: new optional `LeadMutationContext.keepTitleAndCompanyName`. With it, `upsertCompany` keeps an existing company name, and `enrichPersonById` (and `upsertPerson`, which it calls when the profile belongs to another existing Person) keeps an existing title, company link, and title or company name kept in raw, filling only empty ones. This guards the shared company record when a lead without one is linked through a work email to a company another lead already named, a Person the lookup merges into, and a Person edited between the lookup's read and its write. Imports and every other caller leave the option unset and behave as before.
- No schema change, no migration, no data change.

## Tests that prove it (written first, failing before the fix)
- Unit (`src/lib/linkedin/profileEmployment.test.ts`): current jobs are read in profile order; a set company name and title stay when the first current job is a side role; values kept only in the raw import stay too; an empty title is filled from the job at the lead's company, not the first current job; an empty company name is filled from the job whose company matches the domain; a longer LinkedIn page name of the same company matches; no match fills nothing; nothing known plus one current job fills from it, two fill nothing; "Pipe" does not match "Pipeline Partners".
- `src/services/unipile.service.test.mjs`: the mapping exposes every current job in profile order instead of the first one.
- End to end on a disposable Postgres (`scripts/e2e/linkedin-lookup-keeps-company.ts`, refuses a non-local DATABASE_URL), running the real `saveResolvedProfile` with profiles shaped like the six seen in December: a named company and a set title survive a side role listed first; an unnamed company and an empty title are filled from the matching job; a lead with no company record, linked through its work email, does not rename the company another lead named; the lead is still resolved (provider id saved, source identifier cleared). A mutation run with the old pick restored must fail.
- Repo verify on the VPS copy: `bun test` (pass and fail counts against the unchanged branch, since the suite always ends with the Better Auth "Invalid URL" error), `tsc --noEmit`, `eslint`.

## Risks
- A lead imported without a company or title, whose LinkedIn company name differs from its domain and whose profile has several current jobs, now keeps the field empty where it used to get the first job. Imports are checked for empty merge fields before loading (check_lead_import.py), so the outreach batches are not affected.
- Matching by name prefix can pair two different companies that start with the same words ("Summit Funding" and "Summit Funding Partners"). It only matters when the field is empty, and only fills it.

## Rollback
Revert the commit and redeploy. No migration and no data change.

## Also fixed: a changed LinkedIn handle (AR Capital, failed 4 Dec)
- What happened: "This email address already belongs to a person with a different LinkedIn profile". The contact changed their LinkedIn handle after the list was pulled. The Person carries the old handle from the import, the lookup searches with that same old handle, LinkedIn redirects it and Unipile returns the new one. `enrichPersonById` then compares the Person's stored old handle with the new one and `assertCompatiblePersonIdentities` throws, so the lead is retried three times and marked FAILED (email carries on; LinkedIn never starts).
- The rule: a Person whose stored LinkedIn handle is exactly the one the lookup searched with is the same member under an old handle, so the handle Unipile returns replaces it. Every other mismatch still fails as before: a Person holding any other handle, a different email address, or a new handle that already belongs to another Person ("merge them before continuing"). Sales Navigator, Recruiter and member-id lookups carry no public handle to compare, so they never take this path.
- Design: new optional `LeadMutationContext.lookedUpLinkedinSlug`; `enrichPersonById` (both of its identity checks) and `upsertPerson` (the Person the lookup merges into) set aside a stored handle equal to it before `assertCompatiblePersonIdentities`, then write the new one as before. `saveResolvedProfile` passes `publicSlugFromSourceIdentifier(lead.sourceLinkedinIdentifier)`. Nothing else sets it.
- Tests: end to end on the disposable Postgres: a changed handle on the lead's own Person is replaced and the lead resolves; a changed handle on another Person found by the profile's email is replaced there and the lead moves to that Person; a Person holding a handle other than the one searched with still fails with the same error. A mutation run without `lookedUpLinkedinSlug` must fail the first two.
- After a deploy, AR Capital's lead is still FAILED in the database: it resolves only once it is requeued (status back to PENDING, retry count reset), a production data change that needs VJ's OK.

## Not fixed: an emoji in the profile link (FundThrough, failed 4 Dec)
- FundThrough, HTTP 422: the profile slug contains an emoji. `linkedinLookupIdentifier` decodes the slug and the Unipile SDK puts it into the request path as is (`users/<identifier>`); Unipile answers 422. Not fixable without a live lookup to test against (each one is a profile view on Arjun's account). Workaround: look the member up by their LinkedIn member id (ACoA...) instead of the vanity slug. The contact is LinkedIn only (Canada), so until then they get no outreach at all.

## Results (8 Dec 2026, on a copy of the branch on the VPS, `/root/agentsdr-lookup-fix`, never the live app)
- `bun test` with the new tests on the unchanged code: 1,382 pass, 3 fail, the 3 being the new and changed tests (the mapping had no `currentPositions`, the module did not exist yet). With the fix: 1,400 pass, 0 fail (1,383 existing tests plus 17 new). Both runs end with the suite's known environment error ("Invalid URL" from Better Auth, or Next's AsyncLocalStorage), so the exit code is 1 on both.
- `tsc --noEmit`: exit 0 (a first full check needs a 4 GB heap; 2.5 GB ran out of memory). `eslint`: exit 0.
- End to end on a throwaway Postgres: 7 of 7 pass. Mutation runs on the same script: the code before the fix (first current job, no guard) gives 1 pass, 6 fail; the new pick without `keepTitleAndCompanyName` gives 5 pass, 2 fail (a lead with no company record, linked through its work email, renamed the company another lead had named).
- Changed handle, same copy: the new tests on the code without it fail (the unit file cannot find `identityBeforeLookup`; end to end 8 pass, 2 fail with exactly the 4 Dec error, "This email address already belongs to a person with a different LinkedIn profile"). With it: `bun test` 1,405 pass, 0 fail (1,400 plus 5; the same one "Invalid URL" environment error), `tsc --noEmit` exit 0, `eslint` exit 0, end to end 10 of 10. Mutation runs: without `lookedUpLinkedinSlug` 8 pass, 2 fail (exactly the two handle cases); without `keepTitleAndCompanyName` 7 pass, 3 fail (the shared company renamed, and the title of a Person the lookup merges into replaced); the code before the whole fix 3 pass, 7 fail.

## Follow-ups (not in this fix)
- The lookup still replaces first and last names from LinkedIn (`replaceNames`), on purpose, to replace placeholder names. A LinkedIn name carrying letters after it (", CFA") or an emoji would flow into `{{firstName}}` the same way. Not seen in this batch (to verify).
