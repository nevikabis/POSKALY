"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { ruleEarns, ruleReach } from "@/components/hr/payroll/commission-rules-tab";
import { formatCalendarDay } from "@/components/staff/commission-history";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import Link from "@/components/language/link";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient } from "@/lib/api/client";
import type { CommissionRateRow } from "@/lib/hr/commission-rates";
import type { CommissionRuleView } from "@/lib/hr/commission-rule-store";
import { useCurrency } from "@/providers/currency-provider";

type CommissionCardData =
  | { hasLogin: false }
  | {
      hasLogin: true;
      userId: string;
      rate: number | null;
      history: CommissionRateRow[];
      today: string;
      rules: CommissionRuleView[];
      month: { from: string; to: string; salesNet: number; returnsNet: number; commission: number; bonus: number; total: number };
    };

/**
 * An employee's commission (docs/HRM_PLAN.md P28, §4.9) on their file's
 * Overview: their own rate and its history, the rules that can apply to them,
 * and this month's commission so far. Pay data: shown with `hr.view_pay`.
 * The rate is changed on the Staff page, where it is set for the login.
 */
export function EmployeeCommissionCard({ employeeId, permissions }: EmployeeTabProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { formatPrice } = useCurrency();
  const allowed = hasPermission(permissions, "hr.view_pay");
  const [data, setData] = useState<CommissionCardData | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!allowed) return;
    void apiClient
      .get<CommissionCardData>(`/api/hr/employees/${employeeId}/commission`)
      .then(setData)
      .catch(() => setFailed(true));
  }, [allowed, employeeId]);

  if (!allowed) return null;
  const percent = (rate: number | null) => (rate === null ? tSafe("team.commissionHistory.none", "None") : `${Number(rate.toFixed(2))}%`);

  return (
    <Card data-testid="hr-employee-commission">
      <CardHeader>
        <CardTitle>{tSafe("hr.commission.cardTitle", "Commission")}</CardTitle>
        <CardDescription>{tSafe("hr.commission.cardHint", "Earned on the sales this person is named salesperson on.")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {failed ? (
          <p className="text-sm text-muted-foreground">{tSafe("hr.commission.cardFailed", "The commission could not be loaded.")}</p>
        ) : data === null ? (
          <Skeleton className="h-20 w-full" />
        ) : !data.hasLogin ? (
          <p className="text-sm text-muted-foreground">{tSafe("hr.commission.noLogin", "Commission is earned on sales, by people with a login named as the sale's salesperson. This employee has no login.")}</p>
        ) : (
          <>
            <StatStrip>
              <StatStripCell label={tSafe("hr.commission.ownRate", "Own rate today")} value={percent(data.rate)} />
              <StatStripCell
                label={tSafe("hr.commission.thisMonth", "This month so far")}
                value={formatPrice(data.month.total)}
                hint={data.month.bonus ? tSafe("hr.commission.withBonus", "incl. {bonus} bonus", { bonus: formatPrice(data.month.bonus) }) : undefined}
                strong
              />
              <StatStripCell label={tSafe("hr.commission.netSales", "Net sales")} value={formatPrice(data.month.salesNet + data.month.returnsNet)} />
            </StatStrip>
            {data.history.length > 0 ? (
              <div>
                <p className="mb-1 text-xs font-medium text-muted-foreground">{tSafe("team.commissionHistory.title", "Rate history")}</p>
                <ul className="divide-y rounded-md border text-sm">
                  {data.history.slice(0, 6).map((entry) => (
                    <li key={entry.effectiveFrom} className="flex justify-between gap-3 px-3 py-1.5">
                      <span className="tabular-nums">{percent(entry.rate)}</span>
                      <span className="text-xs text-muted-foreground">
                        {tSafe("team.commissionHistory.since", "from {day}", { day: formatCalendarDay(entry.effectiveFrom, locale) })}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {data.rules.length > 0 ? (
              <div>
                <p className="mb-1 text-xs font-medium text-muted-foreground">{tSafe("hr.commission.rulesForThem", "Rules that can apply")}</p>
                <ul className="divide-y rounded-md border text-sm">
                  {data.rules.map((rule) => (
                    <li key={rule.id} className={rule.isActive ? "px-3 py-1.5" : "px-3 py-1.5 text-muted-foreground"}>
                      <span className="font-medium">{rule.name}</span> · {ruleEarns(rule, tSafe, formatPrice)}
                      <span className="block text-xs text-muted-foreground">{ruleReach(rule, tSafe)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <Link href={`/staff/${data.userId}`} className="text-sm text-action-ink underline-offset-4 hover:underline">
              {tSafe("hr.commission.changeOnTeam", "Change the rate on the Staff page")}
            </Link>
          </>
        )}
      </CardContent>
    </Card>
  );
}
