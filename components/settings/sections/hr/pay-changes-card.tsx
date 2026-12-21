"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { HrFeatureSwitchCard } from "./feature-switch-card";

/**
 * Settings → HR → Pay changes (docs/HRM2_PLAN.md §4.11, Q21). W0 made the card
 * with its switch, off by default; W2-A says under it how a change goes:
 * proposed, approved by someone else, back pay of approved pay runs on the
 * next one, and where the steps of its approval are set (the Approvals card).
 */
export function HrPayChangesCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const hr = normalizeHrSettings(settings.hr);
  const chain = hr.approvals.payChange.enabled;
  return (
    <HrFeatureSwitchCard
      testId="hr-pay-changes-card"
      title={tSafe("hr.features.payChanges.title", "Pay changes")}
      description={tSafe("hr.features.payChanges.description", "Propose new pay for one person or a raise for many, approved before it applies, with back pay worked out by itself.")}
      updateField={updateField}
      switches={[
        {
          path: "hr.payChanges.enabled",
          title: tSafe("hr.features.payChanges.switch", "Use pay change proposals"),
          description: tSafe("hr.features.offNote", "Off: hidden everywhere. Anything already kept stays, and comes back when you switch it on."),
          checked: hr.payChanges.enabled,
        },
      ]}
    >
      <ul className="text-muted-foreground list-disc space-y-1.5 ps-5 text-sm" data-testid="hr-pay-changes-rules">
        <li>{tSafe("admin.settings.hr.payChanges.propose", "A new rate for someone who already has one is proposed (on their Pay tab, in a batch, or when confirming them after probation) by whoever may propose pay changes.")}</li>
        <li>{tSafe("admin.settings.hr.payChanges.approve", "Someone else who may approve pay changes approves it; nobody approves their own pay or a change they proposed. They may also set a rate at once, and the activity log says so.")}</li>
        <li>{tSafe("admin.settings.hr.payChanges.arrears", "A change from a day a pay run already paid leaves that run as it is: the difference since that day is one back pay line on the next pay run.")}</li>
        <li>
          {chain
            ? tSafe("admin.settings.hr.payChanges.chainOn", "Approvals of pay changes are on: each waits in HR → Approvals, with reminders.")
            : tSafe("admin.settings.hr.payChanges.chainOff", "Approvals of pay changes are off: a change is approved in one step on the Pay changes tab. Switch them on in the Approvals card for HR → Approvals and reminders.")}
        </li>
      </ul>
    </HrFeatureSwitchCard>
  );
}
