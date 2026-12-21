"use client";

import type { ReactNode } from "react";
import { useMoney } from "@/components/accounting/accounting-ui";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useEmployeeStatutory, useStatutoryText } from "./statutory-ui";

/**
 * On the Pay tab: the gratuity worked out to today (docs/HRM2_PLAN.md §4.9,
 * Q20): their service, their basic pay, what they would be owed leaving
 * today (nothing short of the minimum years) and, with the monthly provision,
 * what is provided for it and the ledger. Shown while gratuity is on.
 */
export function EmployeeGratuityCard({ employeeId, permissions }: EmployeeTabProps): ReactNode {
  const text = useStatutoryText();
  const { tSafe } = text;
  const money = useMoney();
  const { allowed, data, failed } = useEmployeeStatutory(employeeId, permissions);
  if (!allowed) return null;
  const gratuity = data?.gratuity ?? null;
  const short = gratuity !== null && gratuity.serviceYears < gratuity.minYears;

  return (
    <Card data-testid="hr-employee-gratuity">
      <CardHeader>
        <CardTitle>{tSafe("hr.gratuity.cardTitle", "Gratuity")}</CardTitle>
        <CardDescription>{tSafe("hr.gratuity.cardHint", "Worked out on their last basic pay and their years of service, and paid on their final pay run.")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {failed ? (
          <p className="text-sm text-muted-foreground">{tSafe("hr.gratuity.failed", "The gratuity could not be loaded.")}</p>
        ) : !data ? (
          <Skeleton className="h-20 w-full" />
        ) : !gratuity ? null : (
          <>
            <StatStrip>
              <StatStripCell label={tSafe("hr.gratuity.service", "Service")} value={text.years(gratuity.serviceYears)} hint={tSafe("hr.gratuity.counted", "{years} counted", { years: Math.round(gratuity.countedYears * 100) / 100 })} />
              <StatStripCell label={tSafe("hr.gratuity.basic", "Basic pay a month")} value={money(gratuity.monthlyBasic)} />
              <StatStripCell
                label={tSafe("hr.gratuity.dueToday", "Due if they left today")}
                value={money(gratuity.amount)}
                hint={short ? tSafe("hr.gratuity.short", "needs {years} years", { years: gratuity.minYears }) : undefined}
                strong
              />
              {gratuity.provision || gratuity.provided !== 0 ? (
                <StatStripCell label={tSafe("hr.gratuity.provided", "Provided")} value={money(gratuity.provided)} hint={tSafe("hr.gratuity.builtUp", "{amount} built up", { amount: money(gratuity.builtUp) })} />
              ) : null}
            </StatStrip>
            {gratuity.history.length > 0 ? (
              <TableFrame>
                <TableHeader>
                  <TableRow>
                    <TableHead>{tSafe("hr.pf.day", "Day")}</TableHead>
                    <TableHead>{tSafe("hr.pf.what", "What")}</TableHead>
                    <TableHead className="text-right">{tSafe("hr.pf.amount", "Amount")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {gratuity.history.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="whitespace-nowrap">{text.day(row.day)}</TableCell>
                      <TableCell>
                        {text.gratuityKind(row.kind)}
                        {row.note ? <span className="block text-xs text-muted-foreground">{row.note}</span> : null}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{money(row.amount)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </TableFrame>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
