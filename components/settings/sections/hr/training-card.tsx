"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { SettingList, SettingRow, SettingUnit } from "@/components/settings/fields/setting-row";
import { NumberInput } from "@/components/ui/number-input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { HR_BOUNDS, normalizeHrSettings } from "@/lib/settings/sections/hr";
import { HrFeatureSwitchCard } from "./feature-switch-card";

/**
 * Settings → HR → Training (docs/HRM2_PLAN.md §4.14): the switch, and how
 * many days before a training record runs out the person and the people who
 * manage training hear, once.
 */
export function HrTrainingCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const hr = normalizeHrSettings(settings.hr);
  return (
    <HrFeatureSwitchCard
      testId="hr-training-card"
      title={tSafe("hr.features.training.title", "Training")}
      description={tSafe("hr.features.training.description", "Keep the trainings people must have and when each runs out, with a reminder before it does.")}
      updateField={updateField}
      switches={[
        {
          path: "hr.training.enabled",
          title: tSafe("hr.features.training.switch", "Keep training records"),
          description: tSafe("hr.features.offNote", "Off: hidden everywhere. Anything already kept stays, and comes back when you switch it on."),
          checked: hr.training.enabled,
        },
      ]}
    >
      <SettingList>
        <SettingRow
          inputId="hr-training-notice"
          label={tSafe("hr.trainings.settings.notice", "Remind before a training runs out")}
          hint={tSafe("hr.trainings.settings.noticeHint", "The person and the people who manage training hear in the bell, once, this many days before.")}
        >
          <NumberInput
            id="hr-training-notice"
            className="w-24 tabular-nums"
            min={HR_BOUNDS.trainingExpiryNoticeDays.min}
            max={HR_BOUNDS.trainingExpiryNoticeDays.max}
            step={1}
            value={hr.training.expiryNoticeDays}
            whenEmpty="keep"
            onValueChange={(next) => {
              if (next !== undefined) updateField("hr.training.expiryNoticeDays", Math.round(next));
            }}
          />
          <SettingUnit>{tSafe("admin.settings.hr.notices.days", "days")}</SettingUnit>
        </SettingRow>
      </SettingList>
    </HrFeatureSwitchCard>
  );
}
