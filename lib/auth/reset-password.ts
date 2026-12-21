import "server-only";

import type { NextRequest } from "next/server";
import { and, eq, ne } from "drizzle-orm";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import { audit, createAuditContext } from "@/lib/audit";
import { upsertCredentialPassword } from "@/lib/auth/auth-credentials";
import { auditRoleOfAuthUser } from "@/lib/auth/auth-audit";
import { notifyPasswordChanged } from "@/lib/auth/password-changed-notice";
import { revokeAllSessions } from "@/lib/auth/session-revocation";
import { resetRateLimit } from "@/lib/rate-limit";
import { consumePasswordToken, tokenPurpose } from "@/lib/auth/password-tokens";
import { getDb } from "@/lib/pg/client";
import { users } from "@/lib/pg/schema";

/** How a reset with a link or a texted code's token ended; the route words each one. */
export type PasswordResetOutcome = "reset" | "invalid_token" | "user_not_found" | "suspended";

/**
 * A new password from a reset link, an invitation, or the token a texted code
 * bought (G8). The password has already passed the store's rules; this spends
 * the token, sets the password, signs the account out everywhere and audits it.
 */
export async function resetPasswordWithToken(params: {
  token: string;
  password: string;
  request: NextRequest;
}): Promise<PasswordResetOutcome> {
  const { token, password, request } = params;

  // Spent here, before the password is set, so a second request racing
  // with the same link finds nothing to spend. A reset that fails after
  // this needs a new link, which is the safe way round.
  const resetDoc = await consumePasswordToken(token);

  if (!resetDoc) return "invalid_token";

  const [user] = await getDb()
    .select({
      email: users.email,
      name: users.name,
      isOwner: users.isOwner,
      status: users.status,
      // G8: the recovery number, whose request limit a reset by text clears.
      phoneVerified: users.phoneVerified,
    })
    .from(users)
    .where(eq(users.id, resetDoc.userId))
    .limit(1);

  if (!user) return "user_not_found";

  // A suspended account gets no way back in through an emailed link, one
  // sent before the suspension included. The link is spent either way.
  if (user.status === USER_ACCOUNT_STATUS.SUSPENDED) return "suspended";

  // Also spends every other link of this user's, of either kind.
  await upsertCredentialPassword(resetDoc.userId, password);

  const userId = resetDoc.userId;
  // G8: a code texted to the verified number proved the number, not the
  // address; an emailed link proved the address.
  const bySms = resetDoc.channel === "sms";
  await getDb()
    .update(users)
    .set(bySms ? { phoneVerifiedAt: new Date() } : { emailVerified: true })
    .where(bySms ? eq(users.id, userId) : and(eq(users.id, userId), ne(users.emailVerified, true)))
    .catch((error) => console.error("Could not record what the reset proved:", error));

  // Sign the account out everywhere: whoever had it before the reset —
  // someone who took over a session, say — must not keep it.
  try {
    await revokeAllSessions(userId);
  } catch (sessionError) {
    console.warn("Could not clear sessions:", sessionError);
  }

  // Reset rate limit for this user's email
  if (user.email) {
    await resetRateLimit(`forgot-password:${user.email}`);
    await resetRateLimit(`login:${user.email}`);
  }
  if (bySms && user.phoneVerified) await resetRateLimit(`forgot-password-phone:${user.phoneVerified}`);

  // The actor is the account's holder: holding the emailed link is what
  // proved it.
  await audit(
    {
      ...createAuditContext(request),
      userId,
      userEmail: user.email,
      userRole: auditRoleOfAuthUser(user),
    },
    {
      action: "PASSWORD_RESET",
      resource: "user",
      resourceId: userId,
      resourceName: user.email,
      changes: {
        summary:
          tokenPurpose(resetDoc) === "invite"
            ? "Set their password from an account invitation, and was signed out everywhere."
            : bySms
              ? "Reset their password with a code texted to their verified number, and was signed out everywhere."
              : "Reset their password from an emailed link, and was signed out everywhere.",
      },
      metadata: { channel: bySms ? "sms" : "email" },
    },
  );

  // Not for a first password from an invitation: they chose it just now.
  if (tokenPurpose(resetDoc) !== "invite") notifyPasswordChanged({ userId, kind: "reset", source: { request } });

  return "reset";
}
