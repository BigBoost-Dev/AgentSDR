import "server-only";
import { cache } from "react";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { organizations } from "@/lib/auth/schema";
import { verifyUnsubscribeToken } from "./unsubscribeToken";

/**
 * The sender name the public unsubscribe page shows (e.g. "BigBoost AI"): the
 * organization a valid v2 token was issued by. Null for a missing, forged or
 * legacy token, and the page then says "this sender". Cached per request,
 * because the page and its <title> both ask.
 */
export const unsubscribeSenderName = cache(async (token: string | null | undefined): Promise<string | null> => {
  if (!token) return null;
  const result = verifyUnsubscribeToken(token);
  if (!result.ok || !result.organizationId) return null;
  const [organization] = await db
    .select({ name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, result.organizationId))
    .limit(1);
  return organization?.name.trim() || null;
});
