"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Landmark } from "@/components/icons/i/landmark";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Undo2 } from "@/components/icons/i/undo-2";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { dashboardDayPresets, PeriodPicker, presetOfDays, type DayRange } from "@/components/common/period-picker";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import { ReverseReasonDialog } from "@/components/banking/fund-transfers-list";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useRouter } from "@/hooks/use-locale-navigation";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import { PAY_RUN_KINDS, PAY_RUN_STATUSES, type PayRunKind, type PayRunStatus } from "@/lib/hr/hr-values";
import type { PayRunFormOptions, PayRunList, PayRunSummary } from "@/lib/hr/pay-runs";
import type { LiabilityFormOptions, LiabilityPaymentList } from "@/lib/hr/payroll-liabilities";
import { cn } from "@/lib/utils";
import { BonusBadge } from "./bonus-ui";
import { LiabilityPaymentDialog, NewPayRunDialog } from "./pay-run-dialogs";
import { RUN_STATUS_BADGE, usePayRunLabels, usePeriodText } from "./pay-run-ui";
import { MUTED_BADGE } from "./pay-ui";

/**
 * HR → Payroll → Pay runs (docs/HRM_PLAN.md P24–P26): every pay run, newest
 * period first; a row opens its page. Below, the payments of what payroll
 * kept back (tax, pension…) to whom it is owed.
 */
