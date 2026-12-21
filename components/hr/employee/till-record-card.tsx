"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { ReceiptText } from "@/components/icons/i/receipt-text";
import Link from "@/components/language/link";
import { useMoney } from "@/components/accounting/accounting-ui";
import { PERIOD_FIELD_TRIGGER, PeriodPicker, presetOfDays, type DayPreset, type DayRange } from "@/components/common/period-picker";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { usePayLabels } from "@/components/hr/payroll/pay-ui";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { apiClient, describeApiError } from "@/lib/api/client";
import { hasPermission } from "@/lib/access/permissions";
import { addDays } from "@/lib/dates/business-time";
import type { TillRecord } from "@/lib/hr/till-record";

/**
 * An employee's record at the till (docs/HRM_PLAN.md H26): from their login's
 * work in a period, the drawers they closed and how far off the counts were,
 * the sales they rang up and voided, and the refunds they gave. The figures
 * take `sales.view`; someone without a login has none.
 */

function tillPresets(today: string, label: (key: string, fallback: string) => string): DayPreset[] {
  const year = today.slice(0, 4);
  const lastYear = String(Number(year) - 1);
  return [
    { id: "last30", label: label("hr.tillRecord.last30", "Last 30 days"), from: addDays(today, -29), to: today },
    { id: "last90", label: label("hr.tillRecord.last90", "Last 90 days"), from: addDays(today, -89), to: today },
    { id: "thisYear", label: label("hr.tillRecord.thisYear", "This year"), from: `${year}-01-01`, to: today },
    { id: "lastYear", label: label("hr.tillRecord.lastYear", "Last year"), from: `${lastYear}-01-01`, to: `${lastYear}-12-31` },
  ];
}

export function EmployeeTillRecordCard({ employeeId, permissions }: EmployeeTabProps) {
  const { tSafe } = usePayLabels();
  const money = useMoney();
  const locale = useLocale();
  const [record, setRecord] = useState<TillRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (range: DayRange | null) => {
      setLoading(true);
      try {
        const answer = await apiClient.get<{ record: TillRecord }>(`/api/hr/employees/${employeeId}/till-record`, { query: range ? { from: range.from, to: range.to } : undefined });
        setRecord(answer.record);
        setError(null);
      } catch (failure) {
        setError(describeApiError(failure, tSafe("hr.tillRecord.loadFailed", "The till record could not be loaded")));
      } finally {
        setLoading(false);
      }
    },
    [employeeId, tSafe],
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  const presets = useMemo(() => (record ? tillPresets(record.today, tSafe) : []), [record, tSafe]);
  const when = (iso: string) => {
    try {
      return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(iso));
    } catch {
      return iso.slice(0, 10);
    }
  };

  // No login, nothing at the till: the card stays out of the way.
  if (record && !record.hasLogin) return null;

  return (
    <Card data-testid="hr-till-record-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ReceiptText className="h-4 w-4" />
          {tSafe("hr.tillRecord.title", "Till record")}
        </CardTitle>
        <CardDescription>{tSafe("hr.tillRecord.description", "Drawers they closed, sales they voided and refunds they gave.")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {error ? <p className="text-muted-foreground text-sm">{error}</p> : null}
        {!record ? (
          error ? null : (
            <div className="text-muted-foreground flex items-center gap-2 text-sm">
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
          )
        ) : !record.allowed ? (
          <p className="text-muted-foreground text-sm">{tSafe("hr.tillRecord.noAccess", "The till record takes the permission to view sales.")}</p>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <div className="w-full sm:w-64">
                <PeriodPicker
                  presets={presets}
                  activePresetId={presetOfDays(presets, record)?.id}
                  value={{ from: record.from, to: record.to }}
                  today={record.today}
                  onSelectPreset={(preset) => void load({ from: preset.from, to: preset.to })}
                  onApplyRange={(range) => void load(range)}
                  triggerClassName={PERIOD_FIELD_TRIGGER}
                />
              </div>
              {loading ? <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" /> : null}
            </div>
            <StatStrip>
              <StatStripCell
                label={tSafe("hr.tillRecord.drawers", "Drawers closed")}
                value={String(record.drawers.closed)}
                hint={tSafe("hr.tillRecord.offCount", "{short} short · {over} over", { short: record.drawers.short, over: record.drawers.over })}
              />
              <StatStripCell label={tSafe("hr.tillRecord.shortTotal", "Short in all")} value={money(record.drawers.shortTotal)} />
              <StatStripCell label={tSafe("hr.tillRecord.sales", "Sales rung up")} value={String(record.sales.count)} />
              <StatStripCell label={tSafe("hr.tillRecord.voids", "Sales voided")} value={String(record.sales.voided)} />
              <StatStripCell label={tSafe("hr.tillRecord.refunds", "Refunds")} value={String(record.refunds.count)} hint={money(record.refunds.amount)} />
            </StatStrip>
            {record.offCounts.length > 0 ? (
              <div className="space-y-1">
                <p className="text-sm font-medium">{tSafe("hr.tillRecord.latestOff", "Latest drawers off the count")}</p>
                <ul className="space-y-0.5 text-sm">
                  {record.offCounts.map((drawer) => (
                    <li key={drawer.sessionId} className="flex justify-between gap-2">
                      {hasPermission(permissions, "sales.view") ? (
                        <Link href={`/sales/register-sessions/${drawer.sessionId}`} className="font-mono hover:underline">
                          {drawer.number}
                        </Link>
                      ) : (
                        <span className="font-mono">{drawer.number}</span>
                      )}
                      <span className="text-muted-foreground">{when(drawer.closedAt)}</span>
                      <span className={drawer.variance < 0 ? "text-destructive tabular-nums" : "tabular-nums"}>{money(drawer.variance)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
