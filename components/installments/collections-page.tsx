"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "next-intl";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { Phone } from "@/components/icons/i/phone";
import { PhoneCall } from "@/components/icons/i/phone-call";
import { Search } from "@/components/icons/i/search";
import { Wallet } from "@/components/icons/i/wallet";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { TableFrame } from "@/components/common/table-frame";
import { KanbanBoard, type KanbanCardData, type KanbanColumn } from "@/components/patterns/kanban-board";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { LogCallDialog, RecordPaymentDialog, type ContractRef } from "./contract-dialogs";
import { formatDay, num, useSay } from "./format";
import { getCollections, listPlans, type CollectionItem, type CollectionsAnswer, type Plan } from "./installments-client";
import { GatedBody, LicenceBanner, useInstallmentGate } from "./licence-gate";
import { LoadError, PageFrame } from "./parts";

const LANES: Array<{ id: CollectionItem["lane"]; word: string; family: KanbanColumn["family"] }> = [
  { id: "due_this_week", word: "Due this week", family: "info" },
  { id: "late_1_7", word: "1–7 days late", family: "warning" },
  { id: "late_8_30", word: "8–30 days late", family: "warning" },
  { id: "late_31_90", word: "31–90 days late", family: "danger" },
  { id: "defaulted", word: "Defaulted", family: "danger" },
];
const OUTCOME_WORDS: Record<string, string> = { reached: "Reached", no_answer: "No answer", wrong_number: "Wrong number", promised: "Promised to pay", refused: "Refused" };

/**
 * IN11 Collections (`/installments/collections`, A1 · K15 read-only): the late contracts by days late, with call notes and promises.
 * The lanes are computed (cards move by themselves as days pass and payments land), so the board is read-only; a card opens
 * its actions (Call, Log a call, Payment link, Record payment, Open contract). Board by default, a table with the same rows.
 * Needs `installments.collect`.
 */
