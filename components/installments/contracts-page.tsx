"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale } from "next-intl";
import { CalendarRange } from "@/components/icons/i/calendar-range";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Plus } from "@/components/icons/i/plus";
import { Search } from "@/components/icons/i/search";
import { Wallet } from "@/components/icons/i/wallet";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { TableFrame } from "@/components/common/table-frame";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { StatusMark } from "@/components/patterns/status-mark";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { useBranches } from "@/components/jobs/job-pickers";
import { RecordPaymentDialog, type ContractRef } from "./contract-dialogs";
import { dueNote, formatDay, frequencyWord, num, useSay } from "./format";
import { listContracts, listPlans, type ContractRow, type Plan } from "./installments-client";
import { GatedBody, LicenceBanner, useInstallmentGate } from "./licence-gate";
import { LoadError, PageFrame } from "./parts";
import { INSTALLMENT_CONTRACT_STATES, INSTALLMENT_CONTRACT_WORDS } from "./statuses";

type Tab = "all" | "awaiting_deposit" | "current" | "late" | "defaulted" | "closed";
type Load = { state: "loading" } | { state: "error"; message: string; status?: number } | { state: "ready" };

/**
 * IN1 Contracts (`/installments`, A1 · K0): every installment contract and what is still owed. Tabs with counts (Late is the one
 * that matters), search, Plan, Branch and Next due filters; a row opens IN2 and offers Record payment and Send payment link.
 * Needs `installments.view`; "New application" `installments.sell`; row actions `installments.collect`; IN15's gate replaces the
 * body while no licence is recorded and removes "New application" once it lapsed.
 */
