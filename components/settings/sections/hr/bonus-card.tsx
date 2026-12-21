"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { HrFeatureSwitchCard } from "./feature-switch-card";

/**
 * Settings → HR → Festival bonuses (docs/HRM2_PLAN.md §4.5, E2, Q14, Q15). W0 made the card
 * with its switch, off by default; W1-C adds the rules under it.
 */
export function HrBonusCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const hr = normalizeHrSettings(settings.hr);
  return (
    <HrFeatureSwitchCard
      testId="hr-bonus-card"
      title={tSafe("hr.features.bonus.title", "Festival bonuses")}
      description={tSafe("hr.features.bonus.description", "Pay a festival bonus in its own bonus pay run, with its own payslips and payment: a percent of basic or gross pay or a fixed amount, for those who qualify.")}
      updateField={updateField}
      switches={[
        {
          path: "hr.bonus.enabled",
          title: tSafe("hr.features.bonus.switch", "Give festival bonuses"),
          description: tSafe("hr.features.offNote", "Off: hidden everywhere. Anything already kept stays, and comes back when you switch it on."),
          checked: hr.bonus.enabled,
        },
      ]}
    />
  );
}
