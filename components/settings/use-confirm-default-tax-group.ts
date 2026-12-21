"use client";

import { useTranslations } from "next-intl";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient } from "@/lib/api/client";

interface DefaultGroupImpact {
  products: number;
  branchesWithOwnDefault: string[];
}

/**
 * G10 (2026-10-26 tax review): asks before a save changes Settings → Tax's
 * default group. Every product with no group of its own and none on its
 * category chain takes its tax from it, so a new default re-taxes them all
 * from the next sale; the question says how many, and which branches keep
 * their own default.
 *
 * Resolves true when nothing takes its tax from the default (nothing to
 * ask), when the count cannot be read (the save is not blocked on it), or
 * when the user agrees.
 */
export function useConfirmDefaultGroupChange() {
  const tSafe = useFallbackTranslator(useTranslations());
  const { confirm } = useConfirmation();

  return async (saved: string | null, next: string | null): Promise<boolean> => {
    if (saved === next) return true;
    let impact: DefaultGroupImpact;
    try {
      impact = (await apiClient.get<{ impact: DefaultGroupImpact }>("/api/tax/default-impact")).impact;
    } catch {
      return true;
    }
    if (impact.products === 0) return true;
    const branches = impact.branchesWithOwnDefault;
    return confirm({
      type: "warning",
      title: tSafe("settings.tax.defaultChangeTitle", "Change the default tax group?"),
      description: [
        tSafe(
          "settings.tax.defaultChangeImpact",
          "{count, plural, one {# product takes its tax from the default} other {# products take their tax from the default}} (no group of their own or on their category). From the next sale they are taxed at the new default. Sales already made keep what they were charged.",
          { count: impact.products },
        ),
        branches.length > 0
          ? tSafe("settings.tax.defaultChangeBranches", "Branches with their own default keep it: {branches}.", { branches: branches.join(", ") })
          : "",
      ]
        .filter(Boolean)
        .join(" "),
      confirmText: tSafe("settings.tax.defaultChangeConfirm", "Change the default"),
      cancelText: tSafe("settings.tax.defaultChangeKeep", "Keep the current one"),
    });
  };
}
