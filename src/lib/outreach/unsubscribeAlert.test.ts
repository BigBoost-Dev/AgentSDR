import { describe, expect, test } from "bun:test";
import { buildUnsubscribeAlert, unsubscribeAlertRecipients, type UnsubscribeAlertInput } from "./unsubscribeAlert";

const base: UnsubscribeAlertInput = {
  email: "Jane@Acme.com",
  name: "Jane Doe",
  company: "Acme Lending",
  campaigns: ["US lenders: email A", "US lenders: email A"],
  lastEmail: { mailbox: "arjun@bigboost.email", step: 2, sentAt: new Date("2026-12-09T14:00:00Z") },
  via: "footer_link",
  at: new Date("2026-12-10T15:30:00Z"),
  timeZone: "UTC",
  campaignsUrl: "https://outreach.example.com/outreach/campaigns",
};

describe("unsubscribe alert recipients", () => {
  test("owners and admins only, lower-cased, each once", () => {
    expect(
      unsubscribeAlertRecipients([
        { email: "Owner@Example.com", role: "owner" },
        { email: "admin@example.com", role: "member,admin" },
        { email: "member@example.com", role: "member" },
        { email: "owner@example.com", role: "admin" },
        { email: null, role: "owner" },
        { email: "norole@example.com", role: null },
      ]),
    ).toEqual(["owner@example.com", "admin@example.com"]);
  });
});

describe("unsubscribe alert", () => {
  test("names the person, how and when, what stopped, and that LinkedIn carries on", () => {
    const alert = buildUnsubscribeAlert(base);
    expect(alert.subject).toBe("Unsubscribed: Jane Doe, Acme Lending");
    expect(alert.text).toContain("Jane Doe (jane@acme.com) at Acme Lending unsubscribed on 10 Dec 2026, 15:30 UTC, using the unsubscribe link in the email footer.");
    expect(alert.text).toContain("Stopped: US lenders: email A\n");
    expect(alert.text).toContain("Last email: email 2, from arjun@bigboost.email on 9 Dec 2026");
    expect(alert.text).toContain("LinkedIn is not affected.");
    expect(alert.text).toContain("Campaigns: https://outreach.example.com/outreach/campaigns");
  });

  test("the inbox's own button reads differently from the footer link", () => {
    expect(buildUnsubscribeAlert({ ...base, via: "inbox_button" }).text).toContain("using the Unsubscribe button in their inbox.");
  });

  test("falls back to the address when the name and the history are unknown", () => {
    const alert = buildUnsubscribeAlert({ ...base, name: null, company: null, campaigns: [], lastEmail: null, campaignsUrl: null });
    expect(alert.subject).toBe("Unsubscribed: jane@acme.com");
    expect(alert.text.startsWith("jane@acme.com unsubscribed on")).toBe(true);
    expect(alert.text).not.toContain("Stopped:");
    expect(alert.text).not.toContain("Last email:");
    expect(alert.text).not.toContain("Campaigns:");
  });

  test("escapes lead data in the HTML part", () => {
    const alert = buildUnsubscribeAlert({ ...base, name: "<script>alert(1)</script>", company: "A & B" });
    expect(alert.html).not.toContain("<script>");
    expect(alert.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(alert.html).toContain("A &amp; B");
  });

  test("an unknown time zone falls back to UTC instead of throwing", () => {
    expect(buildUnsubscribeAlert({ ...base, timeZone: "Mars/Base" }).text).toContain("15:30 UTC");
  });
});
