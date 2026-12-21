/**
 * Server-side enforcement of the admin's password rules.
 *
 * Admin -> Settings -> Security exposes minimum length plus uppercase,
 * lowercase, number and special-character requirements. Better Auth only
 * understands the length, so without this module the complexity switches were
 * stored, rendered as enabled, and enforced nowhere — a merchant could turn
 * them all on and still have `password123` accepted.
 *
 * On top of the admin's switches, and always on: no password from the common
 * list (`common-passwords.ts`), none that is the user's own name, email or
 * the store name, and no trivial pattern (aaaaaaaa, 12345678, qwertyui).
 *
 * Every password entry point runs `checkPasswordPolicy`: change-password
 * (intercepted in the Better Auth catch-all route), the custom
 * reset-password route, the account page's `/api/user/change-password`, the
 * staff create path and the install wizard's owner.
 *
 * Server-only through the list it imports. Browser code imports the limits
 * and rule helpers from `password-rules.ts`, which this module re-exports.
 */

import { ValidationError } from "@/lib/api/errors";
import { isCommonPassword } from "@/lib/auth/common-passwords";
import {
  checkPasswordRules,
  foldForComparison,
  stripEdgeNoise,
  unLeet,
  type PasswordContext,
  type PasswordPolicy,
  type PasswordProblem,
} from "@/lib/auth/password-rules";

export {
  DEFAULT_PASSWORD_POLICY,
  MAX_ALLOWED_PASSWORD_LENGTH,
  MIN_ALLOWED_PASSWORD_LENGTH,
  describePasswordPolicy,
  normalizePasswordPolicy,
  type PasswordContext,
  type PasswordPolicy,
  type PasswordProblem,
  type PasswordProblemCode,
} from "@/lib/auth/password-rules";

/**
 * On the common list, compared case-insensitively — as typed, or with a
 * year or symbols at either end (Password2024!), or with look-alike swaps
 * (p@ssw0rd).
 */
export function isCommonPasswordLike(password: string): boolean {
  const folded = foldForComparison(password);
  if (isCommonPassword(folded)) return true;
  const trimmed = stripEdgeNoise(folded);
  // Swapped before trimming too, or the 5 of "5uperman" goes as edge noise.
  return [trimmed, ...unLeet(trimmed), ...unLeet(folded).map(stripEdgeNoise)].some(
    (candidate) => /\p{L}/u.test(candidate) && isCommonPassword(candidate),
  );
}

/**
 * Why the password is refused, as a stable code (with `params` for the
 * numbers) plus the English message; null when it passes.
 */
export function checkPasswordPolicyDetailed(
  password: string,
  policy: PasswordPolicy,
  context?: PasswordContext,
): PasswordProblem | null {
  const ruleProblem = checkPasswordRules(password, policy, context);
  if (ruleProblem) return ruleProblem;
  if (isCommonPasswordLike(password)) {
    return {
      code: "COMMON",
      message: "Password is too common. Choose one that is harder to guess.",
    };
  }
  return null;
}

/**
 * The refusal for a route that answers through `handleApiError`: the English
 * message where it always was (under `field`, or `_error`), plus the code and
 * its numbers in `details.passwordProblem`, so the page says it in its own
 * language (G5). Read on the client by `passwordProblemOf`.
 */
export function passwordProblemError(problem: PasswordProblem, field?: string): ValidationError {
  const error = new ValidationError(field ? { [field]: [problem.message] } : problem.message);
  error.details = {
    passwordProblem: { code: problem.code, ...(problem.params ? { params: problem.params } : {}) },
  };
  return error;
}

/** Human-readable reason the password was rejected, or null when it passes. */
export function checkPasswordPolicy(
  password: string,
  policy: PasswordPolicy,
  context?: PasswordContext,
): string | null {
  return checkPasswordPolicyDetailed(password, policy, context)?.message ?? null;
}
