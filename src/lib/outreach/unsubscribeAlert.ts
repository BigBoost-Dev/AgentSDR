/**
 * The email the team gets when someone unsubscribes from a campaign email:
 * who receives it and what it says. Pure, so it is tested without a database;
 * looking up the facts and sending it is unsubscribeAlert.server.ts.
 */

export type UnsubscribeVia = "footer_link" | "inbox_button";

export type UnsubscribeAlertInput = {
  email: string;
  name: string | null;
  company: string | null;
  /** Email campaigns the address was in. All of them stop. */
  campaigns: string[];
  /** The last campaign email they were sent, if any. */
  lastEmail: { mailbox: string; step: number; sentAt: Date } | null;
  via: UnsubscribeVia;
  at: Date;
  /** IANA zone the times are shown in (Settings → General). */
  timeZone: string;
  /** Link to the campaigns in the app; null when the public URL is unknown. */
  campaignsUrl: string | null;
};

export type UnsubscribeAlert = { subject: string; text: string; html: string };

const VIA: Record<UnsubscribeVia, string> = {
  footer_link: "using the unsubscribe link in the email footer",
  inbox_button: "using the Unsubscribe button in their inbox",
};

/** The workspace's owners and admins, each address once. Plain members get no alerts. */
export function unsubscribeAlertRecipients(rows: { email: string | null; role: string | null }[]): string[] {
  const recipients = new Set<string>();
  for (const row of rows) {
    const roles = (row.role ?? "").split(",").map((role) => role.trim().toLowerCase());
    const email = row.email?.trim().toLowerCase();
    if (email && (roles.includes("owner") || roles.includes("admin"))) recipients.add(email);
  }
  return [...recipients];
}

function formatDate(at: Date, timeZone: string, withTime: boolean): string {
  const options: Intl.DateTimeFormatOptions = withTime
    ? { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" }
    : { day: "numeric", month: "short", year: "numeric" };
  try {
    return new Intl.DateTimeFormat("en-GB", { ...options, timeZone }).format(at);
  } catch {
    return new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(at);
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function buildUnsubscribeAlert(input: UnsubscribeAlertInput): UnsubscribeAlert {
  const email = input.email.trim().toLowerCase();
  const name = input.name?.trim() || null;
  const company = input.company?.trim() || null;
  const campaigns = [...new Set(input.campaigns.map((campaign) => campaign.trim()).filter(Boolean))];

  const subject = `Unsubscribed: ${[name ?? email, company].filter(Boolean).join(", ")}`;
  const who = `${name ? `${name} (${email})` : email}${company ? ` at ${company}` : ""}`;
  const opening = `${who} unsubscribed on ${formatDate(input.at, input.timeZone, true)}, ${VIA[input.via]}.`;
  const facts = [
    campaigns.length ? `Stopped: ${campaigns.join("; ")}` : null,
    input.lastEmail
      ? `Last email: email ${input.lastEmail.step}, from ${input.lastEmail.mailbox} on ${formatDate(input.lastEmail.sentAt, input.timeZone, false)}`
      : null,
  ].filter((line): line is string => line !== null);
  const outcome = "They are on the do-not-email list now: no campaign will email them again. LinkedIn is not affected.";

  const text = [opening, facts.join("\n"), outcome, input.campaignsUrl ? `Campaigns: ${input.campaignsUrl}` : ""]
    .filter(Boolean)
    .join("\n\n");

  const paragraph = (content: string) => `<p style="margin:0 0 14px">${content}</p>`;
  const html =
    `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#1f2329">` +
    paragraph(escapeHtml(opening)) +
    (facts.length ? paragraph(facts.map(escapeHtml).join("<br />")) : "") +
    paragraph(escapeHtml(outcome)) +
    (input.campaignsUrl ? paragraph(`<a href="${escapeHtml(input.campaignsUrl)}">Open the campaigns</a>`) : "") +
    `</div>`;

  return { subject, text, html };
}