export function ContractsPage({ canSell, canCollect }: { canSell: boolean; canCollect: boolean }) {
  const say = useSay();
  const locale = useLocale();
  const router = useRouter();
  const fp = useCurrencyFormatter();
  const gate = useInstallmentGate();
  const branches = useBranches();
  const [tab, setTab] = useState<Tab>("all");
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [planId, setPlanId] = useState("");
  const [locationId, setLocationId] = useState("");
  const [dueTo, setDueTo] = useState("");
  const [plans, setPlans] = useState<Plan[]>([]);
  const [items, setItems] = useState<ContractRow[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [cursor, setCursor] = useState<string | null>(null);
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [paying, setPaying] = useState<ContractRef | null>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => setDebounced(search), 250);
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    };
  }, [search]);
  useEffect(() => {
    listPlans({ status: "all" }).then((page) => setPlans(page.items)).catch(() => setPlans([]));
  }, []);

  const filters = { tab, ...(debounced.trim() ? { search: debounced.trim() } : {}), ...(planId ? { planId } : {}), ...(locationId ? { locationId } : {}), ...(dueTo ? { dueTo } : {}) };
  const filterKey = JSON.stringify(filters);
  const read = useCallback(
    (more: string | null) => {
      if (!more) setLoad((current) => (current.state === "ready" ? current : { state: "loading" }));
      listContracts({ ...(JSON.parse(filterKey) as typeof filters), ...(more ? { cursor: more } : {}) })
        .then((page) => {
          setItems((current) => (more ? [...current, ...page.items] : page.items));
          setCounts(page.counts);
          setCursor(page.nextCursor);
          setLoad({ state: "ready" });
        })
        .catch((error) => setLoad({ state: "error", message: describeApiError(error, ""), ...(error?.status ? { status: error.status as number } : {}) }));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filterKey],
  );
  useEffect(() => read(null), [read]);

  const filtered = Boolean(debounced.trim() || planId || locationId || dueTo);
  const clear = () => {
    setSearch("");
    setPlanId("");
    setLocationId("");
    setDueTo("");
  };
  const ref = (row: ContractRow): ContractRef => ({ id: row.id, number: row.number, customerName: row.customerName });
  const total = counts.all ?? 0;
  const reloadAll = () => read(null);
  const newApplication = canSell && gate.licenceOpen ? (
    <Button asChild data-testid="installments-new"><Link href="/installments/applications/new"><Plus className="me-1.5 size-4" aria-hidden />{say("contracts.new", "New application")}</Link></Button>
  ) : undefined;

  return (
    <PageFrame width={1480} testid="installments-page">
      <PageHeader
        title={`${say("contracts.title", "Installments")}${counts.all !== undefined ? ` ${total}` : ""}`}
        description={say("contracts.line", "Contracts sold on installments and what is still owed.")}
        primary={newApplication}
      />
      <LicenceBanner licence={gate.licence} />
      <GatedBody gate={gate}>
        <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
          <UnderlineTabsList>
            <UnderlineTabsTrigger value="all" count={counts.all}>{say("contracts.tabs.all", "All")}</UnderlineTabsTrigger>
            <UnderlineTabsTrigger value="awaiting_deposit" count={counts.awaiting_deposit}>{say("contracts.tabs.awaiting", "Waiting for down payment")}</UnderlineTabsTrigger>
            <UnderlineTabsTrigger value="current" count={counts.current}>{say("contracts.tabs.current", "Current")}</UnderlineTabsTrigger>
            <UnderlineTabsTrigger value="late" count={counts.late}>{say("contracts.tabs.late", "Late")}</UnderlineTabsTrigger>
            <UnderlineTabsTrigger value="defaulted" count={counts.defaulted}>{say("contracts.tabs.defaulted", "Defaulted")}</UnderlineTabsTrigger>
            <UnderlineTabsTrigger value="closed" count={counts.closed}>{say("contracts.tabs.closed", "Closed")}</UnderlineTabsTrigger>
          </UnderlineTabsList>
        </Tabs>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1 sm:max-w-sm">
            <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
            <Input className="ps-9" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={say("contracts.search", "Search by contract, customer or phone")} aria-label={say("contracts.search", "Search by contract, customer or phone")} data-testid="installments-search" />
          </div>
          <NativeSelect value={planId} onChange={(event) => setPlanId(event.target.value)} className="w-44" aria-label={say("contracts.plan", "Plan")}>
            <option value="">{say("contracts.plan", "Plan")}</option>
            {plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
          </NativeSelect>
          {branches.length > 1 ? (
            <NativeSelect value={locationId} onChange={(event) => setLocationId(event.target.value)} className="w-44" aria-label={say("contracts.branch", "Branch")}>
              <option value="">{say("contracts.branch", "Branch")}</option>
              {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
            </NativeSelect>
          ) : null}
          <div className="w-44"><DateField clearable value={dueTo} onChange={setDueTo} placeholder={say("contracts.dueBy", "Next due by")} /></div>
        </div>

        {load.state === "error" ? (
          <LoadError message={load.message} {...(load.status !== undefined ? { status: load.status } : {})} onRetry={reloadAll} what={say("contracts.what", "contracts")} />
        ) : load.state === "loading" ? (
          <div className="space-y-2" aria-busy="true">{[0, 1, 2, 3, 4, 5, 6, 7].map((row) => <Skeleton key={row} className="h-11 w-full max-sm:h-15" />)}</div>
        ) : items.length === 0 ? (
          filtered ? (
            <EmptyState kind="filtered" icon={<Search />} title={say("contracts.noMatch", "No contracts match these filters")} primary={<Button variant="outline" onClick={clear}>{say("clearFilters", "Clear filters")}</Button>} />
          ) : (
            <EmptyState
              kind="empty"
              icon={<CalendarRange />}
              title={say("contracts.empty", "No installment contracts yet")}
              description={say("contracts.emptyHelp", "Contracts appear here when you sell on installments at the till or approve an application.")}
              primary={newApplication}
              secondary={plans.length === 0 && gate.licenceOpen ? <Button asChild variant="outline"><Link href="/installments/plans">{say("contracts.setUpPlans", "Set up plans")}</Link></Button> : undefined}
            />
          )
        ) : (
          <>
            {/* Below sm the rows fold as a DataTable's do (globals.css, `data-phone-fold`). */}
            <TableFrame tableClassName="min-w-[900px]" data-phone-fold="">
              <TableHeader role="rowgroup">
                <TableRow role="row">
                  <TableHead role="columnheader">{say("col.contract", "Contract")}</TableHead>
                  <TableHead role="columnheader">{say("col.customer", "Customer")}</TableHead>
                  <TableHead role="columnheader">{say("col.plan", "Plan")}</TableHead>
                  <TableHead role="columnheader" className="text-end">{say("col.balance", "Balance")}</TableHead>
                  <TableHead role="columnheader">{say("col.nextDue", "Next due")}</TableHead>
                  <TableHead role="columnheader">{say("col.status", "Status")}</TableHead>
                  <TableHead role="columnheader" className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody role="rowgroup">
                {items.map((row) => {
                  const note = row.nextDueOn ? dueNote(say, row.nextDueOn, row.daysLate) : null;
                  const late = row.status === "late" || row.status === "defaulted";
                  return (
                    <TableRow role="row" key={row.id} className="cursor-pointer" onClick={() => router.push(`/installments/${row.id}`)} data-testid="installment-row">
                      <TableCell role="cell" data-phone="sub" data-phone-sub={3}>
                        <span className="block shrink-0 font-mono text-small">{row.number}</span>
                        <span className="block max-w-[260px] truncate text-small text-ink-3 max-sm:before:content-[',_']">{row.goodsLabel}{row.goodsCount > 1 ? ` · ${say("contracts.items", "{n} items", { n: row.goodsCount })}` : ""}</span>
                      </TableCell>
                      <TableCell role="cell" data-phone="title">
                        <span className="flex items-center gap-2">
                          <span aria-hidden data-cell-mark="" className="flex size-8 shrink-0 items-center justify-center rounded-full bg-action-soft text-caption font-semibold text-action-ink">{row.customerName.slice(0, 1).toUpperCase()}</span>
                          <span className="min-w-0"><span className="block truncate text-body">{row.customerName}</span>{row.customerPhone ? <span className="block text-small text-ink-3 max-sm:hidden">{row.customerPhone}</span> : null}</span>
                        </span>
                      </TableCell>
                      <TableCell role="cell" className="text-body">{frequencyWord(say, row.planLabel.frequency, row.planLabel.count)}</TableCell>
                      <TableCell role="cell" data-phone="endSub" className={`text-end tabular-nums ${late ? "font-semibold" : ""}`}>{fp(num(row.balance))}</TableCell>
                      <TableCell role="cell">
                        {row.nextDueOn ? (
                          <>
                            <span className="block text-body">{formatDay(row.nextDueOn, locale)}</span>
                            {note ? <span className={`block text-small ${note.late ? "text-status-danger-ink" : "text-ink-3"}`}>{note.text}</span> : null}
                          </>
                        ) : <span className="text-ink-3">–</span>}
                      </TableCell>
                      <TableCell role="cell" data-phone="end">
                        <StatusMark
                          entry={INSTALLMENT_CONTRACT_STATES[row.status]}
                          look="cell"
                          label={say(`status.${statusKey(row.status)}`, INSTALLMENT_CONTRACT_WORDS[row.status])}
                          {...(row.status === "late" && row.daysLate > 0 ? { detail: ` · ${say("contracts.days", "{n} days", { n: row.daysLate })}` } : {})}
                        />
                      </TableCell>
                      <TableCell role="cell" data-phone="menu" onClick={(event) => event.stopPropagation()}>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" aria-label={say("rowActions", "Actions for {ref}", { ref: row.number })}><MoreHorizontal className="size-4" aria-hidden /></Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => router.push(`/installments/${row.id}`)}>{say("contracts.open", "Open")}</DropdownMenuItem>
                            {canCollect && row.status !== "paid" && row.status !== "written_off" && row.status !== "cancelled" ? (
                              <>
                                <DropdownMenuItem onSelect={() => setPaying(ref(row))}><Wallet className="me-2 size-4" aria-hidden />{say("contracts.recordPayment", "Record payment")}</DropdownMenuItem>
                              </>
                            ) : null}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </TableFrame>
            <div className="flex items-center justify-between text-small text-ink-2">
              <span>{say("contracts.shown", "{n} shown", { n: items.length })}</span>
              {cursor ? <Button variant="outline" size="sm" onClick={() => read(cursor)}>{say("loadMore", "Load more")}</Button> : null}
            </div>
          </>
        )}
      </GatedBody>
      {paying ? <RecordPaymentDialog contract={paying} open onClose={() => setPaying(null)} onDone={reloadAll} /> : null}
    </PageFrame>
  );
}

/** The catalogue key for a contract state. */
export function statusKey(status: string): string {
  return status.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}
