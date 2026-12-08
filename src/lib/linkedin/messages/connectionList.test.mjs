import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  ALL_LEADS_FILTER,
  DEFAULT_MESSAGES_STATUS_FILTER,
  UNREPLIED_FILTER,
  parseConnectionListFilters,
} from "./connectionList.ts";
import { buildConnectionListWhere } from "./connectionList.server.ts";
import { runInOrganization } from "../../tenancy/scope.ts";

const ORG = "00000000-0000-0000-0000-00000000000a";
const render = (filters) =>
  runInOrganization(ORG, () => new PgDialect().sqlToQuery(buildConnectionListWhere(filters)));

describe("LinkedIn messages show only outreach conversations", () => {
  // The old "Connections only" tab value must keep working as a link, without listing
  // connections that have no campaign lead.
  const TABS = [undefined, ALL_LEADS_FILTER, UNREPLIED_FILTER, DEFAULT_MESSAGES_STATUS_FILTER, "connections_only"];

  it("applies the kept-conversation rule on every tab", () => {
    for (const status of TABS) {
      const { sql } = render({ status });
      assert.match(sql, /kept_lead\.id = "Connection"\."leadId"/, `linked lead, status ${status}`);
      assert.match(sql, /oc_lead\."providerId" = "Connection"\."providerId"/, `lead elsewhere, status ${status}`);
      assert.match(sql, /outreach_leads/, `campaign person, status ${status}`);
    }
  });

  it("no tab selects connections just because they have no lead", () => {
    for (const status of TABS) {
      const { sql } = render({ status });
      // The only "leadId is null" left is inside the personal-campaign exclusion.
      assert.equal((sql.match(/"Connection"\."leadId" is null/g) ?? []).length, 1, `status ${status}`);
    }
  });

  it("All lists every kept conversation, not only lead-linked rows", () => {
    const { sql } = render({ status: ALL_LEADS_FILTER });
    assert.doesNotMatch(sql, /"Connection"\."leadId" is not null/);
  });

  it("a status that is not a lead status is not compared with the lead status", () => {
    for (const status of ["connections_only", "not-a-status"]) {
      const { params } = render({ status });
      assert.ok(!params.includes(status), `status ${status} reached the query`);
    }
    assert.ok(render({ status: "REPLIED" }).params.includes("REPLIED"));
  });
});

describe("LinkedIn message filters", () => {
  it("parses the unreplied filter from the connections request", () => {
    const filters = parseConnectionListFilters(
      new URLSearchParams({ status: UNREPLIED_FILTER })
    );

    assert.equal(filters.status, UNREPLIED_FILTER);
  });

  it("defines unreplied as the latest canonical inbound message", () => {
    const where = runInOrganization("00000000-0000-0000-0000-00000000000a", () =>
      buildConnectionListWhere({ status: UNREPLIED_FILTER })
    );
    assert.ok(where);

    const { sql } = new PgDialect().sqlToQuery(where);
    assert.match(sql, /SELECT DISTINCT ON \(m\."connectionId"\)/);
    assert.match(sql, /m\."duplicateOfMessageId" IS NULL/);
    assert.match(sql, /ORDER BY m\."connectionId", m\."createdAt" DESC, m\."id" DESC/);
    assert.match(sql, /latest\."type" = 'RECEIVED'/);
  });
});
