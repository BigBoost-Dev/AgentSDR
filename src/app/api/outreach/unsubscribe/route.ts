import { after, NextRequest, NextResponse } from "next/server";
import { verifyUnsubscribeToken } from "@/lib/outreach/unsubscribeToken";
import { suppressEmailOutreachEverywhere, suppressEmailOutreachWithOutcome } from "@/lib/outreach/suppression";
import { sendUnsubscribeAlert } from "@/lib/outreach/unsubscribeAlert.server";
import type { UnsubscribeVia } from "@/lib/outreach/unsubscribeAlert";
import { runInOrganization } from "@/lib/tenancy/scope";

// POST /api/outreach/unsubscribe — { token } — public, no auth (see proxy.ts).
// Token is a stateless signed email (see lib/outreach/unsubscribeToken.ts),
// so this endpoint can only ever suppress the one address it was issued for.
// A v2 token carries the organization that mailed it and the scope is opened
// from that; a legacy token names none, so the address is suppressed in every
// organization whose outreach leads contain it.
//
// The first time an address is suppressed, the organization's owners and
// admins get an email about it (lib/outreach/unsubscribeAlert.server.ts). It
// is sent after the response, so the opt-out never waits on Gmail or fails
// with it; a repeat click sends nothing.
export async function POST(req: NextRequest) {
  // Two callers with different shapes:
  //  - the /unsubscribe page posts JSON { token }
  //  - RFC 8058 one-click (Gmail/Outlook's native Unsubscribe button) posts
  //    "List-Unsubscribe=One-Click" as form data with the token in the query
  //    string, so fall back to ?token= when the body has none.
  let token = new URL(req.url).searchParams.get("token") ?? undefined;
  const via: UnsubscribeVia = token ? "inbox_button" : "footer_link";
  if (!token) {
    try {
      const body = (await req.json()) as { token?: string };
      token = body.token;
    } catch {
      token = undefined;
    }
  }
  if (!token) {
    return NextResponse.json({ error: "token is required" }, { status: 400 });
  }

  const result = verifyUnsubscribeToken(token);
  if (!result.ok) {
    return NextResponse.json({ error: "invalid or expired unsubscribe link" }, { status: 400 });
  }

  const note = via === "inbox_button" ? "Unsubscribe button in the inbox (one-click)" : "Unsubscribe link in the email footer";
  if (result.organizationId) {
    const { newlySuppressed } = await runInOrganization(result.organizationId, () =>
      suppressEmailOutreachWithOutcome(result.email, "unsubscribed", note),
    );
    if (newlySuppressed) alertAfterResponse(result.organizationId, result.email, via);
  } else {
    for (const outcome of await suppressEmailOutreachEverywhere(result.email, "unsubscribed", note)) {
      if (outcome.newlySuppressed) alertAfterResponse(outcome.organizationId, result.email, via);
    }
  }

  return NextResponse.json({ ok: true, email: result.email });
}

function alertAfterResponse(organizationId: string, email: string, via: UnsubscribeVia) {
  const at = new Date();
  after(async () => {
    try {
      const outcome = await runInOrganization(organizationId, () => sendUnsubscribeAlert(email, via, at));
      if (outcome !== "sent") console.warn(`[unsubscribe] alert not sent for organization ${organizationId}: ${outcome}`);
    } catch (error) {
      console.error(`[unsubscribe] alert failed for organization ${organizationId}:`, error);
    }
  });
}
