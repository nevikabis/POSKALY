"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { SettingList, SettingRow } from "@/components/settings/fields/setting-row";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { HR_BOUNDS, HR_CLAIM_PAY_VIA, normalizeHrSettings, type HrClaimPayVia } from "@/lib/settings/sections/hr";
import { HrFeatureSwitchCard } from "./feature-switch-card";

/**
 * Settings → HR → Expense claims (docs/HRM2_PLAN.md §4.18, Q26): the switch,
 * and while it is on, the most one claim may ask for and how an approved
 * claim is paid back: on the next pay run, at once as an expense, or either,
 * chosen when it is paid. Who approves is in Settings → HR → Approvals.
 */
export function HrClaimsCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const hr = normalizeHrSettings(settings.hr);
  const payViaLabel: Record<HrClaimPayVia, string> = {
    pay_run: tSafe("admin.settings.hr.claims.payVia.pay_run", "In the next pay run"),
    direct: tSafe("admin.settings.hr.claims.payVia.direct", "At once, as an expense"),
    either: tSafe("admin.settings.hr.claims.payVia.either", "Either, chosen when paying back"),
  };
  return (
    <HrFeatureSwitchCard
      testId="hr-claims-card"
      title={tSafe("hr.features.claims.title", "Expense claims")}
      description={tSafe("hr.features.claims.description", "Employees claim back what they spent for the business, with a receipt; once approved it is paid in the next pay run or at once.")}
      updateField={updateField}
      switches={[
        {
          path: "hr.claims.enabled",
          title: tSafe("hr.features.claims.switch", "Take expense claims"),
          description: tSafe("hr.features.offNote", "Off: hidden everywhere. Anything already kept stays, and comes back when you switch it on."),
          checked: hr.claims.enabled,
        },
      ]}
    >
      <SettingList>
        <SettingRow
          inputId="hr-claims-max"
          label={tSafe("admin.settings.hr.claims.maxPerClaim", "Most one claim may ask for")}
          hint={tSafe("admin.settings.hr.claims.maxPerClaimHint", "A claim above this is not taken. Empty: no limit.")}
        >
          <NumberInput
            id="hr-claims-max"
            className="w-36 tabular-nums"
            min={HR_BOUNDS.claimMaxPerClaim.min}
            max={HR_BOUNDS.claimMaxPerClaim.max}
            step={1}
            value={hr.claims.maxPerClaim ?? undefined}
            onValueChange={(next) => updateField("hr.claims.maxPerClaim", next ?? null)}
          />
        </SettingRow>
        <SettingRow
          inputId="hr-claims-pay-via"
          label={tSafe("admin.settings.hr.claims.payViaLabel", "Pay approved claims back")}
          hint={tSafe(
            "admin.settings.hr.claims.payViaHint",
            "In the next pay run: approving puts it on the next monthly pay as a line that is never taxed. At once: someone who approves claims pays it from a cash or bank account, as an expense.",
          )}
        >
          <Select value={hr.claims.payVia} onValueChange={(value) => updateField("hr.claims.payVia", value)}>
            <SelectTrigger id="hr-claims-pay-via" className="w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HR_CLAIM_PAY_VIA.map((choice) => (
                <SelectItem key={choice} value={choice}>
                  {payViaLabel[choice]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
      </SettingList>
      <p className="text-muted-foreground mt-3 text-xs">
        {tSafe(
          "admin.settings.hr.claims.approvalsNote",
          "Who approves claims is set in Settings → HR → Approvals. Without approvals, anyone who may approve claims decides them in one step.",
        )}
      </p>
    </HrFeatureSwitchCard>
  );
}
