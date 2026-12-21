"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { SettingBlock } from "@/components/settings/fields/setting-row";
import { Button } from "@/components/ui/button";
import { NumberInput } from "@/components/ui/number-input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { HR_BOUNDS, normalizeHrSettings, type HrAppraisalBand } from "@/lib/settings/sections/hr";
import { HrFeatureSwitchCard } from "./feature-switch-card";

/**
 * Settings → HR → Appraisals (docs/HRM2_PLAN.md §4.13): the switch, and the
 * bands that turn a final score (out of 100) into a suggested raise: a score
 * of at least a band's minimum suggests its percent, the highest band
 * reached wins. No bands: no raise is suggested.
 */
export function HrAppraisalCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const hr = normalizeHrSettings(settings.hr);
  const bands = hr.appraisal.bands;
  const setBands = (next: HrAppraisalBand[]) => updateField("hr.appraisal.bands", next);
  return (
    <HrFeatureSwitchCard
      testId="hr-appraisal-card"
      title={tSafe("hr.features.appraisal.title", "Appraisals")}
      description={tSafe("hr.features.appraisal.description", "Appraise people in rounds with your own form: their own review, their manager's, then shared with them.")}
      updateField={updateField}
      switches={[
        {
          path: "hr.appraisal.enabled",
          title: tSafe("hr.features.appraisal.switch", "Run appraisals"),
          description: tSafe("hr.features.offNote", "Off: hidden everywhere. Anything already kept stays, and comes back when you switch it on."),
          checked: hr.appraisal.enabled,
        },
      ]}
    >
      <SettingBlock
        label={tSafe("hr.appraisals.settings.bands", "Suggested raise by score")}
        hint={tSafe("hr.appraisals.settings.bandsHint", "A final score (out of 100) of at least the minimum suggests that raise. The highest band reached counts. Leave it empty to suggest none.")}
      >
        <div className="space-y-2" data-testid="hr-appraisal-bands">
          {bands.map((band, index) => (
            <div key={index} className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground text-sm">{tSafe("hr.appraisals.settings.from", "Score from")}</span>
              <NumberInput
                aria-label={tSafe("hr.appraisals.settings.from", "Score from")}
                className="w-20 tabular-nums"
                min={0}
                max={100}
                step={1}
                value={band.min}
                whenEmpty="keep"
                onValueChange={(next) => {
                  if (next !== undefined) setBands(bands.map((entry, at) => (at === index ? { ...entry, min: next } : entry)));
                }}
              />
              <span className="text-muted-foreground text-sm">{tSafe("hr.appraisals.settings.raise", "suggests a raise of")}</span>
              <NumberInput
                aria-label={tSafe("hr.appraisals.settings.raise", "suggests a raise of")}
                className="w-20 tabular-nums"
                min={HR_BOUNDS.appraisalBandPercent.min}
                max={HR_BOUNDS.appraisalBandPercent.max}
                step={0.5}
                value={band.percent}
                whenEmpty="keep"
                onValueChange={(next) => {
                  if (next !== undefined) setBands(bands.map((entry, at) => (at === index ? { ...entry, percent: next } : entry)));
                }}
              />
              <span className="text-muted-foreground text-sm">%</span>
              <Button type="button" variant="ghost" size="icon" onClick={() => setBands(bands.filter((_, at) => at !== index))} aria-label={tSafe("hr.appraisals.form.remove", "Remove")}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
          {bands.length < HR_BOUNDS.appraisalBands ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                const last = bands.at(-1);
                setBands([...bands, { min: last ? Math.min(100, last.min + 10) : 60, percent: last ? last.percent + 2 : 5 }]);
              }}
            >
              <Plus className="me-1.5 h-4 w-4" />
              {tSafe("hr.appraisals.settings.addBand", "Add a band")}
            </Button>
          ) : null}
        </div>
      </SettingBlock>
    </HrFeatureSwitchCard>
  );
}
