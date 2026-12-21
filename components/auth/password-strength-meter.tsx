"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";

import { scorePassword, type StrengthScore } from "@/lib/auth/password-strength";
import { useAppSettings } from "@/providers/app-settings-provider";
import { cn } from "@/lib/utils";

const LEVELS = ["veryWeak", "weak", "fair", "strong", "veryStrong"] as const;

// Bar and label per score; each pair readable on the light and the dark card.
const BAR = ["bg-red-600 dark:bg-red-500", "bg-orange-500 dark:bg-orange-400", "bg-amber-500 dark:bg-amber-400", "bg-lime-600 dark:bg-lime-400", "bg-emerald-600 dark:bg-emerald-400"];
const TEXT = ["text-red-700 dark:text-red-400", "text-orange-700 dark:text-orange-400", "text-amber-700 dark:text-amber-400", "text-lime-700 dark:text-lime-400", "text-emerald-700 dark:text-emerald-400"];

/** Waits this long after the last keystroke before scoring. */
const SCORE_DELAY_MS = 150;

/**
 * G2: how hard the new password is to guess, in five levels. Advice, never a
 * gate: the form's submit follows the store's rules only. zxcvbn loads on the
 * first keystroke (lib/auth/password-strength.ts), not with the page.
 *
 * `userInputs` are the person's email and name; the store name is added here.
 * A password made of them scores low. The level is spoken to a screen reader politely,
 * once per change, not per keystroke.
 */
export function PasswordStrengthMeter({
  password,
  userInputs = [],
}: {
  password: string;
  userInputs?: ReadonlyArray<string | null | undefined>;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const { storeName } = useAppSettings();
  const [scored, setScored] = useState<{ password: string; score: StrengthScore } | null>(null);
  // A new array each render from most callers; compared by content.
  const inputsKey = JSON.stringify([...userInputs, storeName]);

  useEffect(() => {
    if (!password) return;
    let current = true;
    const timer = setTimeout(() => {
      scorePassword(password, { locale, userInputs: JSON.parse(inputsKey) as string[] })
        .then((score) => {
          if (current) setScored({ password, score });
        })
        // No meter rather than a wrong one: the chunk did not load (offline).
        .catch(() => {
          if (current) setScored(null);
        });
    }, SCORE_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [password, locale, inputsKey]);

  // While the next score is on its way the last one stays, so the bar does not blink.
  const score = password && scored ? scored.score : null;
  const level = score === null ? null : t(`auth.passwordStrength.${LEVELS[score]}`);

  return (
    <div className="space-y-1" data-testid="password-strength" data-score={score ?? undefined}>
      <div
        role="meter"
        aria-label={t("auth.passwordStrength.title")}
        aria-valuemin={0}
        aria-valuemax={4}
        aria-valuenow={score ?? 0}
        aria-valuetext={level ?? undefined}
        className="flex gap-1"
      >
        {LEVELS.map((key, index) => (
          <span
            key={key}
            className={cn(
              "h-1.5 flex-1 rounded-full transition-colors",
              score !== null && index <= score ? BAR[score] : "bg-muted",
            )}
          />
        ))}
      </div>
      <p aria-live="polite" className={cn("min-h-4 text-xs", score === null ? "text-muted-foreground" : TEXT[score])}>
        {level ? t("auth.passwordStrength.value", { level }) : null}
        {score !== null && score <= 1 ? (
          <span className="text-muted-foreground"> {t("auth.passwordStrength.tip")}</span>
        ) : null}
      </p>
    </div>
  );
}
