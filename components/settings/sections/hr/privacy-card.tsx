"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { SettingList, SettingRow, SettingUnit } from "@/components/settings/fields/setting-row";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { NumberInput } from "@/components/ui/number-input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { HR_BOUNDS, normalizeHrSettings } from "@/lib/settings/sections/hr";

/** Years a former employee's private data is kept when the setting is first ticked. */
const START_AT_YEARS = 6;

/**
 * Settings → HR → Privacy (docs/HRM_PLAN.md P34, §4.13): erase a former
 * employee's private data some years after their employment ends. The daily
 * `hr-housekeeping` job does it; the owner can also erase one file at once,
 * or download all of it, from the file's Personal tab.
 */
export function HrPrivacyCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const years = normalizeHrSettings(settings.hr).eraseAfterYears;
  const label = tSafe("hr.privacy.eraseAfter", "Erase personal details after employment ends");

  return (
    <Card data-testid="hr-privacy-card">
      <CardHeader>
        <CardTitle>{tSafe("hr.privacy.title", "Privacy")}</CardTitle>
        <CardDescription>
          {tSafe(
            "hr.privacy.description",
            "Erased: date of birth, address, ID number, emergency contact, bank details, tax ID, documents and private notes. Kept: the name, number, hours and pay history, which the books and the law need.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <SettingList>
          <SettingRow
            inputId="hr-erase-after"
            label={label}
            hint={tSafe(
              "hr.privacy.eraseAfterHint",
              "Off: kept until the owner erases them. On: erased once a day for everyone whose employment ended this many years ago. It cannot be undone.",
            )}
          >
            <Checkbox
              id="hr-erase-after-on"
              checked={years !== null}
              aria-label={label}
              onCheckedChange={(on) => updateField("hr.eraseAfterYears", on === true ? START_AT_YEARS : null)}
            />
            <NumberInput
              id="hr-erase-after"
              className="w-24 tabular-nums"
              min={HR_BOUNDS.eraseAfterYears.min}
              max={HR_BOUNDS.eraseAfterYears.max}
              step={1}
              value={years ?? undefined}
              disabled={years === null}
              whenEmpty="keep"
              onValueChange={(next) => {
                if (next !== undefined) updateField("hr.eraseAfterYears", Math.round(next));
              }}
            />
            <SettingUnit>{tSafe("hr.privacy.years", "years")}</SettingUnit>
          </SettingRow>
        </SettingList>
      </CardContent>
    </Card>
  );
}
