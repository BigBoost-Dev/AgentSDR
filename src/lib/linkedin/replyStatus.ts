import type { LeadStatus } from "./schema";

/**
 * What the message-received webhook does with a message from a lead of that LinkedIn
 * account (not our own echo), by the lead's status:
 *
 * - "acceptance_or_reply": REQUEST_SENT, handled apart by the webhook. Our own echo there is
 *   the acceptance signal; anything else is a reply.
 * - "reply": saved on the lead and sent to the CRM, which stops every sequence of the person;
 *   the lead becomes REPLIED. CONNECTED is here: a lead whose accepted connection waits out the
 *   campaign's acceptance delay. WITHDRAWN too: we cancelled the invitation, so a message from
 *   that person is a real reply (they wrote to us anyway). PENDING too: they wrote before our
 *   invitation went out, and none should go out now. A thread already REPLIED keeps recording.
 * - "reply_keep_status": FAILED and CANCELLED. Saved on the lead and sent to the CRM like any
 *   reply, but the lead keeps its status, as the CRM step leaves these two alone as well.
 *
 * Every status has an entry, so a new status fails the type check until it is decided here.
 * (A partial list once let PENDING, FAILED and CANCELLED messages fall through the webhook:
 * neither saved nor sent to the CRM, so the person's email kept going.)
 */
export type LinkedinInboundOutcome = "acceptance_or_reply" | "reply" | "reply_keep_status";

const INBOUND_OUTCOME: Readonly<Record<LeadStatus, LinkedinInboundOutcome>> = {
  PENDING: "reply",
  REQUEST_SENT: "acceptance_or_reply",
  CONNECTED: "reply",
  ACCEPT_MESSAGE_SENT: "reply",
  FOLLOW_UP_1_SENT: "reply",
  FOLLOW_UP_2_SENT: "reply",
  FOLLOW_UP_3_SENT: "reply",
  COMPLETED: "reply",
  REPLIED: "reply",
  WITHDRAWN: "reply",
  FAILED: "reply_keep_status",
  CANCELLED: "reply_keep_status",
};

export const linkedinInboundOutcome = (status: LeadStatus): LinkedinInboundOutcome => INBOUND_OUTCOME[status];

/**
 * Statuses a lead can be in while one of our invitation notes to the person may still open the
 * chat. PENDING too: a lead added again (a new lead, not invited yet) after an earlier lead's
 * invitation went out.
 */
const ECHO_STATUSES: ReadonlySet<LeadStatus> = new Set<LeadStatus>([
  "ACCEPT_MESSAGE_SENT",
  "CONNECTED",
  "WITHDRAWN",
  "FAILED",
  "CANCELLED",
  "PENDING",
]);

/**
 * The invitation note can arrive again as an inbound message after the connection was
 * accepted; that echo is not a reply. It can land while the lead is CONNECTED (acceptance
 * delay running) as well as after the acceptance message went out. It can also land on a
 * WITHDRAWN lead: an accept that raced our withdrawal opens the chat with our invitation note.
 * And on a lead that ended FAILED or CANCELLED after the invitation went out (follow-ups that
 * kept failing, a do-not-contact block), or on a PENDING lead added again, whose messages now
 * count as replies too.
 * `renderedInvitation` is the campaign's invitation template with the lead's merge fields filled in.
 */
export const isLateInvitationEcho = (status: LeadStatus, renderedInvitation: string | null | undefined, messageText: string): boolean =>
  ECHO_STATUSES.has(status) &&
  Boolean(renderedInvitation) &&
  messageText.trim() === (renderedInvitation as string).trim();
