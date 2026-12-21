import { and, eq } from "drizzle-orm";
import { getAuthContext } from "@/lib/auth/auth";
import { invalidatePasswordTokens } from "@/lib/auth/password-tokens";
import { getDb } from "@/lib/pg/client";
import { authAccounts } from "@/lib/pg/schema";

/** The account's email-and-password sign-in (Better Auth's credential account), or null without one. */
export async function getCredentialAccount(userId: string): Promise<{ _id?: string; password?: string } | null> {
  const [account] = await getDb()
    .select({ id: authAccounts.id, password: authAccounts.password })
    .from(authAccounts)
    .where(and(eq(authAccounts.userId, userId), eq(authAccounts.providerId, "credential")))
    .limit(1);
  if (!account) return null;
  return { _id: account.id, ...(account.password !== null ? { password: account.password } : {}) };
}

/**
 * Sets the account's password — the one place a reset link, the account page
 * and the shopper app all write it.
 *
 * Every emailed link of the user's stops working once it is set: an older
 * invitation or reset still in the inbox would otherwise set it again, and
 * whoever saw that email would hold a way into the account.
 */
export async function upsertCredentialPassword(userId: string, newPassword: string): Promise<void> {
  const ctx = await getAuthContext();
  const passwordHash = await ctx.password.hash(newPassword);

  const existing = await getCredentialAccount(userId);
  if (existing?._id) {
    await getDb()
      .update(authAccounts)
      .set({ password: passwordHash, updatedAt: new Date() })
      .where(eq(authAccounts.id, existing._id));
  } else {
    await ctx.internalAdapter.linkAccount({
      userId,
      providerId: "credential",
      accountId: userId,
      password: passwordHash,
    });
  }

  await invalidatePasswordTokens(userId);
}
