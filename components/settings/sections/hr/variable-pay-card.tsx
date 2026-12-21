"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { HrFeatureSwitchCard } from "./feature-switch-card";

/**
 * Settings → HR → Variable pay (docs/HRM2_PLAN.md §4.6, E3, Q16). W0 made the card
 * with its switch, off by default; under it, where the types and entries are kept (HR → Payroll → Variable pay).
 */
export function HrVariablePayCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const hr = normalizeHrSettings(settings.hr);
  return (
    <HrFeatureSwitchCard
      testId="hr-variable-pay-card"
      title={tSafe("hr.features.variablePay.title", "Variable pay")}
      description={tSafe("hr.features.variablePay.description", "Allowances that change from month to month: tiffin by the days present, a night shift allowance, a share of the service charge, or amounts given by hand or from a file.")}
      updateField={updateField}
      switches={[
        {
          path: "hr.variablePay.enabled",
          title: tSafe("hr.features.variablePay.switch", "Use variable pay"),
          description: tSafe("hr.features.offNote", "Off: hidden everywhere. Anything already kept stays, and comes back when you switch it on."),
          checked: hr.variablePay.enabled,
        },
      ]}
    >
      <ul className="text-muted-foreground list-disc space-y-1 ps-5 text-sm" data-testid="hr-variable-pay-card-help">
        <li>{tSafe("admin.settings.hr.variablePay.typesHint", "Set the types under HR → Payroll → Variable pay: by the days present, by a shift label (Night), by the hours worked, or given by hand.")}</li>
        <li>{tSafe("admin.settings.hr.variablePay.entriesHint", "Amounts given by hand or from a CSV file wait for the next monthly pay run, one line a type on the payslip. Voiding that run puts them back.")}</li>
        <li>{tSafe("admin.settings.hr.variablePay.bonusHint", "A bonus pay run never adds variable pay.")}</li>
      </ul>
    </HrFeatureSwitchCard>
  );
}
