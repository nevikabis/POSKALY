"use client";

import { useTranslations } from "next-intl";
import { Check } from "@/components/icons/i/check";
import { Circle } from "@/components/icons/i/circle";

import { PasswordStrengthMeter } from "@/components/auth/password-strength-meter";
import { describeApiError } from "@/lib/api/client";
import {
  passwordRuleStatus,
  type PasswordPolicy,
  type PasswordProblemCode,
} from "@/lib/auth/password-rules";
import { cn } from "@/lib/utils";

/**
 * G5: the store's password rules beside a new-password field, ticked off as
 * the person types, plus the rules that are always on. Without it the reset
 * page asked for 8 characters and then refused a password for a rule it
 * never showed.
 */
export function PasswordRulesList({
  policy,
  password,
  userInputs,
}: {
  policy: PasswordPolicy;
  password: string;
  /** Email, name, store name: a password made of them scores low on the meter (G2). */
  userInputs?: ReadonlyArray<string | null | undefined>;
}) {
  const t = useTranslations();
  const rows = passwordRuleStatus(password, policy);

  return (
    <div className="space-y-1.5 text-sm" data-testid="password-rules">
      <PasswordStrengthMeter password={password} userInputs={userInputs} />
      <ul className="space-y-1">
        {rows.map((row) => (
          <li
            key={row.key}
            data-met={row.met}
            className={cn("flex items-center gap-2", row.met ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground")}
          >
            {row.met ? <Check aria-hidden className="h-3.5 w-3.5" /> : <Circle aria-hidden className="h-3.5 w-3.5" />}
            <span>
              {t(`auth.passwordRules.${row.key}`, row.min !== undefined ? { min: row.min } : undefined)}
            </span>
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground text-xs">{t("auth.passwordRules.alwaysOn")}</p>
    </div>
  );
}

type PasswordProblemRef = { code: PasswordProblemCode; params?: { min?: number; max?: number } };

/**
 * The policy code in a refusal, wherever the route put it: at the top of the
 * reset route's answer, in `details.passwordProblem` of a `ValidationError`
 * answer (change-password, staff create, install) or of the `ApiClientError`
 * built from one, or a `PasswordProblem` from `checkPasswordRules` itself.
 */
export function passwordProblemOf(source: unknown): PasswordProblemRef | null {
  if (!source || typeof source !== "object") return null;
  const candidates = [source, (source as { details?: { passwordProblem?: unknown } }).details?.passwordProblem];
  for (const candidate of candidates) {
    const code = (candidate as { code?: unknown } | undefined)?.code;
    if (typeof code === "string" && PASSWORD_PROBLEM_CODES.has(code as PasswordProblemCode)) {
      return { code: code as PasswordProblemCode, params: (candidate as PasswordProblemRef).params };
    }
  }
  return null;
}

/**
 * A refusal of a password in the page's language when its code is known;
 * otherwise the server's own sentence (an `ApiClientError`'s field message
 * first), else `fallback`.
 */
export function usePasswordProblemMessage() {
  const t = useTranslations();
  return (result: unknown, fallback: string) => {
    const problem = passwordProblemOf(result);
    if (problem) {
      return t(`auth.passwordProblems.${problem.code}`, { min: problem.params?.min ?? 0, max: problem.params?.max ?? 0 });
    }
    if (result instanceof Error) return describeApiError(result, fallback);
    const message = (result as { message?: unknown } | null)?.message;
    return typeof message === "string" && message ? message : fallback;
  };
}

const PASSWORD_PROBLEM_CODES = new Set<PasswordProblemCode>([
  "REQUIRED",
  "TOO_SHORT",
  "TOO_LONG",
  "NEED_UPPERCASE",
  "NEED_LOWERCASE",
  "NEED_NUMBER",
  "NEED_SPECIAL",
  "TRIVIAL_PATTERN",
  "CONTAINS_PERSONAL_INFO",
  "COMMON",
]);
