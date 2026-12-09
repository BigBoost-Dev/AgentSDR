/**
 * Which LinkedIn conversations AgentSDR keeps.
 *
 * Unipile delivers every message and every new connection of a connected
 * LinkedIn account, the owner's personal chats included. A conversation is
 * kept (stored, listed, readable) only when the other person is an outreach
 * contact of the organization:
 *   (a) a lead on that LinkedIn account with their provider id: the webhook's
 *       own lead lookup;
 *   (b) a lead with that provider id in another LinkedIn campaign or on
 *       another sender account (PERSONAL campaigns excluded);
 *   (c) a Person whose LinkedIn URL is the sender's public identifier and who
 *       is in a LinkedIn (not PERSONAL), email, WhatsApp or calling campaign.
 * A reply from any of them goes to the CRM for their Person, which stops every
 * sequence of that person (a PERSONAL-campaign lead's never does).
 * Anyone else is personal: no Connection or Message row is written, and the
 * webhook ledger keeps only the delivery's own fields (redactedWebhookBody).
 *
 * This module is pure; the lookups and the SQL rule are in
 * outreachContact.server.ts.
 */
import { normalizeLinkedinSlug } from "@/lib/leads/identity";

/** Why a delivery was cut down; also the marker left in its ledger body. */
export const NOT_OUTREACH_CONTACT = "not an outreach contact";

/**
 * The fields a ledger row keeps of a delivery that is not kept: what identifies
 * the delivery itself, nothing about the person, the chat or the message.
 */
export const KEPT_DELIVERY_FIELDS = ["event", "account_type", "account_id", "message_id", "timestamp", "webhook_name"] as const;

type Json = Record<string, unknown>;
const asObject = (value: unknown): Json | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null;
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

export function redactedWebhookBody(body: unknown): Json {
  const source = asObject(body);
  const kept: Json = {};
  if (source) {
    for (const field of KEPT_DELIVERY_FIELDS) {
      if (source[field] !== undefined && source[field] !== null) kept[field] = source[field];
    }
  }
  return { ...kept, redacted: NOT_OUTREACH_CONTACT };
}

/**
 * The other person's LinkedIn public identifier (vanity slug) on a
 * message_received delivery: the sender's on an inbound message, the
 * matching attendee's on our own echo. Normalized like people.linkedin_url.
 */
export function counterpartPublicIdentifier(body: unknown, counterpartProviderId: string): string | null {
  const source = asObject(body);
  if (!source) return null;
  const sender = asObject(source.sender);
  if (sender && text(sender.attendee_provider_id) === counterpartProviderId) {
    const fromSender = normalizeLinkedinSlug(text(sender.attendee_public_identifier));
    if (fromSender) return fromSender;
  }
  const attendees = Array.isArray(source.attendees) ? source.attendees : [];
  for (const item of attendees) {
    const attendee = asObject(item);
    if (attendee && text(attendee.attendee_provider_id) === counterpartProviderId) {
      return normalizeLinkedinSlug(text(attendee.attendee_public_identifier));
    }
  }
  return null;
}

/** The public identifier of the person on a new_relation delivery (an accepted invitation). */
export function newRelationPublicIdentifier(body: unknown): string | null {
  const source = asObject(body);
  if (!source) return null;
  return normalizeLinkedinSlug(text(source.user_public_identifier)) ?? normalizeLinkedinSlug(text(source.user_profile_url));
}
