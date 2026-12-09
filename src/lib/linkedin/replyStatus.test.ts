import { describe, expect, test } from "bun:test";
import { leadStatusEnum, type LeadStatus } from "./schema";
import { isLateInvitationEcho, linkedinInboundOutcome, type LinkedinInboundOutcome } from "./replyStatus";

describe("linkedinInboundOutcome", () => {
  test("REQUEST_SENT is handled apart: our own echo there is the acceptance, anything else a reply", () => {
    expect(linkedinInboundOutcome("REQUEST_SENT")).toBe("acceptance_or_reply");
  });

  test("a reply from a CONNECTED lead (acceptance delay running) counts, so it stops the sequence", () => {
    expect(linkedinInboundOutcome("CONNECTED")).toBe("reply");
  });

  test("a message from a lead whose invitation we withdrew is a real reply", () => {
    expect(linkedinInboundOutcome("WITHDRAWN")).toBe("reply");
  });

  test("every post-acceptance status counts, and a thread already REPLIED keeps recording", () => {
    for (const status of ["ACCEPT_MESSAGE_SENT", "FOLLOW_UP_1_SENT", "FOLLOW_UP_2_SENT", "FOLLOW_UP_3_SENT", "COMPLETED", "REPLIED"] as const) {
      expect(linkedinInboundOutcome(status)).toBe("reply");
    }
  });

  test("a lead not invited yet who writes first is a reply: it becomes REPLIED, so no invitation goes out", () => {
    expect(linkedinInboundOutcome("PENDING")).toBe("reply");
  });

  test("a FAILED or CANCELLED lead's message is no longer dropped: kept, sent to the CRM, status left as it is", () => {
    expect(linkedinInboundOutcome("FAILED")).toBe("reply_keep_status");
    expect(linkedinInboundOutcome("CANCELLED")).toBe("reply_keep_status");
  });

  test("every status in the enum has an outcome (a new status must be decided here)", () => {
    const expected: Record<LeadStatus, LinkedinInboundOutcome> = {
      PENDING: "reply",
      REQUEST_SENT: "acceptance_or_reply",
      CONNECTED: "reply",
      ACCEPT_MESSAGE_SENT: "reply",
      FOLLOW_UP_1_SENT: "reply",
      FOLLOW_UP_2_SENT: "reply",
      FOLLOW_UP_3_SENT: "reply",
      COMPLETED: "reply",
      REPLIED: "reply",
      FAILED: "reply_keep_status",
      CANCELLED: "reply_keep_status",
      WITHDRAWN: "reply",
    };
    for (const status of leadStatusEnum.enumValues) {
      expect(linkedinInboundOutcome(status)).toBe(expected[status]);
    }
  });
});

describe("isLateInvitationEcho", () => {
  const note = "Hi Pat, would love to connect";

  test("the invitation note arriving after the accept is an echo, in ACCEPT_MESSAGE_SENT and in CONNECTED (acceptance delay running)", () => {
    expect(isLateInvitationEcho("ACCEPT_MESSAGE_SENT", note, `  ${note} `)).toBe(true);
    expect(isLateInvitationEcho("CONNECTED", note, note)).toBe(true);
  });

  test("the invitation note delivered into the chat of a WITHDRAWN lead (accept raced the withdrawal) is an echo, not a reply", () => {
    expect(isLateInvitationEcho("WITHDRAWN", note, note)).toBe(true);
    expect(isLateInvitationEcho("WITHDRAWN", note, "Sure, tell me more")).toBe(false);
  });

  test("a lead that failed or was cancelled after the invitation went out: the note arriving is an echo, a real message is not", () => {
    expect(isLateInvitationEcho("FAILED", note, note)).toBe(true);
    expect(isLateInvitationEcho("CANCELLED", note, ` ${note}`)).toBe(true);
    expect(isLateInvitationEcho("FAILED", note, "Happy to chat")).toBe(false);
  });

  test("a PENDING lead added again after an earlier lead's invitation went out: the old note arriving is an echo", () => {
    expect(isLateInvitationEcho("PENDING", note, note)).toBe(true);
    expect(isLateInvitationEcho("PENDING", note, "Hi, saw your profile")).toBe(false);
  });

  test("a different message is a reply, and so is anything in other statuses or with no invitation text", () => {
    expect(isLateInvitationEcho("CONNECTED", note, "Sure, tell me more")).toBe(false);
    expect(isLateInvitationEcho("FOLLOW_UP_1_SENT", note, note)).toBe(false);
    expect(isLateInvitationEcho("CONNECTED", null, note)).toBe(false);
    expect(isLateInvitationEcho("CONNECTED", "", "")).toBe(false);
  });
});
