import "server-only";

import crypto from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { passwordResets } from "@/lib/pg/schema";

/**
 * Password links and the tokens a texted code buys (`password_resets`): what
 * the PasswordReset model's statics did, on PostgreSQL. Only a token's sha256
 * is stored; the raw token lives in the emailed link.
 */

/**
 * What a link is for. A reset replaces a password someone forgot; an invite
 * sets the first one, for an account an admin made or a guest being asked to
 * claim theirs. The reset page words itself from this, and the two live side
 * by side: asking for a reset must not kill an invitation still in the inbox.
 */
export const PASSWORD_TOKEN_PURPOSES = ["reset", "invite"] as const;
export type PasswordTokenPurpose = (typeof PASSWORD_TOKEN_PURPOSES)[number];

/**
 * How long each kind of link works. A reset answers something the owner just
 * asked for, so an hour is plenty; an invitation waits in an inbox until
 * someone gets round to it.
 */
export const PASSWORD_TOKEN_LIFETIME_MS: Record<PasswordTokenPurpose, number> = {
  reset: 60 * 60 * 1000,
  invite: 7 * 24 * 60 * 60 * 1000,
};

/**
 * G8: how the holder proved they own the account. An emailed link proves the
 * address; a code texted to the verified number proves the number. Absent is
 * an emailed link (every token before there was a choice).
 */
export const PASSWORD_TOKEN_CHANNELS = ["email", "sms"] as const;
export type PasswordTokenChannel = (typeof PASSWORD_TOKEN_CHANNELS)[number];

/** A stored token: what a check or a spend hands back. */
export type PasswordTokenRow = typeof passwordResets.$inferSelect;

/** Only a token's hash is stored; the raw token lives in the emailed link. */
function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

/** What a stored row is for, reading a purpose-less old row as a reset. */
export function tokenPurpose(doc: { purpose?: string | null }): PasswordTokenPurpose {
  return doc.purpose === "invite" ? "invite" : "reset";
}

/**
 * Invalidates the user's earlier tokens of this purpose and issues a fresh
 * raw token, living `PASSWORD_TOKEN_LIFETIME_MS[purpose]` unless the caller
 * sets a lifetime of its own. A new link replaces the older ones of its own
 * kind only: the invitation an admin sent stays good when the account holder
 * also asks for a reset.
 */
export async function createPasswordToken(
  userId: string,
  purpose: PasswordTokenPurpose = "reset",
  options: { lifetimeMs?: number; channel?: PasswordTokenChannel } = {},
): Promise<{ token: string; resetDoc: PasswordTokenRow }> {
  const db = getDb();
  await db
    .update(passwordResets)
    .set({ used: true })
    .where(and(eq(passwordResets.userId, userId), eq(passwordResets.used, false), eq(passwordResets.purpose, purpose)));

  const rawToken = crypto.randomBytes(32).toString("hex");
  const [resetDoc] = await db
    .insert(passwordResets)
    .values({
      userId,
      token: hashToken(rawToken),
      purpose,
      ...(options.channel ? { channel: options.channel } : {}),
      expiresAt: new Date(Date.now() + (options.lifetimeMs ?? PASSWORD_TOKEN_LIFETIME_MS[purpose])),
    })
    .returning();
  return { token: rawToken, resetDoc: resetDoc! };
}

/** The unused, unexpired token matching a raw one, or null. */
export async function verifyPasswordToken(rawToken: string): Promise<PasswordTokenRow | null> {
  const [row] = await getDb()
    .select()
    .from(passwordResets)
    .where(and(eq(passwordResets.token, hashToken(rawToken)), eq(passwordResets.used, false), gt(passwordResets.expiresAt, new Date())))
    .limit(1);
  return row ?? null;
}

/**
 * Spends a raw token: marks the matching unused, unexpired token used and
 * returns it, in one statement. Checking and marking were two, so two requests
 * racing with the same link could both pass the check and both set a
 * password; here the second finds it used.
 */
export async function consumePasswordToken(rawToken: string): Promise<PasswordTokenRow | null> {
  const [row] = await getDb()
    .update(passwordResets)
    .set({ used: true })
    .where(and(eq(passwordResets.token, hashToken(rawToken)), eq(passwordResets.used, false), gt(passwordResets.expiresAt, new Date())))
    .returning();
  return row ?? null;
}

/**
 * Every link of this user's, of either kind, stops working. A password that
 * has just been set makes them all stale: an older invitation or reset still
 * sitting in an inbox would otherwise set it again.
 */
export async function invalidatePasswordTokens(userId: string): Promise<void> {
  await getDb()
    .update(passwordResets)
    .set({ used: true })
    .where(and(eq(passwordResets.userId, userId), eq(passwordResets.used, false)));
}

/** One token spent by id (a link whose email never went out). */
export async function markPasswordTokenUsed(id: string): Promise<void> {
  await getDb().update(passwordResets).set({ used: true }).where(eq(passwordResets._id, id));
}
