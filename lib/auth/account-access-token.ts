import "server-only";

import { eq } from "drizzle-orm";
import {
  tokenPurpose,
  verifyPasswordToken,
  type PasswordTokenPurpose,
} from "@/lib/auth/password-tokens";
import { getDb } from "@/lib/pg/client";
import { users } from "@/lib/pg/schema";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";

/**
 * What the reset page shows for a link before anyone types a password: whether
 * it still works, and whether it sets a first password or replaces one. A
 * suspended account's link is reported as dead — the page then offers nothing
 * a suspended account could use.
 */
export async function inspectAccountAccessToken(
  rawToken: string,
): Promise<{ valid: false } | { valid: true; purpose: PasswordTokenPurpose }> {
  const resetDoc = await verifyPasswordToken(rawToken);
  if (!resetDoc) return { valid: false };
  const [user] = await getDb()
    .select({ status: users.status })
    .from(users)
    .where(eq(users.id, resetDoc.userId))
    .limit(1);
  if (!user || user.status === USER_ACCOUNT_STATUS.SUSPENDED) return { valid: false };
  return { valid: true, purpose: tokenPurpose(resetDoc) };
}
