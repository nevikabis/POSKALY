"use client";

import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { announceHiddenNavFeature } from "@/components/layout/use-hidden-nav-features";
import { SectionLoader } from "@/components/settings/section-loader";
import { useSettingsContext } from "@/components/settings/settings-context";
import { SettingList, SettingRow, SettingSwitchItem, SettingUnit, SETTING_WARNING } from "@/components/settings/fields/setting-row";
import type { Settings } from "@/components/settings/types";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { HR_PAGE_NAV_FEATURES, hiddenHrPages } from "@/lib/hr/hr-features";
import { WEEK_DAYS, type WeekDay } from "@/lib/hr/hr-values";
import { HR_BOUNDS, hrSwitchedOn, normalizeHrSettings } from "@/lib/settings/sections/hr";
import { SettingsTabHeader } from "../settings-tab-header";
import { StickySaveFooter } from "../sticky-save-footer";
import { HrApprovalsCard } from "./approvals-card";
import { HrAppraisalCard } from "./appraisal-card";
import { HrAttendanceCard } from "./attendance-card";
import { HrBonusCard } from "./bonus-card";
import { HrChecklistsCard } from "./checklists-card";
import { HrClaimsCard } from "./claims-card";
import { HrGratuityCard } from "./gratuity-card";
import { HrSettingsSections } from "./hr-settings-sections";
import { HrLateCard } from "./late-card";
import { HrLeaveCard } from "./leave-card";
import { HrLettersCard } from "./letters-card";
import { HrNoticesCard } from "./notices-card";
import { HrPayCard } from "./pay-card";
import { HrPayChangesCard } from "./pay-changes-card";
import { HrPfCard } from "./pf-card";
import { HrPrivacyCard } from "./privacy-card";
import { HrProbationCard } from "./probation-card";
import { HrRecruitmentCard } from "./recruitment-card";
import { HrRosterExtrasCard } from "./roster-extras-card";
import { HrRulesCard } from "./rules-card";
import { HrTaxCard } from "./tax-card";
import { HrTrainingCard } from "./training-card";
import { HrVariablePayCard } from "./variable-pay-card";

/**
 * Settings → HR (docs/HRM_PLAN.md §4.15): the switch for the whole feature
 * (D1) and, while it is on, the General card (the working week) and the cards
 * the later tabs build: Time & attendance (W1-B), Leave (W1-C), Pay (W1-D),
 * Notices (W2-C), Checklists (W3-A), Rules and Privacy (W3-B). Off, only the
 * switch shows; the rules keep their values for when it is on again.
 *
 * HRM2 (docs/HRM2_PLAN.md Q28): while HR is on the cards sit in sections
 * picked on the left, and each HRM2 feature has its own card with its own
 * switch (./feature-switch-card.tsx), filled by the tab that owns it (§6.2).
 */
export function HrSettingsContent() {
  const { dirtySections, isSaving, saveSection, updateNestedField } = useSettingsContext();

  const save = async (loaded: Settings) => {
    const done = await saveSection("hr", loaded.hr ?? {});
    // The menu follows the switches at once (the shell read them on the server).
    if (done) {
      announceHiddenNavFeature("hr", !hrSwitchedOn(loaded.hr));
      const hiddenPages = hiddenHrPages(loaded.hr);
      for (const feature of Object.values(HR_PAGE_NAV_FEATURES)) announceHiddenNavFeature(feature, hiddenPages.includes(feature));
    }
    return done;
  };

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <HrSettingsTab
          settings={loadedSettings}
          isSaving={isSaving}
          isDirty={dirtySections.has("hr")}
          updateField={updateNestedField}
          onSave={() => save(loadedSettings)}
        />
      )}
    </SectionLoader>
  );
}

