"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale } from "next-intl";
import { CalendarRange } from "@/components/icons/i/calendar-range";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { EmptyState } from "@/components/common/empty-state";
import { RecordHeader } from "@/components/common/record-header";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { MixBar } from "@/components/charts/mix-bar";
import { AttachmentStrip, type AttachmentItem } from "@/components/patterns/attachment-strip";
import { ScheduleTable, type ScheduleRowAction } from "@/components/patterns/schedule-table";
import { StatusMark } from "@/components/patterns/status-mark";
import { StatusTimeline, type StatusTimelineEntry } from "@/components/patterns/status-timeline";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { uploadFile } from "@/lib/media-upload/direct-upload";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { CancelContractDialog, LogCallDialog, PayoffDialog, RecordPaymentDialog, RescheduleDialog, ReversePaymentDialog, WriteOffDialog } from "./contract-dialogs";
import { daysFromToday, formatDay, formatDayTime, frequencyWord, num, useSay } from "./format";
import { addContractDocument, addNote, getContract, waiveLateFee, type Contract } from "./installments-client";
import { GatedBody, LicenceBanner, useInstallmentGate } from "./licence-gate";
import { statusKey } from "./contracts-page";
import { Banner, Card, LoadError, PageFrame, Row } from "./parts";
import { contractLines } from "./schedule-view";
import { CHANNEL_WORDS, INSTALLMENT_CONTRACT_STATES, INSTALLMENT_CONTRACT_WORDS, METHOD_WORDS, PAYMENT_KIND_WORDS, REVERSED_PAYMENT_STATE } from "./statuses";

type Dialog = null | "pay" | "down" | "payoff" | "reschedule" | "writeOff" | "cancel" | "call";

/**
 * IN2 Contract (`/installments/[id]`, A2): what is owed and when, the payments, the terms, the documents and the history; every
 * money action starts here. The figures are the server's (the strip, the schedule, the payments); the actions are the contract's
 * own `can` flags (collect, reschedule, write off, cancel) and need the licence open only for the ones that make new business.
 */
