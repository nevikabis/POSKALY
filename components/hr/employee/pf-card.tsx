"use client";

import { useState, type ReactNode } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { useMoney } from "@/components/accounting/accounting-ui";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-field";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { EmployeeStatutory } from "@/lib/hr/statutory";
import { useEmployeeStatutory, useStatutoryText } from "./statutory-ui";

/**
 * On the Pay tab: provident fund membership and balance (docs/HRM2_PLAN.md
 * §4.8, Q19). Their first day as a member (the rule's, or one set by hand
 * with `hr.manage_statutory`), both shares, how much of the business's share
 * is theirs today, and the ledger. Shown while the fund is switched on.
 */
export function EmployeePfCard({ employeeId, permissions }: EmployeeTabProps): ReactNode {
  const text = useStatutoryText();
  const { tSafe } = text;
  const money = useMoney();
  const { allowed, data, setData, failed } = useEmployeeStatutory(employeeId, permissions);
  const [editing, setEditing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const requestKey = useRequestKey("pf-member-from");
  if (!allowed) return null;
  const pf = data?.pf ?? null;

  const save = async (memberFrom: string | null) => {
    setSaving(true);
    try {
      const answer = await apiClient.patch<{ statutory: EmployeeStatutory }>(
        `/api/hr/employees/${employeeId}/statutory`,
        { memberFrom },
        { headers: { "Idempotency-Key": requestKey.current() } },
      );
      requestKey.settle();
      setData(answer.statutory);
      setEditing(null);
      toast.success(tSafe("hr.pf.memberSaved", "Membership saved"));
    } catch (error) {
      requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.pf.saveFailed", "Not saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card data-testid="hr-employee-pf">
      <CardHeader>
        <CardTitle>{tSafe("hr.pf.cardTitle", "Provident fund")}</CardTitle>
        <CardDescription>
          {pf?.heldBy === "business"
            ? tSafe("hr.pf.heldByBusiness", "The business keeps the fund and pays it back on their final pay run.")
            : tSafe("hr.pf.heldByFund", "A separate fund holds the money; posify keeps the record.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {failed ? (
          <p className="text-sm text-muted-foreground">{tSafe("hr.pf.failed", "The provident fund could not be loaded.")}</p>
        ) : !data ? (
          <Skeleton className="h-20 w-full" />
        ) : !pf ? null : (
          <>
            <StatStrip>
              <StatStripCell
                label={tSafe("hr.pf.memberFrom", "Member from")}
                value={pf.memberFrom ? text.day(pf.memberFrom) : tSafe("hr.pf.notMember", "Not a member")}
                hint={pf.memberFromSetByHand ? tSafe("hr.pf.setByHand", "set by hand") : tSafe("hr.pf.byRule", "by the rule")}
              />
              <StatStripCell label={tSafe("hr.pf.ownShare", "Own share")} value={money(pf.employee)} />
              <StatStripCell label={tSafe("hr.pf.businessShare", "Business's share")} value={money(pf.employer)} />
              <StatStripCell label={tSafe("hr.pf.total", "Balance")} value={money(pf.total)} strong />
              <StatStripCell label={tSafe("hr.pf.vestedToday", "Vested today")} value={text.percent(pf.vestedPercent)} hint={text.years(pf.serviceYears)} />
            </StatStrip>

            {data.canManage ? (
              editing === null ? (
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => setEditing(pf.memberFrom ?? data.today)}>
                    {tSafe("hr.pf.changeMemberFrom", "Change membership date")}
                  </Button>
                  {pf.memberFromSetByHand ? (
                    <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => void save(null)}>
                      {tSafe("hr.pf.useRule", "Use the rule ({day})", { day: pf.ruleMemberFrom ? text.day(pf.ruleMemberFrom) : tSafe("hr.pf.notYet", "not yet") })}
                    </Button>
                  ) : null}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <DateField id="pf-member-from" value={editing} yearPicker onChange={setEditing} disabled={saving} />
                  <Button type="button" size="sm" disabled={saving || !editing} onClick={() => void save(editing)}>
                    {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
                    {tSafe("hr.pf.save", "Save")}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => setEditing(null)}>
                    {tSafe("hr.pf.cancel", "Cancel")}
                  </Button>
                </div>
              )
            ) : null}

            {pf.history.length > 0 ? (
              <TableFrame>
                <TableHeader>
                  <TableRow>
                    <TableHead>{tSafe("hr.pf.day", "Day")}</TableHead>
                    <TableHead>{tSafe("hr.pf.what", "What")}</TableHead>
                    <TableHead className="text-right">{tSafe("hr.pf.amount", "Amount")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pf.history.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="whitespace-nowrap">{text.day(row.day)}</TableCell>
                      <TableCell>
                        {text.pfKind(row.kind)}
                        {row.share ? ` · ${row.share === "employer" ? tSafe("hr.pf.businessShare", "Business's share") : tSafe("hr.pf.ownShare", "Own share")}` : null}
                        {row.note ? <span className="block text-xs text-muted-foreground">{row.note}</span> : null}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{money(row.amount)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </TableFrame>
            ) : (
              <p className="text-sm text-muted-foreground">{tSafe("hr.pf.noHistory", "Nothing in the fund yet: an approved pay run adds both shares.")}</p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
