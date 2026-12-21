"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { formatCalendarDay } from "@/components/staff/commission-history";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient } from "@/lib/api/client";
import type { GratuityLedgerKind, PfLedgerKind } from "@/lib/hr/hr-values";
import type { EmployeeStatutory } from "@/lib/hr/statutory";

/** The words the provident fund and gratuity screens share (docs/HRM2_PLAN.md §4.8, §4.9). */
export function useStatutoryText() {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  return useMemo(() => {
    const pfKind: Record<PfLedgerKind, string> = {
      employee: tSafe("hr.pf.kinds.employee", "Own share"),
      employer: tSafe("hr.pf.kinds.employer", "Business's share"),
      interest: tSafe("hr.pf.kinds.interest", "Interest"),
      payout: tSafe("hr.pf.kinds.payout", "Paid out"),
      forfeit: tSafe("hr.pf.kinds.forfeit", "Forfeited"),
      opening: tSafe("hr.pf.kinds.opening", "Opening balance"),
      adjust: tSafe("hr.pf.kinds.adjust", "Adjustment"),
    };
    const gratuityKind: Record<GratuityLedgerKind, string> = {
      provision: tSafe("hr.gratuity.kinds.provision", "Provided"),
      payout: tSafe("hr.gratuity.kinds.payout", "Paid out"),
      reverse: tSafe("hr.gratuity.kinds.reverse", "Released"),
      opening: tSafe("hr.gratuity.kinds.opening", "Opening balance"),
    };
    return {
      tSafe,
      day: (value: string | null) => (value ? formatCalendarDay(value, locale) : "—"),
      years: (value: number) => tSafe("hr.gratuity.years", "{years} years", { years: Math.round(value * 100) / 100 }),
      percent: (value: number) => `${Math.round(value * 100) / 100}%`,
      pfKind: (kind: PfLedgerKind) => pfKind[kind] ?? kind,
      gratuityKind: (kind: GratuityLedgerKind) => gratuityKind[kind] ?? kind,
    };
  }, [locale, tSafe]);
}

/** The Pay tab's provident fund and gratuity figures for one employee (`hr.view_pay`). */
export function useEmployeeStatutory(employeeId: string, permissions: readonly string[]) {
  const allowed = hasPermission(permissions, "hr.view_pay");
  const [data, setData] = useState<EmployeeStatutory | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    if (!allowed) return;
    void apiClient
      .get<{ statutory: EmployeeStatutory }>(`/api/hr/employees/${employeeId}/statutory`)
      .then((answer) => {
        setData(answer.statutory);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, [allowed, employeeId]);
  useEffect(load, [load]);
  return { allowed, data, setData, failed, reload: load };
}