export function ContractRecord({ id }: { id: string }) {
  const say = useSay();
  const locale = useLocale();
  const fp = useCurrencyFormatter();
  const gate = useInstallmentGate();
  const [load, setLoad] = useState<{ state: "loading" } | { state: "error"; message: string; status?: number } | { state: "ready"; data: Contract }>({ state: "loading" });
  const [dialog, setDialog] = useState<Dialog>(null);
  // P3A (D-669): the payment whose reversal dialog is open.
  const [reversing, setReversing] = useState<string | null>(null);
  const [tab, setTab] = useState("schedule");
  const [selected, setSelected] = useState<string[]>([]);
  const [filter, setFilter] = useState<"all" | "status" | "notes">("all");

  const reload = useCallback(() => {
    getContract(id)
      .then((data) => setLoad({ state: "ready", data }))
      .catch((error) => setLoad({ state: "error", message: describeApiError(error, ""), ...(error?.status ? { status: error.status as number } : {}) }));
  }, [id]);
  useEffect(reload, [reload]);

  if (load.state === "loading") {
    return <PageFrame><div className="space-y-4" aria-busy="true"><Skeleton className="h-20 w-full" /><Skeleton className="h-16 w-full" />{[0, 1, 2, 3, 4, 5].map((row) => <Skeleton key={row} className="h-9 w-full" />)}</div></PageFrame>;
  }
  if (load.state === "error") {
    return (
      <PageFrame>
        {load.status === 404 ? (
          <EmptyState kind="empty" icon={<CalendarRange />} title={say("record.notFound", "We could not find this contract")} primary={<Button asChild variant="outline"><Link href="/installments">{say("record.back", "Back to contracts")}</Link></Button>} />
        ) : (
          <LoadError message={load.message} {...(load.status !== undefined ? { status: load.status } : {})} onRetry={reload} what={say("record.what", "this contract")} />
        )}
      </PageFrame>
    );
  }

  const data = load.data;
  const c = data.contract;
  const entry = INSTALLMENT_CONTRACT_STATES[c.status];
  const ref = { id: c.id, number: c.number, customerName: c.customer?.name ?? "" };
  const closed = c.status === "paid" || c.status === "written_off" || c.status === "cancelled";
  const waiting = c.status === "awaiting_deposit";
  const canCollect = data.can.collect && !closed;
  const lateNow = num(c.lateAmount) > 0;
  const lines = contractLines(data.lines, fp, locale, say);
  const mix = [
    { label: say("record.mixPaid", "Paid"), value: c.paidCount },
    { label: say("record.mixLate", "Late"), value: c.lateCount },
    { label: say("record.mixLeft", "Still to come"), value: Math.max(0, c.paymentCount - c.paidCount - c.lateCount) },
  ];

  const rowActions = (line: { id: string }): ScheduleRowAction[] => {
    const row = data.lines.find((candidate) => candidate.id === line.id);
    if (!row || row.superseded || closed) return [];
    const open = num(row.balance) > 0;
    return [
      ...(data.can.collect && open ? [{ id: "pay", label: say("record.recordPayment", "Record payment"), primary: true, onSelect: () => setDialog("pay") }] : []),
      ...(data.can.reschedule && num(row.lateFee) > 0 ? [{ id: "waive", label: say("record.waiveFee", "Waive late fee"), onSelect: () => void waive(row.id) }] : []),
      ...(data.can.reschedule && gate.licenceOpen && open ? [{ id: "resched", label: say("record.rescheduleFrom", "Reschedule from here"), onSelect: () => setDialog("reschedule") }] : []),
    ];
  };
  const waive = async (lineId: string) => {
    try {
      setLoad({ state: "ready", data: await waiveLateFee(c.id, lineId) });
    } catch (error) {
      toast.error(describeApiError(error, say("record.waiveFailed", "Could not waive this fee")));
    }
  };

  const primary = canCollect ? (
    <Button onClick={() => setDialog(waiting ? "down" : "pay")} data-testid="contract-primary">
      {waiting ? say("record.recordDown", "Record down payment") : say("record.recordPayment", "Record payment")}
    </Button>
  ) : undefined;
  const more = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="outline" size="icon" aria-label={say("moreActions", "More actions")}><MoreHorizontal className="size-4" aria-hidden /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {data.can.reschedule && gate.licenceOpen && !closed && !waiting ? <DropdownMenuItem onSelect={() => setDialog("reschedule")}>{say("record.reschedule", "Reschedule")}</DropdownMenuItem> : null}
        {canCollect && !waiting ? <DropdownMenuItem onSelect={() => setDialog("payoff")}>{say("record.payoff", "Pay off early")}</DropdownMenuItem> : null}
        <DropdownMenuItem onSelect={() => window.print()}>{say("record.print", "Print contract")}</DropdownMenuItem>
        {data.can.cancel && waiting ? <DropdownMenuItem onSelect={() => setDialog("cancel")}>{say("record.cancel", "Cancel contract")}</DropdownMenuItem> : null}
        {data.can.writeOff && !closed ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-status-danger-ink" onSelect={() => setDialog("writeOff")}>{say("record.writeOff", "Write off")}</DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const historyEntries: StatusTimelineEntry[] = [
    ...data.planned.map((plan) => ({
      id: `plan-${plan.kind}-${plan.number}-${plan.on}`,
      at: plan.on,
      atDisplay: formatDay(plan.on, locale),
      kind: "planned" as const,
      text: plan.kind === "reminder" ? say("record.plannedReminder", "Reminder SMS on {date}", { date: formatDay(plan.on, locale) }) : say("record.plannedPayment", "Payment {n} due {date}", { n: plan.number, date: formatDay(plan.on, locale) }),
    })),
    ...data.history.map((event) => ({
      id: event.id,
      at: event.at,
      atDisplay: formatDayTime(event.at, locale),
      day: formatDay(event.at, locale, true),
      kind: (event.kind === "note" ? "person" : "event") as "person" | "event",
      text:
        event.kind === "payment_reversed"
          ? say("history.paymentReversed", "Payment {number} reversed: {reason}", { number: String(event.data?.number ?? ""), reason: event.note ?? "" })
          : event.note ?? say(`history.${event.kind}`, event.kind.replace(/_/g, " ")),
      ...(event.byName ? { actor: { name: event.byName } } : {}),
    })),
  ].filter((item) => filter === "all" || (filter === "notes" ? item.kind === "person" : item.kind === "event"));

  return (
    <PageFrame testid="installment-contract">
      <RecordHeader
        avatar={{ name: c.customer?.name ?? c.number }}
        title={<span className="font-mono">{c.number}</span>}
        status={<StatusMark entry={entry} look="pill" label={say(`status.${statusKey(c.status)}`, INSTALLMENT_CONTRACT_WORDS[c.status])} {...(c.status === "late" && c.daysLate > 0 ? { detail: ` · ${say("contracts.days", "{n} days", { n: c.daysLate })}` } : {})} />}
        meta={`${c.customer?.name ?? ""} · ${frequencyWord(say, String(c.terms.frequency ?? "monthly"), c.paymentCount)} · ${say("record.started", "started {date}", { date: formatDay(c.createdAt, locale, true) })} · ${c.locationName}`}
        more={more}
        primary={primary}
      >
        <StatStrip>
          <StatStripCell strong label={say("record.balance", "Balance")} value={fp(num(c.balance))} hint={say("record.financed", "of {amount} financed", { amount: fp(num(c.financed)) })} />
          <StatStripCell label={say("record.nextDue", "Next due")} value={c.nextDueOn ? `${formatDay(c.nextDueOn, locale)} · ${fp(num(c.nextDueAmount))}` : "–"} {...(c.nextDueOn ? { hint: daysFromToday(c.nextDueOn) >= 0 ? say("dueNote.in", "in {n} days", { n: daysFromToday(c.nextDueOn) }) : say("dueNote.late", "{n} days late", { n: -daysFromToday(c.nextDueOn) }) } : {})} />
          <StatStripCell label={say("record.paid", "Paid")} value={fp(num(c.paidTotal))} hint={say("record.withDown", "with {amount} down", { amount: fp(num(c.downPayment)) })} />
          <StatStripCell label={say("record.late", "Late")} value={<span className={lateNow ? "text-status-danger-ink" : ""}>{fp(num(c.lateAmount))}{lateNow ? ` · ${say("contracts.days", "{n} days", { n: c.daysLate })}` : ""}</span>} />
        </StatStrip>
        <MixBar label={say("record.mixLabel", "Payments")} parts={mix} format={(value) => String(value)} className="mt-4" />
      </RecordHeader>

      <LicenceBanner licence={gate.licence} />
      {lateNow ? <Banner tone="danger">{say("record.bannerLate", "{n} payment is late: {amount}.", { n: c.lateCount, amount: fp(num(c.lateAmount)) })}</Banner> : null}
      {waiting ? <Banner tone="info">{say("record.bannerWaiting", "The goods stay in stock until the down payment is paid.")}</Banner> : null}
      {c.status === "defaulted" ? <Banner tone="danger">{say("record.bannerDefaulted", "This contract defaulted on {date}. Reschedule it or write it off.", { date: formatDay(c.defaultedAt, locale) })}</Banner> : null}

      <GatedBody gate={gate}>
        <Tabs value={tab} onValueChange={setTab}>
          <UnderlineTabsList>
            <UnderlineTabsTrigger value="schedule">{say("record.tab.schedule", "Schedule")}</UnderlineTabsTrigger>
            <UnderlineTabsTrigger value="payments" count={data.payments.length}>{say("record.tab.payments", "Payments")}</UnderlineTabsTrigger>
            <UnderlineTabsTrigger value="details">{say("record.tab.details", "Details")}</UnderlineTabsTrigger>
            <UnderlineTabsTrigger value="documents" count={data.documents.length}>{say("record.tab.documents", "Documents")}</UnderlineTabsTrigger>
            <UnderlineTabsTrigger value="history">{say("record.tab.history", "History")}</UnderlineTabsTrigger>
          </UnderlineTabsList>

          <TabsContent value="schedule" className="pt-4">
            <ScheduleTable
              kind="installment"
              lines={lines}
              selectable={canCollect}
              selected={selected}
              onSelect={setSelected}
              selectionNote={selected.length > 0 ? say("record.selected", "{n} payments", { n: selected.length }) : undefined}
              bulkAction={<Button size="sm" onClick={() => setDialog("pay")}>{say("record.recordPayment", "Record payment")}</Button>}
              rowActions={rowActions}
              empty={<EmptyState kind="empty" size="sm" title={say("record.noLines", "No schedule yet")} description={say("record.noLinesHelp", "The schedule appears once the down payment is recorded.")} />}
            />
          </TabsContent>

          <TabsContent value="payments" className="pt-4">
            {data.payments.length === 0 ? (
              <EmptyState kind="empty" size="sm" title={say("record.noPayments", "No payments yet")} />
            ) : (
              <TableFrame tableClassName="min-w-[760px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>{say("pay.date", "Date")}</TableHead>
                    <TableHead>{say("record.receipt", "Receipt")}</TableHead>
                    <TableHead>{say("pay.method", "Method")}</TableHead>
                    <TableHead className="text-end">{say("pay.amount", "Amount")}</TableHead>
                    <TableHead>{say("record.appliedTo", "Applied to")}</TableHead>
                    <TableHead>{say("record.by", "By")}</TableHead>
                    <TableHead>{say("record.channel", "Channel")}</TableHead>
                    {data.can.reversePayment ? <TableHead className="w-0"><span className="sr-only">{say("record.paymentActions", "Actions")}</span></TableHead> : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.payments.map((payment) => (
                    <TableRow key={payment.id} className={payment.reversed ? "text-ink-3" : undefined}>
                      <TableCell>{formatDay(payment.paidOn, locale, true)}</TableCell>
                      <TableCell className="font-mono text-small">
                        {payment.number}
                        {payment.reversed ? (
                          <span className="ms-2 inline-flex align-middle" title={payment.reversalReason ?? undefined}>
                            <StatusMark entry={REVERSED_PAYMENT_STATE} look="cell" label={say("payment.reversed", "Reversed")} />
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell>{say(`method.${payment.method}`, METHOD_WORDS[payment.method] ?? payment.method)}</TableCell>
                      <TableCell className="text-end tabular-nums">{fp(num(payment.amount))}</TableCell>
                      <TableCell className="max-w-[240px] text-small text-ink-2">
                        {payment.kind !== "payment" ? say(`payKind.${payment.kind}`, PAYMENT_KIND_WORDS[payment.kind] ?? payment.kind) : null}
                        {payment.kind === "payment" ? payment.allocation.map((a) => `${num(a.lateFee) > 0 ? `${say("pay.lateFeeLine", "Late fee, payment {n}", { n: a.number })} · ` : ""}${say("pay.paymentLine", "Payment {n}", { n: a.number })}${a.closes ? "" : ` (${say("pay.part", "part")})`}`).join(" · ") : null}
                      </TableCell>
                      <TableCell>{payment.byName ?? "–"}</TableCell>
                      <TableCell>{say(`channel.${payment.channel}`, CHANNEL_WORDS[payment.channel] ?? payment.channel)}</TableCell>
                      {data.can.reversePayment ? (
                        <TableCell className="text-end">
                          {payment.reversible ? (
                            <Button variant="ghost" size="sm" className="text-status-danger-ink" onClick={() => setReversing(payment.id)}>
                              {say("record.reversePayment", "Reverse")}
                            </Button>
                          ) : null}
                        </TableCell>
                      ) : null}
                    </TableRow>
                  ))}
                </TableBody>
              </TableFrame>
            )}
          </TabsContent>

          <TabsContent value="details" className="grid gap-4 pt-4 lg:grid-cols-[minmax(0,1fr)_320px]">
            <div className="max-w-[760px] space-y-4">
              <Card title={say("record.goods", "Goods")}>
                <ul className="divide-y divide-border">
                  {c.goods.map((good, index) => (
                    <li key={`${good.productId}-${index}`} className="flex items-center justify-between gap-3 py-2 text-body">
                      <span className="min-w-0"><span className="block truncate">{good.name}{good.qty !== 1 ? ` × ${good.qty}` : ""}</span>{good.serial ? <span className="block font-mono text-small text-ink-3">{good.serial}</span> : null}</span>
                      <span className="tabular-nums">{fp(num(good.lineTotal))}</span>
                    </li>
                  ))}
                </ul>
                <p className="text-small text-ink-2">{c.goodsReleased ? say("record.released", "Released on {date}", { date: formatDay(c.goodsReleasedAt, locale, true) }) : say("record.held", "Held until paid off")}</p>
              </Card>
              <Card title={say("record.terms", "Terms")}>
                <dl className="divide-y divide-border">
                  <Row label={say("record.plan", "Plan")} value={c.planName} />
                  <Row label={say("record.goodsTotal", "Goods total")} value={fp(num(c.goodsTotal))} />
                  <Row label={say("record.downPayment", "Down payment")} value={fp(num(c.downPayment))} />
                  <Row label={say("record.financedLabel", "Financed")} value={fp(num(c.financed))} />
                  <Row label={say("record.payments", "Payments")} value={`${frequencyWord(say, String(c.terms.frequency ?? "monthly"), c.paymentCount)}`} />
                  <Row label={say("record.firstDue", "First due")} value={formatDay(c.firstDueOn, locale, true)} />
                  <Row label={say("record.fee", "Fee")} value={num(c.feeTotal) > 0 ? fp(num(c.feeTotal)) : say("record.none", "None")} />
                  {num(c.securityDeposit) > 0 ? <Row label={say("record.deposit", "Security deposit")} value={fp(num(c.securityDeposit))} /> : null}
                </dl>
              </Card>
            </div>
            <div className="space-y-4">
              <Card title={say("record.customer", "Customer")}>
                {c.customer ? (
                  <>
                    <p className="text-body font-medium">{c.customer.name}</p>
                    {c.customer.phone ? <p className="text-small text-ink-2">{c.customer.phone}</p> : null}
                    <Button asChild variant="outline" size="sm"><Link href={`/customers/${c.customer.id}`}>{say("record.openCustomer", "Open customer")}</Link></Button>
                  </>
                ) : <p className="text-small text-ink-2">–</p>}
              </Card>
              {data.guarantor ? (
                <Card title={say("record.guarantor", "Guarantor")}>
                  <p className="text-body font-medium">{data.guarantor.fullName}</p>
                  {data.guarantor.phone ? <p className="text-small text-ink-2">{data.guarantor.phone}</p> : null}
                  <p className="text-small text-ink-2">{say(`relation.${data.guarantor.relation}`, data.guarantor.relation)}</p>
                </Card>
              ) : null}
              <Card title={say("record.signatures", "Signatures")}>
                <p className="text-small text-ink-2">{c.signedOnPaper ? say("record.signedPaper", "Customer signed on paper") : c.signatureFileId ? say("record.signedScreen", "Customer signed on screen") : say("record.notSigned", "Not signed")}</p>
                {c.approvedBy ? <p className="text-caption text-ink-3">{say("record.approvedBy", "Approved by {name} · {date}", { name: c.approvedBy, date: formatDay(c.approvedAt, locale) })}</p> : null}
              </Card>
            </div>
          </TabsContent>

          <TabsContent value="documents" className="pt-4">
            <ContractDocuments data={data} onChange={(next) => setLoad({ state: "ready", data: next })} />
          </TabsContent>

          <TabsContent value="history" className="pt-4">
            <StatusTimeline
              variant="list"
              title={say("record.tab.history", "History")}
              entries={historyEntries}
              filter={filter}
              onFilterChange={setFilter}
              onAddNote={async (text) => {
                try {
                  await addNote(c.id, text);
                  reload();
                } catch (error) {
                  toast.error(describeApiError(error, say("record.noteFailed", "Could not save this note")));
                }
              }}
            />
          </TabsContent>
        </Tabs>
      </GatedBody>

      {dialog === "pay" ? <RecordPaymentDialog contract={ref} open onClose={() => setDialog(null)} onDone={reload} /> : null}
      {dialog === "down" ? <RecordPaymentDialog contract={ref} open onClose={() => setDialog(null)} onDone={reload} downPayment={{ amount: c.downPayment }} /> : null}
      {dialog === "payoff" ? <PayoffDialog contract={ref} open onClose={() => setDialog(null)} onDone={reload} /> : null}
      {dialog === "reschedule" ? <RescheduleDialog contract={ref} open onClose={() => setDialog(null)} onDone={reload} balanceLine={say("record.left", "{amount} left", { amount: fp(num(c.balance)) })} lateCount={c.lateCount} lateFees={c.lateAmount} signOnReschedule={gate.settings?.signOnReschedule ?? false} /> : null}
      {dialog === "writeOff" ? <WriteOffDialog contract={ref} balance={c.balance} open onClose={() => setDialog(null)} onDone={reload} /> : null}
      {dialog === "cancel" ? <CancelContractDialog contract={ref} open onClose={() => setDialog(null)} onDone={reload} /> : null}
      {dialog === "call" ? <LogCallDialog contract={ref} open onClose={() => setDialog(null)} onDone={reload} /> : null}
      {reversing && data.payments.some((payment) => payment.id === reversing) ? (
        <ReversePaymentDialog contract={ref} payment={data.payments.find((payment) => payment.id === reversing)!} open onClose={() => setReversing(null)} onDone={reload} />
      ) : null}
      {/* The sticky bar on a phone: the balance and the one action. */}
      {canCollect ? (
        <div className="fixed inset-x-0 bottom-0 z-20 flex items-center justify-between gap-3 border-t border-border bg-card px-4 py-3 sm:hidden">
          <span className="text-body font-semibold tabular-nums">{say("record.balanceBar", "Balance {amount}", { amount: fp(num(c.balance)) })}</span>
          <Button onClick={() => setDialog(waiting ? "down" : "pay")}>{waiting ? say("record.recordDown", "Record down payment") : say("record.recordPayment", "Record payment")}</Button>
        </div>
      ) : null}
    </PageFrame>
  );
}

function ContractDocuments({ data, onChange }: { data: Contract; onChange: (next: Contract) => void }) {
  const say = useSay();
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    for (const doc of data.documents) {
      if (urls[doc.fileId]) continue;
      native(api.GET("/api/v1/files/{id}", { params: { path: { id: doc.fileId } } }))
        .then((file) => live && setUrls((current) => ({ ...current, [doc.fileId]: (file.publicUrl ?? file.url) as string })))
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.documents]);
  const items: AttachmentItem[] = data.documents.map((doc) => ({ id: doc.id, kind: "image", url: urls[doc.fileId] ?? "", ...(urls[doc.fileId] ? { thumbUrl: urls[doc.fileId] } : {}), name: doc.label, size: 0, tag: doc.slot }));
  const onAdd = async (files: File[], tag?: string) => {
    for (const file of files) {
      try {
        const stored = await uploadFile(file);
        onChange(await addContractDocument(data.contract.id, { slot: (tag ?? "other").toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 40) || "other", label: tag ?? file.name.slice(0, 80), fileId: stored._id }));
      } catch (error) {
        toast.error(describeApiError(error, say("record.uploadFailed", "Could not upload this file")));
      }
    }
  };
  return <AttachmentStrip label={say("record.tab.documents", "Documents")} help={say("record.documentsHelp", "Documents are private: only staff with Installments access see them.")} items={items} tags={["ID", "Contract", "Proof of income", "Other"]} onAdd={onAdd} onRemove={() => undefined} readOnly={!data.can.addDocument} />;
}
