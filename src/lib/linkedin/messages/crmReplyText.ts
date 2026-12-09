/** What the CRM stores for a LinkedIn message with no text (an attachment, voice note or shared post). */
export const LINKEDIN_NO_TEXT_BODY = "(LinkedIn message with no text: an attachment, voice note or shared post)";

/**
 * The text a LinkedIn reply carries into the CRM. A message with no text is still a reply and
 * must stop the person's sequences, but the CRM refuses an empty body, so it gets a marker
 * instead; the WhatsApp bridge does the same (WHATSAPP_NO_TEXT_BODY). A reply with text is
 * passed on as written.
 */
export function linkedinCrmBodyText(text: string): string {
  return text.trim() ? text : LINKEDIN_NO_TEXT_BODY;
}
