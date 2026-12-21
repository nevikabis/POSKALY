"use client";

import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { TaxTreatment } from "@/lib/tax/tax-constants";

/**
 * G8: a tax group's treatment in words — the Tax tab's group dialog and list,
 * and the tax report's "sales by treatment" table read the same.
 */
export function useTreatmentLabels() {
  const tSafe = useFallbackTranslator(useTranslations());
  const labels: Record<TaxTreatment, string> = {
    standard: tSafe("settings.tax.treatments.standard", "Standard-rated"),
    zero_rated: tSafe("settings.tax.treatments.zero_rated", "Zero-rated"),
    exempt: tSafe("settings.tax.treatments.exempt", "Exempt"),
    out_of_scope: tSafe("settings.tax.treatments.out_of_scope", "Out of scope"),
  };
  const hints: Record<TaxTreatment, string> = {
    standard: tSafe("settings.tax.treatmentHints.standard", "Taxed at the group's rates: most goods."),
    zero_rated: tSafe(
      "settings.tax.treatmentHints.zero_rated",
      "Taxable at 0%: basic food in many countries. The tax paid on buying them can still be reclaimed.",
    ),
    exempt: tSafe("settings.tax.treatmentHints.exempt", "Outside the tax by law: tax paid on buying them usually cannot be reclaimed."),
    out_of_scope: tSafe("settings.tax.treatmentHints.out_of_scope", "Not a taxable sale at all: deposits, donations, government fees."),
  };
  return {
    label: (treatment: TaxTreatment | string | null | undefined) => labels[(treatment as TaxTreatment) ?? "standard"] ?? labels.standard,
    hint: (treatment: TaxTreatment) => hints[treatment],
  };
}