function HrSettingsTab(props: {
  settings: Settings;
  isSaving: boolean;
  isDirty: boolean;
  updateField: (path: string, value: unknown) => void;
  onSave: () => void | Promise<unknown>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { settings, updateField } = props;
  const hr = normalizeHrSettings(settings.hr);
  // The days as typed: the reader puts back the default for an empty list, which the save refuses.
  const typedDays = Array.isArray(settings.hr?.workDays) ? (settings.hr.workDays as WeekDay[]) : hr.workDays;
  const noWorkDays = typedDays.length === 0;

  // The days of the week in the reader's language; 2026-01-04 was a Sunday.
  const dayNames = useMemo(() => {
    const format = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { weekday: "long", timeZone: "UTC" });
    return WEEK_DAYS.map((day) => format.format(new Date(Date.UTC(2026, 0, 4 + day))));
  }, [locale]);
  // Listed from the first day of the week.
  const ordered = WEEK_DAYS.map((_, index) => ((hr.weekStartsOn + index) % 7) as WeekDay);

  const toggleDay = (day: WeekDay, on: boolean) => {
    const next = on ? [...new Set([...typedDays, day])] : typedDays.filter((value) => value !== day);
    updateField("hr.workDays", [...next].sort((a, b) => a - b));
  };

  return (
    <div className="space-y-4" data-testid="hr-settings">
      <SettingsTabHeader
        title={tSafe("admin.settings.hr.general.title", "HR")}
        description={tSafe(
          "admin.settings.hr.general.description",
          "Employees, the time clock, the roster, leave and payroll, and the rules they follow.",
        )}
      />

      <Card>
        <CardContent>
          <SettingList>
            <SettingSwitchItem
              title={tSafe("admin.settings.hr.general.featureEnabled", "HR")}
              description={
                hr.featureEnabled ? (
                  tSafe(
                    "admin.settings.hr.general.featureEnabledDesc",
                    "Keep employees with or without a login, clock in at the till, plan the roster, approve leave and run payroll. Switching it off hides HR everywhere; nothing is deleted.",
                  )
                ) : (
                  <span className={SETTING_WARNING} data-testid="hr-off-note">
                    {tSafe(
                      "admin.settings.hr.general.featureOff",
                      "Off: HR is hidden everywhere. Employees, hours, leave and pay already kept stay, and come back when you switch it on.",
                    )}
                  </span>
                )
              }
              checked={hr.featureEnabled}
              onCheckedChange={(on) => updateField("hr.featureEnabled", on)}
            />
          </SettingList>
        </CardContent>
      </Card>

      {hr.featureEnabled ? (
        <HrSettingsSections
          sections={{
            general: (
              <>
              <Card data-testid="hr-general-card">
                <CardHeader>
                  <CardTitle>{tSafe("admin.settings.hr.general.cardTitle", "General")}</CardTitle>
                  <CardDescription>
                    {tSafe(
                      "admin.settings.hr.general.cardDescription",
                      "The working week the roster, overtime and the hour limits count by. Each employee's working days can differ.",
                    )}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <SettingList>
                    <SettingRow
                      inputId="hr-week-starts-on"
                      label={tSafe("admin.settings.hr.general.weekStartsOn", "Week starts on")}
                      hint={tSafe("admin.settings.hr.general.weekStartsOnHint", "The first day of the roster's week and of weekly overtime.")}
                    >
                      <Select value={String(hr.weekStartsOn)} onValueChange={(value) => updateField("hr.weekStartsOn", Number(value))}>
                        <SelectTrigger id="hr-week-starts-on" className="w-44">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {WEEK_DAYS.map((day) => (
                            <SelectItem key={day} value={String(day)}>
                              {dayNames[day]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </SettingRow>
                    <SettingRow
                      align="start"
                      label={tSafe("admin.settings.hr.general.workDays", "Working days")}
                      hint={
                        noWorkDays ? (
                          <span className={SETTING_WARNING}>{tSafe("admin.settings.hr.general.workDaysNone", "Choose at least one working day.")}</span>
                        ) : (
                          tSafe("admin.settings.hr.general.workDaysHint", "A new employee's working days. Leave counts only working days.")
                        )
                      }
                    >
                      <div className="flex max-w-md flex-wrap gap-x-4 gap-y-2">
                        {ordered.map((day) => (
                          <label key={day} htmlFor={`hr-work-day-${day}`} className="flex items-center gap-2 text-sm">
                            <Checkbox id={`hr-work-day-${day}`} checked={typedDays.includes(day)} onCheckedChange={(on) => toggleDay(day, on === true)} />
                            {dayNames[day]}
                          </label>
                        ))}
                      </div>
                    </SettingRow>
                    <SettingRow
                      inputId="hr-weekly-hours"
                      label={tSafe("admin.settings.hr.general.weeklyHours", "Hours in a full-time week")}
                      hint={tSafe(
                        "admin.settings.hr.general.weeklyHoursHint",
                        "A month's standard hours are this × 52 ÷ 12; monthly pay is turned into an hourly rate with them.",
                      )}
                    >
                      <NumberInput
                        id="hr-weekly-hours"
                        className="w-24 tabular-nums"
                        min={HR_BOUNDS.weeklyHours.min}
                        max={HR_BOUNDS.weeklyHours.max}
                        step={0.5}
                        value={hr.weeklyHours}
                        whenEmpty="keep"
                        onValueChange={(next) => {
                          if (next !== undefined) updateField("hr.weeklyHours", next);
                        }}
                      />
                      <SettingUnit>{tSafe("admin.settings.hr.general.hours", "hours")}</SettingUnit>
                    </SettingRow>
                  </SettingList>
                </CardContent>
              </Card>
                <HrAttendanceCard settings={settings} updateField={updateField} />
                <HrNoticesCard settings={settings} updateField={updateField} />
              </>
            ),
            leave: <HrLeaveCard settings={settings} updateField={updateField} />,
            pay: (
              <>
                <HrPayCard settings={settings} updateField={updateField} />
                <HrLateCard settings={settings} updateField={updateField} />
                <HrVariablePayCard settings={settings} updateField={updateField} />
                <HrBonusCard settings={settings} updateField={updateField} />
                <HrPayChangesCard settings={settings} updateField={updateField} />
              </>
            ),
            statutory: (
              <>
                <HrTaxCard settings={settings} updateField={updateField} />
                <HrPfCard settings={settings} updateField={updateField} />
                <HrGratuityCard settings={settings} updateField={updateField} />
              </>
            ),
            approvals: <HrApprovalsCard settings={settings} updateField={updateField} />,
            roster: <HrRosterExtrasCard settings={settings} updateField={updateField} />,
            lifecycle: (
              <>
                <HrProbationCard settings={settings} updateField={updateField} />
                <HrLettersCard settings={settings} updateField={updateField} />
                <HrAppraisalCard settings={settings} updateField={updateField} />
                <HrTrainingCard settings={settings} updateField={updateField} />
                <HrRecruitmentCard settings={settings} updateField={updateField} />
                <HrChecklistsCard settings={settings} updateField={updateField} />
              </>
            ),
            claims: <HrClaimsCard settings={settings} updateField={updateField} />,
            rules: (
              <>
                <HrRulesCard settings={settings} updateField={updateField} />
                <HrPrivacyCard settings={settings} updateField={updateField} />
              </>
            ),
          }}
        />
      ) : null}

      <StickySaveFooter
        label={tSafe("admin.settings.general.save", "Save changes")}
        isSaving={props.isSaving}
        isDirty={props.isDirty}
        disabled={noWorkDays ? true : undefined}
        onSave={props.onSave}
      />
    </div>
  );
}
