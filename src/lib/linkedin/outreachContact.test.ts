import { describe, expect, test } from "bun:test";
import {
  NOT_OUTREACH_CONTACT,
  counterpartPublicIdentifier,
  newRelationPublicIdentifier,
  redactedWebhookBody,
} from "./outreachContact";

// Synthetic Unipile deliveries with the fields a live message_received / new_relation carries.
const MESSAGE = {
  account_id: "acc-1",
  account_type: "LINKEDIN",
  account_info: { type: "LINKEDIN", feature: "classic", user_id: "ACoOwner" },
  event: "message_received",
  event_type: "message_received",
  webhook_name: "AgentSDR messages",
  timestamp: "2026-12-08T10:00:00.000Z",
  message_id: "msg-1",
  provider_message_id: "pmsg-1",
  chat_id: "chat-1",
  provider_chat_id: "pchat-1",
  message: "Dinner on Friday?",
  message_type: "MESSAGE",
  subject: null,
  is_sender: false,
  is_group: false,
  sender: {
    attendee_id: "att-1",
    attendee_name: "Priya Friend",
    attendee_provider_id: "ACoFriend",
    attendee_public_identifier: "Priya-Friend",
    attendee_profile_url: "https://www.linkedin.com/in/ACoFriend",
    attendee_is_self: false,
    attendee_specifics: { occupation: "Designer at Studio" },
  },
  attendees: [
    { attendee_name: "Priya Friend", attendee_provider_id: "ACoFriend", attendee_public_identifier: "Priya-Friend" },
    { attendee_name: "Arjun Owner", attendee_provider_id: "ACoOwner", attendee_public_identifier: "arjun-owner" },
  ],
  attachments: [],
  quoted: null,
  reply_to: null,
  folder: ["INBOX"],
};

const ACCEPT = {
  account_id: "acc-1",
  account_type: "LINKEDIN",
  event: "new_relation",
  webhook_name: "AgentSDR connections",
  timestamp: "2026-12-08T10:00:00.000Z",
  user_full_name: "Priya Friend",
  user_provider_id: "ACoFriend",
  user_public_identifier: "Priya-Friend",
  user_profile_url: "https://www.linkedin.com/in/Priya-Friend/",
  user_picture_url: "https://media.licdn.com/priya.jpg",
};

describe("redactedWebhookBody", () => {
  test("keeps only the fields that identify the delivery", () => {
    expect(redactedWebhookBody(MESSAGE)).toEqual({
      event: "message_received",
      account_type: "LINKEDIN",
      account_id: "acc-1",
      message_id: "msg-1",
      timestamp: "2026-12-08T10:00:00.000Z",
      webhook_name: "AgentSDR messages",
      redacted: NOT_OUTREACH_CONTACT,
    });
  });

  test("nothing about the person, the chat or the message survives", () => {
    const kept = JSON.stringify(redactedWebhookBody(MESSAGE));
    for (const detail of ["Dinner", "Priya", "ACoFriend", "ACoOwner", "Arjun", "chat-1", "pchat-1", "pmsg-1", "Designer", "att-1"]) {
      expect(kept).not.toContain(detail);
    }
  });

  test("an accepted invitation keeps no name, profile or picture", () => {
    const kept = JSON.stringify(redactedWebhookBody(ACCEPT));
    for (const detail of ["Priya", "ACoFriend", "licdn", "linkedin.com"]) expect(kept).not.toContain(detail);
    expect(redactedWebhookBody(ACCEPT)).toMatchObject({ event: "new_relation", account_id: "acc-1" });
  });

  test("a body that is not an object becomes only the marker", () => {
    expect(redactedWebhookBody(null)).toEqual({ redacted: NOT_OUTREACH_CONTACT });
    expect(redactedWebhookBody("text")).toEqual({ redacted: NOT_OUTREACH_CONTACT });
  });
});

describe("counterpartPublicIdentifier", () => {
  test("an inbound message: the sender's public identifier, normalized", () => {
    expect(counterpartPublicIdentifier(MESSAGE, "ACoFriend")).toBe("priya-friend");
  });

  test("our own echo: the attendee who is the other person", () => {
    const echo = {
      ...MESSAGE,
      is_sender: true,
      sender: { ...MESSAGE.sender, attendee_name: "Arjun Owner", attendee_provider_id: "ACoOwner", attendee_public_identifier: "arjun-owner" },
    };
    expect(counterpartPublicIdentifier(echo, "ACoFriend")).toBe("priya-friend");
  });

  test("no identifier for that person: null", () => {
    expect(counterpartPublicIdentifier({ ...MESSAGE, sender: { attendee_provider_id: "ACoFriend" }, attendees: [] }, "ACoFriend")).toBeNull();
    expect(counterpartPublicIdentifier(MESSAGE, "ACoSomeoneElse")).toBeNull();
    expect(counterpartPublicIdentifier(null, "ACoFriend")).toBeNull();
  });
});

describe("newRelationPublicIdentifier", () => {
  test("from user_public_identifier", () => {
    expect(newRelationPublicIdentifier(ACCEPT)).toBe("priya-friend");
  });

  test("falls back to the profile URL", () => {
    expect(newRelationPublicIdentifier({ ...ACCEPT, user_public_identifier: undefined })).toBe("priya-friend");
  });

  test("none: null", () => {
    expect(newRelationPublicIdentifier({ event: "new_relation" })).toBeNull();
  });
});
