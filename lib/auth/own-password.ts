import { getActivePasswordPolicy, getAuthContext } from "@/lib/auth/auth";
import { getCredentialAccount, upsertCredentialPassword } from "@/lib/auth/auth-credentials";
import {
  checkPasswordPolicyDetailed,
  type PasswordPolicy,
  type PasswordProblem,
} from "@/lib/auth/password-policy";
import { passwordContextFor } from "@/lib/auth/password-context";
import { notifyPasswordChanged } from "@/lib/auth/password-changed-notice";
import { isRecentSignIn, RECENT_SIGN_IN_MESSAGE } from "@/lib/auth/recent-sign-in";
import { revokeOtherSessions } from "@/lib/auth/session-revocation";
import { audit, type AuditContext } from "@/lib/audit";

/**
 * A signed-in user's own password: checking it, and changing it.
 *
 * The account page (`/api/user/change-password`) and the shopper app
 * (`POST /me/password`) both run `changeOwnPassword`, so the admin's password
 * policy, the current-password check and "sign out every other device" hold
 * the same on both. Each caller words a refusal in its own errors.
 */

/** Why a password change was refused, and the field it is about. */
export type PasswordChangeRefusal =
  | { reason: "SAME_PASSWORD"; field: "newPassword"; message: string }
  | {
      reason: "PASSWORD_POLICY";
      field: "newPassword";
      message: string;
      /** The rules in force, for a caller that words the refusal itself. */
      policy: PasswordPolicy;
      /** Which rule it broke, as a code a page can translate (G5). */
      problem: PasswordProblem;
    }
  | { reason: "CURRENT_PASSWORD_REQUIRED"; field: "currentPassword"; message: string }
  | { reason: "CURRENT_PASSWORD_INCORRECT"; field: "currentPassword"; message: string }
  | { reason: "RECENT_SIGN_IN_REQUIRED"; field: null; message: string };

type PasswordChangeResult =
  | { ok: true; mode: "changed" | "set" }
  | { ok: false; refusal: PasswordChangeRefusal };

/**
 * The hash a password is checked against: Better Auth's credential account.
 * (On MongoDB an account imported from before Better Auth could still carry
 * a bcrypt hash on the user document; the `users` table has no such column,
 * so every password is the credential account's.)
 */
async function readPasswordHash(userId: string): Promise<{ hash: string } | null> {
  const credentialHash = (await getCredentialAccount(userId))?.password;
  return credentialHash ? { hash: credentialHash } : null;
}

async function matches(stored: { hash: string }, password: string): Promise<boolean> {
  const ctx = await getAuthContext();
  return ctx.password.verify({ hash: stored.hash, password });
}

/**
 * Changes the password, or sets a first one, and signs every other device
 * out; the session making the change stays signed in.
 *
 * An account without a password gets one only on a recent sign-in, or a
 * stolen session could give itself a way back in.
 */
export async function changeOwnPassword(input: {
  userId: string;
  /** The session making the change: it is the one kept signed in. */
  sessionId: string;
  signedInAt: Date | string | undefined;
  currentPassword?: string;
  newPassword: string;
  /**
   * Who is changing it, for the Activity Log: the web route's request, or the
   * shopper app's origin. Everyone's password change is logged, a shopper's
   * included.
   */
  auditContext?: AuditContext;
}): Promise<PasswordChangeResult> {
  const { userId, sessionId, signedInAt, currentPassword, newPassword } = input;

  if (currentPassword && currentPassword === newPassword) {
    return {
      ok: false,
      refusal: {
        reason: "SAME_PASSWORD",
        field: "newPassword",
        message: "New password must be different from current password",
      },
    };
  }

  const policy = await getActivePasswordPolicy();
  const policyProblem = checkPasswordPolicyDetailed(newPassword, policy, await passwordContextFor({ userId }));
  if (policyProblem) {
    return {
      ok: false,
      refusal: {
        reason: "PASSWORD_POLICY",
        field: "newPassword",
        message: policyProblem.message,
        policy,
        problem: policyProblem,
      },
    };
  }

  const stored = await readPasswordHash(userId);

  if (!stored && !isRecentSignIn(signedInAt)) {
    return {
      ok: false,
      refusal: {
        reason: "RECENT_SIGN_IN_REQUIRED",
        field: null,
        message: RECENT_SIGN_IN_MESSAGE,
      },
    };
  }
  if (stored) {
    if (!currentPassword) {
      return {
        ok: false,
        refusal: {
          reason: "CURRENT_PASSWORD_REQUIRED",
          field: "currentPassword",
          message: "Current password is required",
        },
      };
    }
    if (!(await matches(stored, currentPassword))) {
      return {
        ok: false,
        refusal: {
          reason: "CURRENT_PASSWORD_INCORRECT",
          field: "currentPassword",
          message: "Current password is incorrect",
        },
      };
    }
  }

  await upsertCredentialPassword(userId, newPassword);
  const signedOut = await revokeOtherSessions(userId, sessionId);

  const mode = stored ? "changed" : "set";
  await audit(input.auditContext ?? { userId }, {
    action: "PASSWORD_CHANGE",
    resource: "user",
    resourceId: userId,
    resourceName: input.auditContext?.userEmail,
    changes: {
      summary:
        mode === "set"
          ? "Set a password on an account that had none."
          : `Changed their own password${
              signedOut > 0
                ? `, signing out ${signedOut} other device${signedOut === 1 ? "" : "s"}`
                : ""
            }.`,
    },
    metadata: { mode },
  });
  // A first password too: a session that was taken over could add one.
  notifyPasswordChanged({ userId, kind: mode, source: input.auditContext });

  return { ok: true, mode };
}