export function PayRunsTab({ permissions, features = [] }: HrContentProps) {
  const { tSafe, money, runStatus, frequency } = usePayRunLabels();
  const periodText = usePeriodText();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [options, setOptions] = useState<PayRunFormOptions | null>(null);
  const [list, setList] = useState<PayRunList | null>(null);
  const [loading, setLoading] = useState(true);
  const [period, setPeriod] = useState<DayRange>({ from: "", to: "" });
  const [status, setStatus] = useState<PayRunStatus | "all">("all");
  // HRM2 (E2): monthly runs or bonus runs, offered while festival bonuses are on.
  const [kind, setKind] = useState<PayRunKind | "all">("all");
  const bonusOn = features.includes("bonus");
  const [search, setSearch] = useState(() => searchParams?.get("search") ?? "");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    let live = true;
    apiClient
      .get<PayRunFormOptions>("/api/hr/pay-runs/form-options")
      .then((answer) => live && setOptions(answer))
      .catch((error) => live && toast.error(describeApiError(error, tSafe("hr.payRuns.loadFailed", "The pay runs could not be loaded"))));
    return () => {
      live = false;
    };
  }, [tSafe]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    const timer = setTimeout(() => {
      apiClient
        .get<PayRunList>("/api/hr/pay-runs", {
          query: { from: period.from || undefined, to: period.to || undefined, status, kind: kind === "all" ? undefined : kind, search: search.trim() || undefined },
        })
        .then((answer) => live && setList(answer))
        .catch((error) => live && toast.error(describeApiError(error, tSafe("hr.payRuns.loadFailed", "The pay runs could not be loaded"))))
        .finally(() => live && setLoading(false));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [period, status, kind, search, tSafe]);

  const presets = useMemo(() => (options ? dashboardDayPresets(options.today, tSafe) : []), [options, tSafe]);
  const rows = list?.items ?? [];
  const open = rows.filter((run) => run.status === "approved" || run.status === "part_paid");
  const header = buildAdminCommerceTableHeader({ title: tSafe("hr.payRuns.title", "Pay runs") });
  const columns: DataTableColumn<PayRunSummary>[] = [
    {
      id: "run",
      header: tSafe("hr.payRuns.period", "Period"),
      cell: (run) => (
        <div data-testid={`pay-run-${run.number}`}>
          <span className={cn("font-medium", run.status === "void" && "text-muted-foreground line-through")}>
            {run.kind === "bonus" ? (run.title ?? run.number) : periodText(run.periodStart, run.periodEnd)}
          </span>
          <span className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
            <span className="font-mono">{run.number}</span>
            {run.kind === "bonus" ? <BonusBadge /> : null}
            <span>· {run.kind === "bonus" ? tSafe("hr.payRuns.payDayIs", "Pay day {day}", { day: run.payDay }) : frequency(run.frequency)}</span>
            <span>· {run.location?.name ?? tSafe("hr.payRuns.everyBranch", "Every branch")}</span>
            <Badge variant="outline" className={RUN_STATUS_BADGE[run.status]}>
              {runStatus(run.status)}
            </Badge>
          </span>
        </div>
      ),
    },
    { id: "people", header: tSafe("hr.payRuns.people", "People"), cell: (run) => run.people, className: "hidden text-right tabular-nums sm:table-cell", headerClassName: "hidden text-right sm:table-cell" },
    { id: "gross", header: tSafe("hr.payRuns.gross", "Gross"), cell: (run) => money(run.gross), className: "hidden text-right tabular-nums md:table-cell", headerClassName: "hidden text-right md:table-cell" },
    { id: "net", header: tSafe("hr.payRuns.net", "Net pay"), cell: (run) => <span className="font-medium">{money(run.net)}</span>, className: "text-right tabular-nums", headerClassName: "text-right" },
    {
      id: "paid",
      header: tSafe("hr.payRuns.paidColumn", "Paid"),
      cell: (run) => (run.status === "draft" || run.status === "in_review" || run.status === "void" ? "—" : money(run.paid)),
      className: "hidden text-right tabular-nums lg:table-cell",
      headerClassName: "hidden text-right lg:table-cell",
    },
  ];

  return (
    <div className="space-y-6" data-testid="hr-pay-runs">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {options ? (
            <PeriodPicker
              presets={presets}
              activePresetId={presetOfDays(presets, period)?.id}
              value={period}
              today={options.today}
              align="start"
              onSelectPreset={(preset) => setPeriod({ from: preset.from, to: preset.to })}
              onApplyRange={setPeriod}
              triggerClassName="h-9 text-sm sm:w-56"
            />
          ) : null}
          <Select value={status} onValueChange={(value) => setStatus(value as PayRunStatus | "all")}>
            <SelectTrigger className="h-9 w-44" aria-label={tSafe("hr.payRuns.statusLabel", "Status")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{tSafe("hr.payRuns.allStatuses", "Every status")}</SelectItem>
              {/* HRM2 (Q8): "In review" only while some approval is on. */}
              {PAY_RUN_STATUSES.filter((value) => value !== "in_review" || features.includes("approvals")).map((value) => (
                <SelectItem key={value} value={value}>
                  {runStatus(value)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {bonusOn ? (
            <Select value={kind} onValueChange={(value) => setKind(value as PayRunKind | "all")}>
              <SelectTrigger className="h-9 w-40" aria-label={tSafe("hr.bonus.kindLabel", "Kind of pay run")} data-testid="pay-run-kind-filter">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{tSafe("hr.bonus.kinds.all", "Every kind")}</SelectItem>
                {/* i18n-keys: hr.bonus.kinds.regular, hr.bonus.kinds.bonus */}
                {PAY_RUN_KINDS.map((value) => (
                  <SelectItem key={value} value={value}>
                    {tSafe(`hr.bonus.kinds.${value}`, value === "bonus" ? "Bonus runs" : "Monthly runs")}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          <Input
            className="h-9 w-44"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={tSafe("hr.payRuns.searchNumber", "Pay run number")}
            aria-label={tSafe("hr.payRuns.searchNumber", "Pay run number")}
          />
          {loading && list ? <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" aria-hidden /> : null}
          {list?.canCreate && options ? (
            <Button type="button" size="sm" className="sm:ml-auto" onClick={() => setCreating(true)} data-testid="pay-run-new">
              <Plus className="mr-1.5 h-4 w-4" />
              {tSafe("hr.payRuns.new", "New pay run")}
            </Button>
          ) : null}
        </div>

        {list ? (
          <StatStrip>
            <StatStripCell label={tSafe("hr.payRuns.count", "Pay runs")} value={String(rows.length)} />
            <StatStripCell label={tSafe("hr.payRuns.drafts", "Drafts")} value={String(rows.filter((run) => run.status === "draft").length)} />
            <StatStripCell
              label={tSafe("hr.payRuns.stillToPay", "Still to pay")}
              value={money(open.reduce((sum, run) => sum + run.net - run.paid, 0))}
              hint={tSafe("hr.payRuns.openRuns", "on {count} approved pay runs", { count: open.length })}
              strong
            />
          </StatStrip>
        ) : null}

        <DataTable
          data={rows}
          columns={columns}
          keyField="id"
          isLoading={!list}
          toolbarLayout={header.toolbarLayout}
          appearance={header.appearance}
          onRowClick={(run) => router.push(`/hr/payroll/${run.id}`)}
          emptyMessage={tSafe("hr.payRuns.empty", "No pay runs yet. A pay run works out everyone's pay for a period from their pay rate, hours, leave, commission and advances.")}
        />
        {list?.truncated ? (
          <p className="text-muted-foreground px-1 text-xs">{tSafe("hr.payRuns.truncated", "Only the latest {count} are shown: choose a shorter period to see the rest.", { count: rows.length })}</p>
        ) : null}
        {!hasPermission(permissions, "hr.run_payroll") ? (
          <p className="text-muted-foreground text-xs">{tSafe("hr.payRuns.viewOnly", "You can see pay runs; making, approving or paying them needs the Run payroll permission.")}</p>
        ) : null}
      </div>

      <LiabilitiesSection />

      {options ? <NewPayRunDialog open={creating} onOpenChange={setCreating} options={options} /> : null}
    </div>
  );
}

/** What payroll kept back and paid out since: the deductions owed and their payments. */
function LiabilitiesSection() {
  const { tSafe, money, account } = usePayRunLabels();
  const [list, setList] = useState<LiabilityPaymentList | null>(null);
  const [options, setOptions] = useState<LiabilityFormOptions | null>(null);
  const [paying, setPaying] = useState(false);
  const [reversing, setReversing] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload((value) => value + 1), []);

  useEffect(() => {
    let live = true;
    apiClient
      .get<LiabilityPaymentList>("/api/hr/payroll-liabilities")
      .then((answer) => live && setList(answer))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [reload]);

  useEffect(() => {
    if (!list?.canCreate || options) return;
    apiClient
      .get<LiabilityFormOptions>("/api/hr/payroll-liabilities/form-options")
      .then(setOptions)
      .catch(() => undefined);
  }, [list?.canCreate, options]);

  const reverse = async (reason: string, requestKey: string) => {
    if (!reversing) return false;
    try {
      await apiClient.post(`/api/hr/payroll-liabilities/${reversing}/reverse`, { reason }, { headers: { "Idempotency-Key": requestKey } });
      toast.success(tSafe("hr.payRuns.paymentReversed", "The payment was reversed"));
      refresh();
      return true;
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.payRuns.reverseFailed", "It was not reversed")));
      return false;
    }
  };

  if (!list) return null;
  return (
    <div className="space-y-2" data-testid="payroll-liabilities">
      <div className="flex flex-wrap items-center gap-2">
        <div>
          <p className="font-medium">{tSafe("hr.payRuns.liabilitiesTitle", "Deductions paid out")}</p>
          <p className="text-muted-foreground text-xs">
            {list.owed !== null
              ? tSafe("hr.payRuns.liabilitiesOwed", "Payroll deductions payable holds {owed}: tax, pension or insurance kept back and not paid out yet.", { owed: money(list.owed) })
              : tSafe("hr.payRuns.liabilitiesHint", "Tax, pension or insurance the pay runs kept back, paid to whom it is owed.")}
          </p>
        </div>
        {list.canCreate && options ? (
          <Button type="button" size="sm" variant="outline" className="sm:ml-auto" onClick={() => setPaying(true)} data-testid="payroll-liability-new">
            <Landmark className="mr-1.5 h-4 w-4" />
            {tSafe("hr.payRuns.liabilityTitle", "Pay out deductions")}
          </Button>
        ) : null}
      </div>
      {list.items.length === 0 ? (
        <p className="text-muted-foreground text-sm">{tSafe("hr.payRuns.noLiabilities", "Nothing paid out yet.")}</p>
      ) : (
        <TableFrame>
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("hr.payRuns.paidOn", "Paid on")}</TableHead>
              <TableHead className="hidden sm:table-cell">{tSafe("hr.payRuns.liabilityAccount", "Held in")}</TableHead>
              <TableHead className="hidden md:table-cell">{tSafe("hr.payRuns.paidFrom", "Paid from")}</TableHead>
              <TableHead className="text-right">{tSafe("hr.payRuns.amount", "Amount")}</TableHead>
              <TableHead className="w-[1%]">
                <span className="sr-only">{tSafe("common.actions", "Actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.items.map((payment) => {
              const reversed = payment.status === "reversed";
              return (
                <TableRow key={payment.id}>
                  <TableCell className="align-top whitespace-normal">
                    <span className={cn("tabular-nums", reversed && "text-muted-foreground line-through")}>
                      {payment.number} · {payment.day}
                    </span>
                    {payment.reference ? <span className="text-muted-foreground block text-xs">{payment.reference}</span> : null}
                    {reversed ? (
                      <Badge variant="outline" className={cn("mt-1", MUTED_BADGE)}>
                        {tSafe("hr.payRuns.reversed", "Reversed")}
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell className="hidden align-top whitespace-normal sm:table-cell">{account(payment.liability)}</TableCell>
                  <TableCell className="hidden align-top whitespace-normal md:table-cell">{account(payment.account)}</TableCell>
                  <TableCell className={cn("text-right align-top tabular-nums", reversed && "text-muted-foreground line-through")}>{money(payment.amount)}</TableCell>
                  <TableCell className="align-top">
                    {payment.can.reverse ? (
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => setReversing(payment.id)}
                        aria-label={tSafe("hr.payRuns.reverse", "Reverse")}
                        title={tSafe("hr.payRuns.reverse", "Reverse")}
                      >
                        <Undo2 className="h-4 w-4" />
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </TableFrame>
      )}
      {options ? <LiabilityPaymentDialog open={paying} onOpenChange={setPaying} options={options} owed={list.owed} onDone={refresh} /> : null}
      <ReverseReasonDialog
        open={reversing !== null}
        onOpenChange={(open) => (open ? null : setReversing(null))}
        title={tSafe("hr.payRuns.reversePaymentTitle", "Reverse this payment?")}
        description={tSafe("hr.payRuns.reverseLiabilityBody", "Its journal is undone by a mirror one, dated now, and the deductions are owed again.")}
        confirmLabel={tSafe("hr.payRuns.reverse", "Reverse")}
        onConfirm={reverse}
      />
    </div>
  );
}
