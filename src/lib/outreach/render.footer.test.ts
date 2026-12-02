import { beforeAll, describe, expect, test } from "bun:test";
import { runInOrganization } from "@/lib/tenancy/scope";
import { renderEmail } from "./render";

// The sender's postal address (Settings → Email → Sending rules) goes in the
// small grey footer, one line above the unsubscribe link, never in the body.
const ORG = "00000000-0000-0000-0000-00000000000a";
const step = { subject: "Hello", body: "Hi {{firstName}},\n\nArjun" };
const lead = { email: "lead@example.com", variables: { firstName: "Sam" } };
const FOOTER = '<span style="color:#8a8a8a;font-size:12px">';

beforeAll(() => {
  process.env.UNSUBSCRIBE_SECRET = "test-secret";
});

describe("footer address", () => {
  test("sits in the small grey footer above the unsubscribe link, escaped and trimmed", () => {
    const out = runInOrganization(ORG, () =>
      renderEmail(step, lead, null, { footerAddress: "  Acme <LLC> & Co, 1 Main St, Sheridan, WY 82801  " }),
    );
    expect(out.html).toContain(`${FOOTER}Acme &lt;LLC&gt; &amp; Co, 1 Main St, Sheridan, WY 82801<br />\nDon't want to hear from us again?`);
    expect(out.body).toContain("\n---\nAcme <LLC> & Co, 1 Main St, Sheridan, WY 82801\nDon't want to hear from us again? Unsubscribe: ");
  });

  test("comes after the sign-off, not inside the message", () => {
    const out = runInOrganization(ORG, () => renderEmail(step, lead, null, { footerAddress: "Acme, 1 Main St" }));
    expect(out.html.indexOf("Acme")).toBeGreaterThan(out.html.indexOf("Arjun"));
    expect(out.html.indexOf("Acme")).toBeGreaterThan(out.html.indexOf(FOOTER));
  });

  test("no address set leaves the footer exactly as before", () => {
    const out = runInOrganization(ORG, () => renderEmail(step, lead, null));
    expect(out.html).toContain(`${FOOTER}Don't want to hear from us again?`);
    expect(out.body).toContain("\n---\nDon't want to hear from us again? Unsubscribe: ");
    const blank = runInOrganization(ORG, () => renderEmail(step, lead, null, { footerAddress: "   " }));
    expect(blank.html).toBe(out.html);
  });
});
