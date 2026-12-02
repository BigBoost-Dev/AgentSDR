import type { Metadata } from "next";
import UnsubscribeClient from "@/components/outreach/UnsubscribeClient";
import { unsubscribeSenderName } from "@/lib/outreach/unsubscribeSender";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<{ token?: string }> };

// A recipient lands here from a campaign email, so the page names the sender
// that mailed them (the organization in the signed token), never this app.
export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const { token } = await searchParams;
  const sender = await unsubscribeSenderName(token);
  return { title: sender ? `Unsubscribe from ${sender}` : "Unsubscribe" };
}

export default async function UnsubscribePage({ searchParams }: Props) {
  const { token } = await searchParams;
  const sender = await unsubscribeSenderName(token);

  return (
    <div className="min-h-screen flex items-center justify-center bg-bg-weak-50 px-4">
      <div className="w-full max-w-sm bg-bg-white-0 border border-stroke-soft-200 rounded-2xl shadow-sm p-8">
        <UnsubscribeClient token={token ?? null} sender={sender} />
      </div>
    </div>
  );
}
