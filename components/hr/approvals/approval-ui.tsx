"use client";

import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import type { ApprovalRule, ApprovalStatus } from "@/lib/hr/hr-values";
import { DONE_BADGE, MUTED_BADGE, OPEN_BADGE, WARN_BADGE } from "@/components/hr/payroll/pay-ui";

/**
 * The words of approvals (docs/HRM2_PLAN.md §4.3), shared by HR → Approvals,
 * the trail on a leave request and a pay run, and the pay run's review.
 */

// i18n-prefix: hr.approvals.status.
const STATUS_FALLBACK: Record<ApprovalStatus, string> = {
  waiting: "Waiting",
  pending: "Waiting for a decision",
  approved: "Approved",
  rejected: "Refused",
  returned: "Sent back",
  skipped: "Passed over",
  cancelled: "Withdrawn",
};

export const APPROVAL_STATUS_BADGE: Record<ApprovalStatus, string> = {
  waiting: MUTED_BADGE,
  pending: WARN_BADGE,
  approved: DONE_BADGE,
  rejected: MUTED_BADGE,
  returned: OPEN_BADGE,
  skipped: MUTED_BADGE,
  cancelled: MUTED_BADGE,
};

// i18n-prefix: hr.approvals.skip.
const SKIP_FALLBACK: Record<string, string> = {
  no_manager: "No manager on the file",
  manager_is_requester: "The manager asked for it",
  manager_no_login: "The manager has no login",
  manager_ended: "The manager no longer works here",
  entered_by_hr: "Entered and approved by HR",
  approvals_off: "Decided while approvals were off",
};

// i18n-keys: hr.approvals.rule.manageLeave, hr.approvals.rule.approvePayroll, hr.approvals.rule.approvePayChange, hr.approvals.rule.approveClaims
const PERMISSION_FALLBACK: Record<string, string> = {
  "hr.manage_leave": "HR (whoever manages leave)",
  "hr.approve_payroll": "Whoever approves pay runs",
  "hr.approve_pay_change": "Whoever approves pay changes",
  "hr.approve_claims": "Whoever approves claims",
};

const PERMISSION_KEYS: Record<string, string> = {
  "hr.manage_leave": "manageLeave",
  "hr.approve_payroll": "approvePayroll",
  "hr.approve_pay_change": "approvePayChange",
  "hr.approve_claims": "approveClaims",
};

export function useApprovalText() {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  return useMemo(() => {
    const dateTime = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { dateStyle: "medium", timeStyle: "short" });
    const date = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { dateStyle: "medium", timeZone: "UTC" });
    return {
      tSafe,
      locale,
      status: (status: ApprovalStatus) => tSafe(`hr.approvals.status.${status}`, STATUS_FALLBACK[status]),
      skip: (reason: string | null) => (reason ? tSafe(`hr.approvals.skip.${reason}`, SKIP_FALLBACK[reason] ?? reason) : ""),
      /** Who decides a step: the manager by name, the people holding a key, or the Owner. */
      who: (rule: ApprovalRule, permission: string | null, assigneeName: string | null) => {
        if (rule === "manager_of_record") {
          return assigneeName
            ? tSafe("hr.approvals.rule.managerNamed", "{name}, the team's manager", { name: assigneeName })
            : tSafe("hr.approvals.rule.manager", "The team's manager");
        }
        if (rule === "owner") return tSafe("hr.approvals.rule.owner", "The Owner or an Administrator");
        const key = permission ? PERMISSION_KEYS[permission] : undefined;
        return key ? tSafe(`hr.approvals.rule.${key}`, PERMISSION_FALLBACK[permission!]!) : (permission ?? "");
      },
      stepOf: (step: number, steps: number) => tSafe("hr.approvals.stepOf", "Step {step} of {steps}", { step, steps }),
      dateTime: (iso: string) => dateTime.format(new Date(iso)),
      day: (day: string) => date.format(new Date(`${day}T00:00:00Z`)),
      range: (from: string, to: string) => (from === to ? date.format(new Date(`${from}T00:00:00Z`)) : `${date.format(new Date(`${from}T00:00:00Z`))} – ${date.format(new Date(`${to}T00:00:00Z`))}`),
      error: (error: unknown) => describeApiError(error, tSafe("hr.approvals.failed", "It was not saved")),
    };
  }, [locale, tSafe]);
}

export function ApprovalStatusBadge({ status }: { status: ApprovalStatus }) {
  const text = useApprovalText();
  return (
    <Badge variant="outline" className={APPROVAL_STATUS_BADGE[status]}>
      {text.status(status)}
    </Badge>
  );
}
