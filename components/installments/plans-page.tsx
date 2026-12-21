"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarRange } from "@/components/icons/i/calendar-range";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Plus } from "@/components/icons/i/plus";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { TableFrame } from "@/components/common/table-frame";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { frequencyWord, num, useSay } from "./format";
import { createPlan, duplicatePlan, listPlans, setPlanStatus, type Plan } from "./installments-client";
import { GatedBody, LicenceBanner, useInstallmentGate } from "./licence-gate";
import { LoadError, PageFrame } from "./parts";

type Load = { state: "loading" } | { state: "error"; message: string; status?: number } | { state: "ready"; items: Plan[] };

/**
 * IN12 Installment plans (`/installments/plans`, A1): the templates contracts are made from. Opens the editor at Review; a plan in
 * use is archived, never deleted. Needs `installments.approve` (the nearest rule: plans and settings have no permission of their
 * own). New business: "New plan", Duplicate and "Add the three common plans" are removed once the licence lapsed (IN15).
 */
export function PlansPage() {
  const say = useSay();
  const router = useRouter();
  const fp = useCurrencyFormatter();
  const gate = useInstallmentGate();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const read = useCallback(() => {
    listPlans({ status: "all" })
      .then((page) => setLoad({ state: "ready", items: page.items }))
      .catch((error) => setLoad({ state: "error", message: describeApiError(error, ""), ...(error?.status ? { status: error.status as number } : {}) }));
  }, []);
  useEffect(read, [read]);

  const addCommon = async () => {
    setBusy(true);
    try {
      for (const count of [3, 6, 12]) {
        await createPlan({ name: say("plans.common", "{n} monthly payments", { n: count }), paymentCount: count, frequency: "monthly", downPercent: "25", feeKind: "none" });
      }
      read();
    } catch (error) {
      toast.error(describeApiError(error, say("plans.saveFailed", "Could not save this plan")));
    } finally {
      setBusy(false);
    }
  };
  const act = async (action: () => Promise<unknown>) => {
    try {
      await action();
      read();
    } catch (error) {
      toast.error(describeApiError(error, say("plans.saveFailed", "Could not save this plan")));
    }
  };
  const newButton = gate.licenceOpen ? <Button asChild><Link href="/installments/plans/new"><Plus className="me-1.5 size-4" aria-hidden />{say("plans.new", "New plan")}</Link></Button> : undefined;
  const items = load.state === "ready" ? load.items : [];

  return (
    <PageFrame width={1480} testid="installment-plans">
      <PageHeader title={`${say("plans.title", "Installment plans")}${load.state === "ready" ? ` ${items.length}` : ""}`} description={say("plans.line", "Templates for the down payment, number of payments and charges.")} primary={newButton} />
      <LicenceBanner licence={gate.licence} />
      <GatedBody gate={gate}>
        {load.state === "error" ? (
          <LoadError message={load.message} {...(load.status !== undefined ? { status: load.status } : {})} onRetry={read} what={say("plans.what", "plans")} />
        ) : load.state === "loading" ? (
          <div className="space-y-2" aria-busy="true">{[0, 1, 2, 3].map((row) => <Skeleton key={row} className="h-11 w-full" />)}</div>
        ) : items.length === 0 ? (
          <EmptyState
            kind="empty"
            icon={<CalendarRange />}
            title={say("plans.empty", "No plans yet")}
            description={say("plans.emptyHelp", "Make a plan before selling on installments. Most shops start with 3, 6 and 12 monthly payments.")}
            primary={newButton}
            secondary={gate.licenceOpen ? <Button variant="outline" disabled={busy} onClick={() => void addCommon()}>{say("plans.addCommon", "Add the three common plans")}</Button> : undefined}
          />
        ) : (
          <TableFrame tableClassName="min-w-[900px]">
            <TableHeader>
              <TableRow>
                <TableHead>{say("col.plan", "Plan")}</TableHead>
                <TableHead>{say("plans.col.payments", "Payments")}</TableHead>
                <TableHead>{say("plans.col.down", "Down payment")}</TableHead>
                <TableHead>{say("plans.col.fee", "Fee")}</TableHead>
                <TableHead>{say("plans.col.totals", "For totals")}</TableHead>
                <TableHead className="text-end">{say("plans.col.contracts", "Contracts")}</TableHead>
                <TableHead>{say("col.status", "Status")}</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((plan) => (
                <TableRow key={plan.id} className="cursor-pointer" onClick={() => router.push(`/installments/plans/${plan.id}`)} data-testid="plan-row">
                  <TableCell><span className="block text-body font-medium">{plan.name}</span>{plan.description ? <span className="block max-w-[260px] truncate text-small text-ink-3">{plan.description}</span> : null}</TableCell>
                  <TableCell>{frequencyWord(say, plan.frequency, plan.paymentCount)}</TableCell>
                  <TableCell className="text-small">{num(plan.downPercent) > 0 ? `${num(plan.downPercent)}%${num(plan.downMinimum) > 0 ? `, ${say("plans.atLeast", "at least {amount}", { amount: fp(num(plan.downMinimum)) })}` : ""}` : say("record.none", "None")}</TableCell>
                  <TableCell className="text-small">{plan.feeKind === "none" ? say("record.none", "None") : plan.feeKind === "fixed" ? fp(num(plan.feeAmount)) : `${num(plan.feePercent)}%`}</TableCell>
                  <TableCell className="text-small">{plan.minTotal || plan.maxTotal ? `${plan.minTotal ? fp(num(plan.minTotal)) : "–"}–${plan.maxTotal ? fp(num(plan.maxTotal)) : "–"}` : say("plans.anyTotal", "Any total")}</TableCell>
                  <TableCell className="text-end tabular-nums">{plan.contracts}</TableCell>
                  <TableCell>
                    <span className="inline-flex items-center gap-1.5 text-small"><span aria-hidden className={`size-2 rounded-full ${plan.status === "active" ? "bg-status-success" : "bg-ink-3"}`} />{plan.status === "active" ? say("plans.active", "Active") : say("plans.archived", "Archived")}</span>
                  </TableCell>
                  <TableCell onClick={(event) => event.stopPropagation()}>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={say("rowActions", "Actions for {ref}", { ref: plan.name })}><MoreHorizontal className="size-4" aria-hidden /></Button></DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {gate.licenceOpen ? <DropdownMenuItem onSelect={() => void act(() => duplicatePlan(plan.id))}>{say("plans.duplicate", "Duplicate")}</DropdownMenuItem> : null}
                        <DropdownMenuItem onSelect={() => void act(() => setPlanStatus(plan.id, plan.status === "active" ? "archived" : "active"))}>{plan.status === "active" ? say("plans.archive", "Archive") : say("plans.restore", "Bring back")}</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>
        )}
      </GatedBody>
    </PageFrame>
  );
}