export function CollectionsPage() {
  const say = useSay();
  const locale = useLocale();
  const router = useRouter();
  const fp = useCurrencyFormatter();
  const gate = useInstallmentGate();
  const [view, setView] = useState<"board" | "table">("board");
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [planId, setPlanId] = useState("");
  const [promise, setPromise] = useState(false);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [load, setLoad] = useState<{ state: "loading" } | { state: "error"; message: string; status?: number } | { state: "ready"; data: CollectionsAnswer }>({ state: "loading" });
  const [active, setActive] = useState<CollectionItem | null>(null);
  const [sub, setSub] = useState<null | "call" | "pay">(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setDebounced(search), 250);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [search]);
  useEffect(() => {
    listPlans({ status: "all" }).then((page) => setPlans(page.items)).catch(() => setPlans([]));
  }, []);
  const read = useCallback(() => {
    getCollections({ ...(debounced.trim() ? { search: debounced.trim() } : {}), ...(planId ? { planId } : {}), hasPromise: promise })
      .then((data) => setLoad({ state: "ready", data }))
      .catch((error) => setLoad({ state: "error", message: describeApiError(error, ""), ...(error?.status ? { status: error.status as number } : {}) }));
  }, [debounced, planId, promise]);
  useEffect(read, [read]);

  const items = load.state === "ready" ? load.data.items : [];
  const lanes = load.state === "ready" ? load.data.lanes : {};
  const lateCount = items.filter((item) => item.lane !== "due_this_week").length;
  const columns: KanbanColumn[] = LANES.map((lane) => ({ id: lane.id, title: say(`collections.lane.${lane.id}`, lane.word), family: lane.family, count: lanes[lane.id]?.count ?? 0, ...(num(lanes[lane.id]?.lateTotal) > 0 ? { total: fp(num(lanes[lane.id]?.lateTotal)) } : {}) }));
  const cards: KanbanCardData[] = useMemo(
    () =>
      items.map((item) => ({
        id: item.id,
        columnId: item.lane,
        reference: item.number,
        title: item.customerName,
        meta: `${item.customerPhone ?? ""}${item.customerPhone ? " · " : ""}${fp(num(item.lateAmount))}`,
        ...(item.daysLate > 0 ? { due: { label: say("dueNote.late", "{n} days late", { n: item.daysLate }), family: "danger" as const } } : {}),
        tags: [item.promise ? say("collections.promised", "Promised {date}", { date: formatDay(item.promise.on, locale) }) : "", item.noAnswers > 0 ? say("collections.noAnswer", "No answer ×{n}", { n: item.noAnswers }) : ""].filter(Boolean),
        progress: say("collections.paidOf", "Paid {n} of {total}", { n: item.paidCount, total: item.paymentCount }),
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, fp, locale],
  );
  const ref = (item: CollectionItem): ContractRef => ({ id: item.id, number: item.number, customerName: item.customerName });
  const filtered = Boolean(debounced.trim() || planId || promise);

  return (
    <PageFrame width={1480} testid="installment-collections">
      <PageHeader
        title={`${say("collections.title", "Collections")}${load.state === "ready" ? ` ${lateCount}` : ""}`}
        description={say("collections.line", "Late contracts by days late. Cards move by themselves as days pass and payments land.")}
      />
      <LicenceBanner licence={gate.licence} />
      <GatedBody gate={gate}>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1 sm:max-w-sm">
            <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
            <Input className="ps-9" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={say("contracts.search", "Search by contract, customer or phone")} aria-label={say("contracts.search", "Search by contract, customer or phone")} />
          </div>
          <NativeSelect value={planId} onChange={(event) => setPlanId(event.target.value)} className="w-44" aria-label={say("contracts.plan", "Plan")}>
            <option value="">{say("contracts.plan", "Plan")}</option>
            {plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
          </NativeSelect>
          <label className="flex items-center gap-2 text-small"><Checkbox checked={promise} onCheckedChange={(checked) => setPromise(checked === true)} />{say("collections.hasPromise", "Has a promise")}</label>
          <div role="group" aria-label={say("collections.view", "View")} className="ms-auto inline-flex rounded-field border border-border p-0.5">
            {(["board", "table"] as const).map((mode) => (
              <button key={mode} type="button" aria-pressed={view === mode} onClick={() => setView(mode)} className={`rounded-sm px-3 py-1 text-small ${view === mode ? "bg-muted font-medium" : "text-ink-2"}`}>{mode === "board" ? say("collections.board", "Board") : say("collections.table", "Table")}</button>
            ))}
          </div>
        </div>

        {load.state === "error" ? (
          <LoadError message={load.message} {...(load.status !== undefined ? { status: load.status } : {})} onRetry={read} what={say("collections.what", "collections")} />
        ) : load.state === "loading" ? (
          <div className="grid gap-3 sm:grid-cols-3" aria-busy="true">{[0, 1, 2].map((lane) => <div key={lane} className="space-y-2">{[0, 1, 2].map((card) => <Skeleton key={card} className="h-24 w-full" />)}</div>)}</div>
        ) : items.length === 0 ? (
          filtered ? (
            <EmptyState kind="filtered" icon={<Search />} title={say("contracts.noMatch", "No contracts match these filters")} primary={<Button variant="outline" onClick={() => { setSearch(""); setPlanId(""); setPromise(false); }}>{say("clearFilters", "Clear filters")}</Button>} />
          ) : (
            <EmptyState kind="empty" icon={<CircleCheck />} title={say("collections.none", "No late payments")} description={say("collections.noneHelp", "Every contract is up to date.")} />
          )
        ) : view === "board" ? (
          <KanbanBoard columns={columns} cards={cards} readOnly noun={say("collections.noun", "contracts")} onMove={() => undefined} onOpen={(card) => setActive(items.find((item) => item.id === card.id) ?? null)} />
        ) : (
          <TableFrame tableClassName="min-w-[960px]">
            <TableHeader>
              <TableRow>
                <TableHead>{say("col.contract", "Contract")}</TableHead>
                <TableHead>{say("col.customer", "Customer")}</TableHead>
                <TableHead className="text-end">{say("collections.daysLate", "Days late")}</TableHead>
                <TableHead className="text-end">{say("collections.lateAmount", "Late amount")}</TableHead>
                <TableHead className="text-end">{say("col.balance", "Balance")}</TableHead>
                <TableHead>{say("collections.lastContact", "Last contact")}</TableHead>
                <TableHead>{say("collections.promise", "Promise")}</TableHead>
                <TableHead>{say("col.nextDue", "Next due")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => (
                <TableRow key={item.id} className="cursor-pointer" onClick={() => setActive(item)}>
                  <TableCell className="font-mono text-small">{item.number}</TableCell>
                  <TableCell>{item.customerName}</TableCell>
                  <TableCell className="text-end tabular-nums">{item.daysLate}</TableCell>
                  <TableCell className="text-end tabular-nums">{fp(num(item.lateAmount))}</TableCell>
                  <TableCell className="text-end tabular-nums">{fp(num(item.balance))}</TableCell>
                  <TableCell className="text-small">{item.lastContact ? `${say(`call.outcome.${item.lastContact.outcome}`, OUTCOME_WORDS[item.lastContact.outcome] ?? item.lastContact.outcome)} · ${formatDay(item.lastContact.at, locale)}` : "–"}</TableCell>
                  <TableCell className="text-small">{item.promise ? `${formatDay(item.promise.on, locale)}${item.promise.amount ? ` · ${fp(num(item.promise.amount))}` : ""}` : "–"}</TableCell>
                  <TableCell className="text-small">{formatDay(item.nextDueOn, locale)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>
        )}
      </GatedBody>

      <Dialog open={active !== null && sub === null} onOpenChange={(open) => !open && setActive(null)}>
        <DialogContent className="max-w-[400px]">
          <DialogHeader><DialogTitle>{active?.number} · {active?.customerName}</DialogTitle><DialogDescription>{say("collections.actions", "What do you want to do?")}</DialogDescription></DialogHeader>
          <div className="grid gap-2">
            {active?.customerPhone ? <Button asChild variant="outline" className="justify-start"><a href={`tel:${active.customerPhone}`}><Phone className="me-2 size-4" aria-hidden />{say("collections.call", "Call")} {active.customerPhone}</a></Button> : null}
            <Button variant="outline" className="justify-start" onClick={() => setSub("call")}><PhoneCall className="me-2 size-4" aria-hidden />{say("call.title", "Log a call")}</Button>
            <Button variant="outline" className="justify-start" onClick={() => setSub("pay")}><Wallet className="me-2 size-4" aria-hidden />{say("contracts.recordPayment", "Record payment")}</Button>
            <Button className="justify-start" onClick={() => active && router.push(`/installments/${active.id}`)}>{say("collections.openContract", "Open contract")}</Button>
          </div>
        </DialogContent>
      </Dialog>
      {active && sub === "call" ? <LogCallDialog contract={ref(active)} open onClose={() => { setSub(null); setActive(null); }} onDone={read} /> : null}
      {active && sub === "pay" ? <RecordPaymentDialog contract={ref(active)} open onClose={() => { setSub(null); setActive(null); }} onDone={read} /> : null}
    </PageFrame>
  );
}
