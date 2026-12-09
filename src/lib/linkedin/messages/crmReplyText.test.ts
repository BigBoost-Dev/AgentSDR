import { describe, expect, test } from "bun:test";
import { LINKEDIN_NO_TEXT_BODY, linkedinCrmBodyText } from "./crmReplyText";

describe("linkedinCrmBodyText", () => {
  test("a reply with text reaches the CRM as written", () => {
    expect(linkedinCrmBodyText("Yes, tell me more")).toBe("Yes, tell me more");
    expect(linkedinCrmBodyText("  Sure \n")).toBe("  Sure \n");
  });

  test("a reply with no text (an attachment or voice note) still reaches the CRM, as a marker, so it stops the sequences", () => {
    expect(linkedinCrmBodyText("")).toBe(LINKEDIN_NO_TEXT_BODY);
    expect(linkedinCrmBodyText(" \n\t ")).toBe(LINKEDIN_NO_TEXT_BODY);
    expect(LINKEDIN_NO_TEXT_BODY.trim().length).toBeGreaterThan(0);
  });
});
