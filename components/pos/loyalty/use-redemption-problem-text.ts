"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { RedemptionProblem } from "@/lib/loyalty/loyalty-rules";

/**
 * The words for a points redemption the rules refuse
 * (lib/loyalty/loyalty-rules.ts `checkRedemption`): one set for the till's
 * points panel and the back-office invoice's, so both say the same thing.
 */
export function useRedemptionProblemText(fp: (amount: number) => string) {
  const tSafe = useFallbackTranslator(useTranslations());
  return React.useCallback(
    (problem: RedemptionProblem): string => {
      switch (problem.code) {
        case "disabled":
          return tSafe("loyalty.till.disabled", "Loyalty points are switched off");
        case "not_whole":
          return tSafe("loyalty.till.notWhole", "Enter a whole number of points");
        case "below_minimum":
          return tSafe("loyalty.till.belowMinimum", "At least {minimum} points are spent at a time", { minimum: problem.minimum });
        case "over_balance":
          return tSafe("loyalty.till.overBalance", "The customer has {balance} points", { balance: problem.balance });
        case "over_share":
          return tSafe("loyalty.till.overShare", "Points pay at most {amount} of this sale", { amount: fp(problem.maxValue) });
        case "over_remaining":
          return tSafe("loyalty.till.overRemaining", "Only {amount} is left to pay", { amount: fp(problem.remaining) });
        case "amount_mismatch":
          return tSafe("loyalty.till.amountMismatch", "Those points pay {amount}", { amount: fp(problem.value) });
      }
    },
    [fp, tSafe],
  );
}
