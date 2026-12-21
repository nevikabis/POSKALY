"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { SettingList, SettingRow, SettingSwitchItem, SettingUnit } from "@/components/settings/fields/setting-row";
import { Checkbox } from "@/components/ui/checkbox";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient } from "@/lib/api/client";
import { HR_BOUNDS, HR_LEAVE_SECOND_STEPS, normalizeHrSettings, type HrLeaveSecondStep } from "@/lib/settings/sections/hr";
import { HrFeatureSwitchCard } from "./feature-switch-card";

const SECOND_STEP_FALLBACK: Record<HrLeaveSecondStep, string> = {
  always: "Always",
  over_days: "When the leave is longer than",
  types: "For the leave types chosen",
  never: "Never: the manager's approval is enough",
};

/**
 * Settings → HR → Approvals (docs/HRM2_PLAN.md §4.3, Q4–Q11): a switch for
 * each kind, and under them the rules: who approves a pay run and above which
 * net the Owner does too, leave's second step, the claims limit, and when a
 * step waiting is reminded and sent on. Turning pay runs on while nobody but
 * the Owner may approve one says so (Q9).
 */
export function HrApprovalsCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const hr = normalizeHrSettings(settings.hr);
  const { payRun, leave, claim } = hr.approvals;
  const [setup, setSetup] = useState<{ leaveTypes: { id: string; name: string }[]; payRunApproversBesideOwner: number } | null>(null);
  const anyOn = payRun.enabled || leave.enabled || hr.approvals.payChange.enabled || claim.enabled;

  useEffect(() => {
    if (!anyOn || setup) return;
    apiClient
      .get<{ leaveTypes: { id: string; name: string }[]; payRunApproversBesideOwner: number }>("/api/hr/approvals/setup")
      .then(setSetup)
      .catch(() => undefined);
  }, [anyOn, setup]);

  const loneOwner = payRun.enabled && payRun.separateApprover && setup !== null && setup.payRunApproversBesideOwner === 0;
  const toggleType = (id: string, on: boolean) => {
    const next = on ? [...new Set([...leave.typeIds, id])] : leave.typeIds.filter((value) => value !== id);
    updateField("hr.approvals.leave.typeIds", next);
  };
  const days = tSafe("admin.settings.hr.approvals.days", "days");

  return (
    <HrFeatureSwitchCard
      testId="hr-approvals-card"
      title={tSafe("hr.features.approvals.title", "Approvals")}
      description={tSafe("hr.features.approvals.description", "Have a second person approve: whoever makes a pay run is not the one who approves it, leave goes to the team's manager first, and pay changes and claims wait for approval.")}
      updateField={updateField}
      switches={[
        {
          path: "hr.approvals.payRun.enabled",
          title: tSafe("hr.features.approvals.payRun.title", "Pay runs need a second person"),
          description: tSafe("hr.features.approvals.payRun.description", "Whoever makes a pay run sends it for review; someone else approves it or sends it back."),
          checked: payRun.enabled,
        },
        {
          path: "hr.approvals.leave.enabled",
          title: tSafe("hr.features.approvals.leave.title", "Leave goes through the team's manager"),
          description: tSafe("hr.features.approvals.leave.description", "The manager on the employee's file decides first, then HR when your rule asks for it."),
          checked: leave.enabled,
        },
        {
          path: "hr.approvals.payChange.enabled",
          title: tSafe("hr.features.approvals.payChange.title", "Pay changes need approval"),
          description: tSafe("hr.features.approvals.payChange.description", "A proposed pay change applies only once it is approved."),
          checked: hr.approvals.payChange.enabled,
        },
        {
          path: "hr.approvals.claim.enabled",
          title: tSafe("hr.features.approvals.claim.title", "Expense claims need approval"),
          description: tSafe("hr.features.approvals.claim.description", "The team's manager approves first, then HR above the limit you set."),
          checked: claim.enabled,
        },
      ]}
    >
      <div className="space-y-4">
        {loneOwner ? (
          <p className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200" data-testid="hr-approvals-lone-owner">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            {tSafe(
              "admin.settings.hr.approvals.loneOwner",
              "Nobody but the Owner may approve pay runs. Until you give someone the \"Approve pay runs\" permission (the HR Manager role has it), the Owner approves the runs they make themselves, writing down why each time.",
            )}
          </p>
        ) : null}

        {payRun.enabled ? (
          <section className="space-y-2">
            <p className="text-muted-foreground text-xs font-medium uppercase">{tSafe("admin.settings.hr.approvals.payRunTitle", "Pay runs")}</p>
            <SettingList>
              <SettingSwitchItem
                title={tSafe("admin.settings.hr.approvals.separateApprover", "The maker does not approve")}
                description={tSafe("admin.settings.hr.approvals.separateApproverHint", "Whoever makes or sends a pay run cannot approve it.")}
                checked={payRun.separateApprover}
                onCheckedChange={(on) => updateField("hr.approvals.payRun.separateApprover", on)}
              />
              <SettingSwitchItem
                title={tSafe("admin.settings.hr.approvals.separatePayer", "The approver does not pay")}
                description={tSafe("admin.settings.hr.approvals.separatePayerHint", "Whoever approved a pay run cannot also record its payments.")}
                checked={payRun.separatePayer}
                onCheckedChange={(on) => updateField("hr.approvals.payRun.separatePayer", on)}
              />
              <SettingSwitchItem
                title={tSafe("admin.settings.hr.approvals.noOwnLine", "Nobody changes their own pay line")}
                description={tSafe("admin.settings.hr.approvals.noOwnLineHint", "Whoever makes a pay run cannot add or take off lines on their own pay.")}
                checked={payRun.noOwnLine}
                onCheckedChange={(on) => updateField("hr.approvals.payRun.noOwnLine", on)}
              />
              <SettingRow
                inputId="hr-approvals-owner-above"
                label={tSafe("admin.settings.hr.approvals.ownerAbove", "The Owner approves too above")}
                hint={tSafe("admin.settings.hr.approvals.ownerAboveHint", "A pay run whose total net pay is above this also needs the Owner or an Administrator. Empty: no limit.")}
              >
                <NumberInput
                  id="hr-approvals-owner-above"
                  className="w-36 tabular-nums"
                  min={HR_BOUNDS.approvalOwnerAbove.min}
                  max={HR_BOUNDS.approvalOwnerAbove.max}
                  step={1}
                  value={payRun.ownerAbove ?? undefined}
                  onValueChange={(next) => updateField("hr.approvals.payRun.ownerAbove", next ?? null)}
                />
              </SettingRow>
            </SettingList>
          </section>
        ) : null}

        {leave.enabled ? (
          <section className="space-y-2">
            <p className="text-muted-foreground text-xs font-medium uppercase">{tSafe("admin.settings.hr.approvals.leaveTitle", "Leave")}</p>
            <SettingList>
              <SettingSwitchItem
                title={tSafe("admin.settings.hr.approvals.managerStep", "The team's manager decides first")}
                description={tSafe(
                  "admin.settings.hr.approvals.managerStepHint",
                  "The manager on the employee's file, when they have a login. With no manager, or the manager away, it goes straight to HR.",
                )}
                checked={leave.managerStep}
                onCheckedChange={(on) => updateField("hr.approvals.leave.managerStep", on)}
              />
              <SettingRow inputId="hr-approvals-second-step" label={tSafe("admin.settings.hr.approvals.secondStep", "HR approves as well")} hint={tSafe("admin.settings.hr.approvals.secondStepHint", "Someone who manages leave decides after the manager.")}>
                <Select value={leave.secondStep} onValueChange={(value) => updateField("hr.approvals.leave.secondStep", value)}>
                  <SelectTrigger id="hr-approvals-second-step" className="w-64">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {HR_LEAVE_SECOND_STEPS.map((choice) => (
                      // i18n-prefix: admin.settings.hr.approvals.secondSteps.
                      <SelectItem key={choice} value={choice}>
                        {tSafe(`admin.settings.hr.approvals.secondSteps.${choice}`, SECOND_STEP_FALLBACK[choice])}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </SettingRow>
              {leave.secondStep === "over_days" ? (
                <SettingRow inputId="hr-approvals-over-days" label={tSafe("admin.settings.hr.approvals.overDays", "Longer than")}>
                  <NumberInput
                    id="hr-approvals-over-days"
                    className="w-24 tabular-nums"
                    min={HR_BOUNDS.approvalOverDays.min}
                    max={HR_BOUNDS.approvalOverDays.max}
                    step={0.5}
                    value={leave.overDays}
                    whenEmpty="keep"
                    onValueChange={(next) => {
                      if (next !== undefined) updateField("hr.approvals.leave.overDays", next);
                    }}
                  />
                  <SettingUnit>{days}</SettingUnit>
                </SettingRow>
              ) : null}
              {leave.secondStep === "types" ? (
                <SettingRow align="start" label={tSafe("admin.settings.hr.approvals.typeIds", "Leave types")}>
                  <div className="flex max-w-md flex-wrap gap-x-4 gap-y-2">
                    {(setup?.leaveTypes ?? []).map((type) => (
                      <label key={type.id} htmlFor={`hr-approvals-type-${type.id}`} className="flex items-center gap-2 text-sm">
                        <Checkbox id={`hr-approvals-type-${type.id}`} checked={leave.typeIds.includes(type.id)} onCheckedChange={(on) => toggleType(type.id, on === true)} />
                        {type.name}
                      </label>
                    ))}
                  </div>
                </SettingRow>
              ) : null}
            </SettingList>
          </section>
        ) : null}

        {claim.enabled ? (
          <section className="space-y-2">
            <p className="text-muted-foreground text-xs font-medium uppercase">{tSafe("admin.settings.hr.approvals.claimTitle", "Expense claims")}</p>
            <SettingList>
              <SettingRow
                inputId="hr-approvals-claim-above"
                label={tSafe("admin.settings.hr.approvals.claimAbove", "HR approves as well above")}
                hint={tSafe("admin.settings.hr.approvals.claimAboveHint", "A claim above this goes to someone who approves claims after the manager. Empty: the manager's approval is enough.")}
              >
                <NumberInput
                  id="hr-approvals-claim-above"
                  className="w-36 tabular-nums"
                  min={HR_BOUNDS.approvalOwnerAbove.min}
                  max={HR_BOUNDS.approvalOwnerAbove.max}
                  step={1}
                  value={claim.secondStepAbove ?? undefined}
                  onValueChange={(next) => updateField("hr.approvals.claim.secondStepAbove", next ?? null)}
                />
              </SettingRow>
            </SettingList>
          </section>
        ) : null}

        <section className="space-y-2">
          <p className="text-muted-foreground text-xs font-medium uppercase">{tSafe("admin.settings.hr.approvals.waitingTitle", "When nobody answers")}</p>
          <SettingList>
            <SettingRow inputId="hr-approvals-remind" label={tSafe("admin.settings.hr.approvals.remindAfter", "Remind them after")} hint={tSafe("admin.settings.hr.approvals.remindAfterHint", "Whoever decides the step hears again, once.")}>
              <NumberInput
                id="hr-approvals-remind"
                className="w-24 tabular-nums"
                min={HR_BOUNDS.approvalRemindAfterDays.min}
                max={HR_BOUNDS.approvalRemindAfterDays.max}
                step={1}
                value={hr.approvals.remindAfterDays}
                whenEmpty="keep"
                onValueChange={(next) => {
                  if (next !== undefined) updateField("hr.approvals.remindAfterDays", next);
                }}
              />
              <SettingUnit>{days}</SettingUnit>
            </SettingRow>
            <SettingRow
              inputId="hr-approvals-escalate"
              label={tSafe("admin.settings.hr.approvals.escalateAfter", "Send it on after")}
              hint={tSafe("admin.settings.hr.approvals.escalateAfterHint", "The next step's people (HR, or the Owner) hear of it and may decide it themselves.")}
            >
              <NumberInput
                id="hr-approvals-escalate"
                className="w-24 tabular-nums"
                min={HR_BOUNDS.approvalEscalateAfterDays.min}
                max={HR_BOUNDS.approvalEscalateAfterDays.max}
                step={1}
                value={hr.approvals.escalateAfterDays}
                whenEmpty="keep"
                onValueChange={(next) => {
                  if (next !== undefined) updateField("hr.approvals.escalateAfterDays", next);
                }}
              />
              <SettingUnit>{days}</SettingUnit>
            </SettingRow>
          </SettingList>
        </section>
      </div>
    </HrFeatureSwitchCard>
  );
}
