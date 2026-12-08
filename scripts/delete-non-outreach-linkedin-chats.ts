/**
 * Deletes the LinkedIn chats AgentSDR stored, before the outreach-only rule,
 * for people who are not outreach contacts (src/lib/linkedin/outreachContact.ts):
 * their "Connection" rows, the "Message" rows on them, and the person's details
 * in webhook ledger rows that point at them (those rows stay, cut down).
 *
 * Dry run by default: prints counts only, never names or text. --apply deletes,
 * in one transaction, and refuses if any of those messages belongs to a lead.
 *
 *   ORGANIZATION_ID=<id> bun run --conditions=react-server scripts/delete-non-outreach-linkedin-chats.ts [--apply]
 *
 * Without ORGANIZATION_ID it uses the initial organization (scripts/lib/organization.ts).
 */
import { runScriptInOrganization } from "./lib/organization";

const apply = process.argv.includes("--apply");

async function main() {
  const { countNonOutreachChats, deleteNonOutreachChats } = await import("@/lib/linkedin/outreachContact.server");
  const before = await countNonOutreachChats();
  console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", found: before }));
  if (!apply) {
    console.log("Dry run: nothing deleted. Re-run with --apply to delete.");
    return;
  }
  const deleted = await deleteNonOutreachChats();
  console.log(JSON.stringify({ deleted }));
  console.log(JSON.stringify({ left: await countNonOutreachChats() }));
}

await runScriptInOrganization(main).then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
