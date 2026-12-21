"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useFormatter, useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ArrowDownToLine } from "@/components/icons/i/arrow-down-to-line";
import { ArrowUpFromLine } from "@/components/icons/i/arrow-up-from-line";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Lock } from "@/components/icons/i/lock";
import { Printer } from "@/components/icons/i/printer";
import { Unlock } from "@/components/icons/i/unlock";
import { UserRound } from "@/components/icons/i/user-round";
import { Vault } from "@/components/icons/i/vault";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { toast } from "@/components/ui/toast-notification";
import { cn } from "@/lib/utils";
import { printSlip } from "@/lib/pos/print-slip";
import { kickCashDrawer, listDrawerPrinters, readCashDrawerDevice, saveCashDrawerDevice, type CashDrawerDevice } from "@/lib/pos/cash-drawer";
import type { POSRegisterState } from "@/hooks/use-pos-register";
import { CashCountPanel, cashCountCheck, type CashCountDraft } from "@/components/pos/cash-count-panel";
import { useShiftOpenForm } from "@/components/pos/shift-open-fields";
import { quantizeToCurrency } from "@/lib/intl/money";
import { countTotal } from "@/lib/pos/denominations";
import type { RegisterSessionView } from "@/lib/pos/register-session-dto";
import { drawerMoneyTender, TENDER_KINDS, type TenderKind } from "@/lib/settings/sections/tenders";

type Step = "summary" | "open" | "in" | "out" | "close" | "closed" | "nosale" | "printer";

interface POSRegisterDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  register: POSRegisterState;
  fp: (amount: number) => string;
  isOffline: boolean;
  /** Sales still in the offline queue: the drawer cannot close until they sync. */
  queuedSales: number;
  businessName?: string;
  branchName?: string;
  registerName?: string;
  /** The till kicks the drawer when cash changes hands (Settings → POS and the register). */
  kicksDrawer: boolean;
  /** The register's own QZ printer (M2), the drawer pulse's fallback. */
  registerPrinter?: string | null;
  /** The tender kinds switched on, for the counted-per-tender close. */
  enabledTenders: TenderKind[];
  /**
   * `seeExpected`: shift R4, false on a blind count (the drawer's expected
   * figures show only once it is closed); `approveVariance`: this seat may
   * approve a count off past the limit itself.
   */
  can: {
    open: boolean;
    close: boolean;
    moveCash: boolean;
    seeExpected?: boolean;
    approveVariance?: boolean;
    /** Roles review 11: the most one cash-out takes without a manager; null: no limit. */
    cashOutLimit?: number | null;
  };
  paperWidth: 58 | 80;
  /** Shift R4: lists who may approve a count at this register. */
  registerId?: string;
  /** Shift R6: Settings → POS's default and largest float (0: none). */
  floatLimits?: { defaultFloat: number; maxFloat: number };
  /** Shift R5: after a close, hand the till to the next cashier (their PIN, then their shift). */
  onHandover?: () => void;
  /** Shift R5: the step the dialog opens at on an open drawer (the stale-drawer prompt opens it at the count). */
  initialStep?: "summary" | "close";
  /** Shift R2: the notes and coins the float and the closing cash are counted in (none: one figure). */
  denominations?: number[];
  currency?: string;
}

/**
 * The drawer (main-app F5's dialog): open it with a float, put notes in or
 * take them out, see what it should hold (X), close it with a count per
 * tender (Z). Opening, cash events and closing are queued offline
 * (D-E13); closing is refused while the outbox holds sales.
 */
export function POSRegisterDialog({
  open,
  onOpenChange,
  register,
  fp,
  isOffline,
  queuedSales,
  businessName,
  branchName,
  registerName,
  kicksDrawer,
  registerPrinter,
  enabledTenders,
  can,
  paperWidth,
  denominations = [],
  currency = "USD",
  registerId,
  onHandover,
  initialStep = "summary",
  floatLimits,
}: POSRegisterDialogProps) {
  const t = useTranslations("pos.register");
  const tSafe = useFallbackTranslator(useTranslations());
  const duesLabel = tSafe("receivables.till.duesReceived", "Dues received in cash");
  // HC lane B (D-811, HC-03): the front desk's money in the drawer (every method; the cash part is in the expected cash).
  const hotelLines = (source: { hotelDeposits?: number; hotelPayments?: number; hotelRefunds?: number } | null | undefined): Array<[string, string]> =>
    ([
      [tSafe("pos.register.hotelDeposits", "Hotel deposit"), source?.hotelDeposits ?? 0],
      [tSafe("pos.register.hotelPayments", "Folio payment"), source?.hotelPayments ?? 0],
      [tSafe("pos.register.hotelRefunds", "Hotel refund"), source?.hotelRefunds ?? 0],
    ] as Array<[string, number]>)
      .filter(([, amount]) => amount > 0)
      .map(([label, amount]) => [label, fp(amount)]);
  const tt = useTranslations("pos.tenders");
  const tc = useTranslations("pos.cashCount");
  const ts = useTranslations("pos.shiftOpen");
  const tso = useTranslations("pos.openingSlip");
  const tv = useTranslations("pos.varianceApproval");
  const tk = useTranslations("pos.shiftCashiers");
  const format = useFormatter();
  const [step, setStep] = React.useState<Step>("summary");
  const [amount, setAmount] = React.useState<number | undefined>(undefined);
  const [counted, setCounted] = React.useState<Partial<Record<TenderKind, number>>>({});
  // Shift R2: the float or the closing cash, note by note.
  const [draft, setDraft] = React.useState<CashCountDraft>({});
  const [reason, setReason] = React.useState("");
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [closedView, setClosedView] = React.useState<RegisterSessionView | null>(null);
  const [drawer, setDrawer] = React.useState<CashDrawerDevice | null>(null);
  const [printers, setPrinters] = React.useState<string[] | null>(null);
  const [printerChoice, setPrinterChoice] = React.useState<CashDrawerDevice>({ printerName: "", pin: 2 });
  const [findingPrinters, setFindingPrinters] = React.useState(false);
  // Shift R3: the closing cash split into what stays for the next shift and what goes to the safe or bank.
  const [leftTyped, setLeftTyped] = React.useState<number | undefined>(undefined);
  // Shift R4: the server's word that the count is off past the limit, and who approves it.
  const [approvalNeeded, setApprovalNeeded] = React.useState<string | null>(null);
  const [approvers, setApprovers] = React.useState<Array<{ id: string; name: string }>>([]);
  const [approverId, setApproverId] = React.useState("");
  const [approverPin, setApproverPin] = React.useState("");
  // Shifts R2/R3: the float, its count, what the last shift left, and the note.
  const openForm = useShiftOpenForm({
    idPrefix: "pos-open",
    label: t("openingFloat"),
    denominations,
    currency,
    carryOver: register.carryOver,
    floatLimits,
    fp,
    disabled: !can.open,
    autoFocus: true,
  });

  const details = register.details && register.details.status === "open" ? register.details : null;
  const hasOpen = Boolean(register.session);

  const [wasOpen, setWasOpen] = React.useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setStep(hasOpen ? initialStep : "open");
      setAmount(undefined);
      setCounted({});
      setDraft({});
      setLeftTyped(undefined);
      setApprovalNeeded(null);
      setApproverId("");
      setApproverPin("");
      openForm.reset();
      setReason("");
      setNote("");
      setClosedView(null);
      const device = readCashDrawerDevice();
      setDrawer(device);
      setPrinterChoice(device ?? { printerName: "", pin: 2 });
      setPrinters(null);
    }
  }
  const kick = () => {
    if (kicksDrawer) void kickCashDrawer(drawer, registerPrinter);
  };
  React.useEffect(() => {
    if (open && !isOffline) void register.refresh();
    // Refresh once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const run = async (task: () => Promise<unknown>, success: string) => {
    setBusy(true);
    try {
      await task();
      toast.success(success);
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("failed"));
      return false;
    } finally {
      setBusy(false);
    }
  };

  // Shift R4: a blind count sees what the drawer should hold only once it is closed (the server leaves it out too).
  const blind = can.seeExpected === false;
  const totals = blind ? undefined : details?.totals;
  const expected = totals?.expected;
  const informational = totals?.informational;
  const tenderName = (kind: TenderKind) => tt(kind);
  const countedKinds: TenderKind[] = TENDER_KINDS.filter((kind) => kind === "cash" || (enabledTenders.includes(kind) && drawerMoneyTender(kind) && kind !== "credit"));
  // Shift R2: until a figure is typed, the closing cash is what the notes and coins add up to.
  const drafted = cashCountCheck(draft, 0, currency);
  const countedNow: Partial<Record<TenderKind, number>> = counted.cash === undefined && drafted.lines ? { ...counted, cash: drafted.total } : counted;
  const count = cashCountCheck(draft, countedNow.cash ?? 0, currency);
  const countMismatch = count.mismatch ? <p className="text-xs text-destructive">{tc("mismatch", { total: fp(count.total) })}</p> : null;
  // Shift R3: all of it stays unless the cashier says otherwise; the rest went to the safe or bank.
  const cashLeft = leftTyped ?? countedNow.cash ?? 0;
  const cashDropped = quantizeToCurrency((countedNow.cash ?? 0) - cashLeft, currency);
  const leftTooMuch = countedNow.cash !== undefined && cashLeft > countedNow.cash;
  // Shift R4: once the server asks, the close waits for the note and, from a seat that may not approve, a PIN.
  const approvalReady = approvalNeeded === null || (note.trim().length > 0 && (can.approveVariance === true || (approverId !== "" && approverPin.length > 0)));
  const loadApprovers = async () => {
    try {
      const res = await fetch(`/api/pos/operator${registerId ? `?registerId=${encodeURIComponent(registerId)}` : ""}`);
      const json = (await res.json().catch(() => null)) as { data?: { operators?: Array<{ id: string; name: string }> } } | null;
      setApprovers(json?.data?.operators ?? []);
    } catch {
      // Offline: no one can approve here; the close is queued and marked for approval instead.
    }
  };
  const varianceOf = (kind: TenderKind) => {
    const value = countedNow[kind];
    if (value === undefined || !expected) return null;
    return Math.round((value - (expected[kind] ?? 0)) * 100) / 100;
  };

  // Shift R5 (G6): each cashier's part, when more than one worked the drawer.
  const cashierRows = (cashiers?: RegisterSessionView["cashiers"]) =>
    cashiers && cashiers.length > 1 ? (
      <div className="space-y-1 border-t pt-1.5">
        <p className="text-xs font-medium text-muted-foreground">{tk("title")}</p>
        {cashiers.map((person) => (
          <React.Fragment key={person.id}>
            {row(person.name || "—", `${tk("summary", { count: person.salesCount, gross: fp(person.grossSales) })} · ${tk("cash", { amount: fp(person.cashTaken + person.cashIn - person.cashOut) })}`)}
          </React.Fragment>
        ))}
      </div>
    ) : null;

  // Shift R2: a count note by note, one indented row per note or coin.
  const countRows = (lines?: Array<{ value: number; qty: number }>): Array<[string, string]> =>
    (lines ?? []).map((line) => [`  ${fp(line.value)} × ${line.qty}`, fp(countTotal([line], currency))]);

  // Shift R6 (G10): the opening slip: when, who, the float note by note, and why it differs from what was left.
  const printOpeningSlip = () => {
    const session = register.session;
    if (!session) return;
    const view = details && details._id === session._id ? details : null;
    const float = view?.openingFloat ?? session.openingFloat;
    const rows: Array<[string, string]> = [
      [t("reportOpened"), `${format.dateTime(new Date(session.openedAt), { dateStyle: "short", timeStyle: "short" })}${view?.openedBy ? ` · ${view.openedBy}` : ""}`],
      [t("openingFloat"), fp(float)],
      ...countRows(view?.openingCount),
      ...(view?.openingExpected !== undefined && view.openingExpected !== float
        ? ([[ts("openingDifference"), fp(quantizeToCurrency(float - view.openingExpected, currency))]] as Array<[string, string]>)
        : []),
    ];
    const printed = printSlip({ title: tso("openingSlip"), heading: [businessName, branchName, registerName, view?.number || session.number], rows, footer: view?.openingNote, paperWidth });
    if (!printed) toast.error(t("printBlocked"));
  };

  const printReport = (view: RegisterSessionView) => {
    const closing = view.closing;
    const expectedRow = closing ? closing.expected : view.totals?.expected;
    const when = (iso: string, by?: string) => `${format.dateTime(new Date(iso), { dateStyle: "short", timeStyle: "short" })}${by ? ` · ${by}` : ""}`;
    const rows: Array<[string, string]> = [
      [t("reportOpened"), when(view.openedAt, view.openedBy)],
      ...(view.closedAt ? ([[t("reportClosed"), when(view.closedAt, view.closedBy)]] as Array<[string, string]>) : []),
      [t("openingFloat"), fp(view.openingFloat)],
      ...countRows(view.openingCount),
      // Shift R3: the float against what the last shift left, and why it differs.
      ...(view.openingExpected !== undefined && view.openingExpected !== view.openingFloat
        ? ([[ts("openingDifference"), fp(quantizeToCurrency(view.openingFloat - view.openingExpected, currency))]] as Array<[string, string]>)
        : []),
      ...(view.openingNote ? ([[ts("openingNote"), view.openingNote]] as Array<[string, string]>) : []),
      [t("salesCount"), String(closing?.salesCount ?? view.totals?.salesCount ?? 0)],
      [t("grossSales"), fp(closing?.grossSales ?? view.totals?.grossSales ?? 0)],
      ...Object.entries(closing?.informational ?? view.totals?.informational ?? {}).map(([kind, amount]) => [tenderName(kind as TenderKind), fp(amount)] as [string, string]),
      ...TENDER_KINDS.filter((kind) => kind !== "cash" && (expectedRow?.[kind] ?? 0) !== 0).map((kind) => [tenderName(kind), fp(expectedRow?.[kind] ?? 0)] as [string, string]),
      [t("cashSales"), fp(closing ? closing.expected.cash - view.openingFloat - closing.cashIn + closing.cashOut + closing.refunds - (closing.receiptsCash ?? 0) - (closing.coreDepositsIn ?? 0) + (closing.coreDepositsOut ?? 0) - (closing.hotelDepositsCash ?? 0) - (closing.hotelPaymentsCash ?? 0) + (closing.hotelRefundsCash ?? 0) : (view.totals?.cashTaken ?? 0))],
      ...((closing?.receiptsCash ?? view.totals?.receiptsCash ?? 0) > 0 ? ([[duesLabel, fp(closing?.receiptsCash ?? view.totals?.receiptsCash ?? 0)]] as Array<[string, string]>) : []),
      [t("cashIn"), fp(closing?.cashIn ?? view.totals?.cashIn ?? 0)],
      [t("cashOut"), fp(closing?.cashOut ?? view.totals?.cashOut ?? 0)],
      [t("cashRefunds"), fp(closing?.refunds ?? view.totals?.refunds ?? 0)],
      ...((closing?.coreDepositsIn ?? view.totals?.coreDepositsIn ?? 0) > 0 ? ([[tSafe("autoParts.cores.drawerIn", "Core deposits in"), fp(closing?.coreDepositsIn ?? view.totals?.coreDepositsIn ?? 0)]] as Array<[string, string]>) : []),
      ...((closing?.coreDepositsOut ?? view.totals?.coreDepositsOut ?? 0) > 0 ? ([[tSafe("autoParts.cores.drawerOut", "Core deposit refunds"), fp(closing?.coreDepositsOut ?? view.totals?.coreDepositsOut ?? 0)]] as Array<[string, string]>) : []),
      ...hotelLines(closing ?? view.totals),
      [t("expectedCash"), fp(closing?.expected.cash ?? view.totals?.expectedCash ?? 0)],
      ...(closing
        ? ([
            [t("countedCash"), fp(closing.counted.cash)],
            ...countRows(closing.cashCount),
            ...(closing.cashLeft !== undefined
              ? ([
                  [ts("leaveInDrawer"), fp(closing.cashLeft)],
                  [ts("dropped"), fp(closing.cashDropped ?? 0)],
                ] as Array<[string, string]>)
              : []),
            ...TENDER_KINDS.filter((kind) => kind !== "cash" && closing.variance[kind] !== 0).map((kind) => [`${tenderName(kind)} ${t("variance")}`, fp(closing.variance[kind])] as [string, string]),
            [t("variance"), fp(closing.totalVariance)],
          ] as Array<[string, string]>)
        : []),
      // Shift R5: each cashier's part, when more than one worked the drawer.
      ...((view.cashiers ?? []).length > 1
        ? view.cashiers.map(
            (person) =>
              [`${person.name || "—"}`, `${tk("summary", { count: person.salesCount, gross: fp(person.grossSales) })} · ${tk("cash", { amount: fp(person.cashTaken + person.cashIn - person.cashOut) })}`] as [string, string],
          )
        : []),
    ];
    const printed = printSlip({ title: closing ? t("zReport") : t("xReport"), heading: [businessName, branchName, registerName, view.number], rows, footer: closing?.note, paperWidth });
    if (!printed) toast.error(t("printBlocked"));
  };

  const header = (
    <div className="sticky top-0 z-10 flex items-center justify-between border-b bg-background px-5 py-3.5">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <Vault className="h-4 w-4" />
        {details?.number || register.session?.number || t("title")}
        {register.session?.offline ? <span className="rounded-full bg-status-warning/10 px-2 py-0.5 text-caption font-medium text-status-warning-ink">{t("openedOffline")}</span> : null}
      </h2>
      <Button type="button" variant="ghost" size="icon" className="h-8 w-8 rounded-full" onClick={() => onOpenChange(false)} aria-label={t("close")} disabled={busy}>
        <X className="h-4 w-4" />
      </Button>
    </div>
  );

  const row = (label: string, value: string, strong = false) => (
    <div className={cn("flex justify-between gap-3 text-sm", strong && "font-semibold")}>
      <span className={strong ? undefined : "text-muted-foreground"}>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );

  // Online, the server would hand back the drawer this till closed offline: wait for its close.
  const closeWaits = register.closePending && !isOffline;
  const offlineNote = isOffline ? <p className="rounded-lg bg-status-warning/10 px-3 py-2 text-xs text-status-warning-ink">{t("offlineQueued")}</p> : null;

  let body: React.ReactNode = null;
  if (step === "open") {
    body = (
      <div className="space-y-4 p-5">
        <p className="text-sm text-muted-foreground">{t("openIntro")}</p>
        {openForm.fields}
        {!can.open ? <p className="text-xs text-destructive">{t("cannotOpen")}</p> : null}
        {closeWaits ? <p className="rounded-lg bg-status-warning/10 px-3 py-2 text-xs text-status-warning-ink">{t("closeWaitingToSync")}</p> : null}
        {offlineNote}
        <Button variant="strong"
          type="button"
          className="h-11 w-full rounded-xl"
          disabled={busy || !can.open || closeWaits || !openForm.ready}
          onClick={async () => {
            if (await run(() => openForm.submit(register.open), t("opened"))) {
              openForm.reset();
              setStep("summary");
            }
          }}
        >
          {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Unlock className="me-2 h-4 w-4" />}
          {t("openRegister")}
        </Button>
      </div>
    );
  } else if (step === "in" || step === "out") {
    const overCashOutLimit = step === "out" && typeof can.cashOutLimit === "number" && (amount ?? 0) > can.cashOutLimit + 0.000001;
    body = (
      <div className="space-y-4 p-5">
        <p className="text-sm text-muted-foreground">{step === "in" ? t("cashInIntro") : t("cashOutIntro")}</p>
        <NumberInput aria-label={t("amount")} min={0} step={0.01} value={amount ?? 0} whenEmpty={0} onValueChange={(next) => setAmount(next)} className="h-11 rounded-xl text-base tabular-nums" autoFocus />
        <Input value={reason} onChange={(event) => setReason(event.target.value)} placeholder={t("reasonPlaceholder")} aria-label={t("reason")} className="h-11 rounded-xl" maxLength={300} />
        {overCashOutLimit ? (
          // Roles review 10/11: past the role's cash-out limit a manager approves it; offline nobody can.
          <p className={cn("rounded-lg px-3 py-2 text-xs", isOffline ? "bg-destructive/10 text-destructive" : "bg-status-warning/10 text-status-warning-ink")}>
            {isOffline
              ? tSafe("pos.managerApproval.cashOutOfflineOver", "More than your {amount} cash-out limit. A manager can approve it once the till is back online.", { amount: fp(can.cashOutLimit ?? 0) })
              : tSafe("pos.managerApproval.cashOutOver", "More than your {amount} cash-out limit: a manager approves it with their PIN.", { amount: fp(can.cashOutLimit ?? 0) })}
          </p>
        ) : null}
        {offlineNote}
        <div className="flex gap-2">
          <Button type="button" variant="ghost" className="h-11 flex-1 rounded-xl" onClick={() => setStep("summary")}>
            {t("back")}
          </Button>
          <Button
            type="button"
            className="h-11 flex-1 rounded-xl"
            disabled={busy || !(amount && amount > 0) || !reason.trim() || (overCashOutLimit && isOffline)}
            onClick={async () => {
              const kind = step;
              if (await run(() => register.moveCash(kind, amount ?? 0, reason.trim()), kind === "in" ? t("cashAdded") : t("cashRemoved"))) {
                kick();
                setAmount(undefined);
                setReason("");
                setStep("summary");
              }
            }}
          >
            {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {step === "in" ? t("cashIn") : t("cashOut")}
          </Button>
        </div>
      </div>
    );
  } else if (step === "nosale") {
    body = (
      <div className="space-y-4 p-5">
        <p className="text-sm text-muted-foreground">{t("noSaleIntro")}</p>
        <Input value={reason} onChange={(event) => setReason(event.target.value)} placeholder={t("reasonPlaceholder")} aria-label={t("reason")} className="h-11 rounded-xl" maxLength={300} autoFocus />
        <div className="flex gap-2">
          <Button type="button" variant="ghost" className="h-11 flex-1 rounded-xl" onClick={() => setStep("summary")}>
            {t("back")}
          </Button>
          <Button variant="strong"
            type="button"
            className="h-11 flex-1 rounded-xl"
            disabled={busy || !reason.trim()}
            onClick={async () => {
              if (await run(() => register.moveCash("no_sale", 0, reason.trim()), t("noSaleDone"))) {
                kick();
                setReason("");
                setStep("summary");
              }
            }}
          >
            {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Unlock className="me-2 h-4 w-4" />}
            {t("noSale")}
          </Button>
        </div>
      </div>
    );
  } else if (step === "printer") {
    body = (
      <div className="space-y-4 p-5">
        <p className="text-sm text-muted-foreground">{t("printerIntro")}</p>
        {printers === null ? (
          <Button
            type="button"
            variant="outline"
            className="h-11 w-full rounded-xl"
            disabled={findingPrinters}
            onClick={async () => {
              setFindingPrinters(true);
              try {
                setPrinters(await listDrawerPrinters());
              } catch {
                toast.error(t("printerQzMissing"));
              } finally {
                setFindingPrinters(false);
              }
            }}
          >
            {findingPrinters ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Printer className="me-2 h-4 w-4" />}
            {t("printerFind")}
          </Button>
        ) : (
          <NativeSelect className="h-11 w-full rounded-xl bg-background" value={printerChoice.printerName} onChange={(event) => setPrinterChoice((prev) => ({ ...prev, printerName: event.target.value }))} aria-label={t("printer")}>
            <option value="">{t("printerNone")}</option>
            {printers.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </NativeSelect>
        )}
        <div className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">{t("printerPin")}</span>
          {([2, 5] as const).map((pin) => (
            <button key={pin} type="button" aria-pressed={printerChoice.pin === pin} onClick={() => setPrinterChoice((prev) => ({ ...prev, pin }))} className={cn("rounded-lg border px-3 py-1.5", printerChoice.pin === pin ? "border-primary bg-primary/5 font-medium" : "hover:bg-muted")}>
              {pin}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant="outline"
            className="h-11 rounded-xl"
            disabled={!printerChoice.printerName}
            onClick={async () => {
              if (!(await kickCashDrawer(printerChoice))) toast.error(t("printerTestFailed"));
            }}
          >
            {t("printerTest")}
          </Button>
          <Button variant="strong"
            type="button"
            className="h-11 rounded-xl"
            onClick={() => {
              const device = printerChoice.printerName ? printerChoice : null;
              saveCashDrawerDevice(device);
              setDrawer(device);
              toast.success(t("printerSaved"));
              setStep(hasOpen ? "summary" : "open");
            }}
          >
            {t("printerSave")}
          </Button>
        </div>
      </div>
    );
  } else if (step === "close") {
    const cashVariance = varianceOf("cash");
    const otherKinds = countedKinds.filter((kind) => kind !== "cash");
    body = (
      <div className="space-y-4 p-5">
        {blind ? (
          <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">{tv("blindNote")}</p>
        ) : expected ? (
          // What the drawer should hold against the count, live as the notes go in.
          <div className="grid grid-cols-2 divide-x overflow-hidden rounded-xl border">
            <div className="bg-muted/30 px-4 py-3">
              <p className="text-xs font-medium text-muted-foreground">{t("expectedCash")}</p>
              <p className="mt-0.5 text-xl font-semibold tabular-nums">{fp(expected.cash)}</p>
            </div>
            <div
              className={cn(
                "px-4 py-3 transition-colors",
                cashVariance === null
                  ? "bg-muted/30 text-muted-foreground"
                  : cashVariance === 0
                    ? "bg-status-success/10 text-status-success-ink"
                    : "bg-status-warning/10 text-status-warning-ink",
              )}
            >
              <p className="text-xs font-medium">{cashVariance === null ? t("variance") : cashVariance === 0 ? t("balanced") : cashVariance > 0 ? t("over") : t("short")}</p>
              <p className="mt-0.5 text-xl font-semibold tabular-nums">{cashVariance === null ? "—" : fp(cashVariance)}</p>
            </div>
          </div>
        ) : isOffline ? (
          <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">{t("expectedUnknownOffline")}</p>
        ) : null}
        {!blind && informational && Object.keys(informational).length > 0 ? (
          <dl className="rounded-lg bg-muted/60 px-3 py-2 text-xs">
            <dt className="font-medium">{tSafe("electronics.drawer.informational", "Non-money payments (for reference)")}</dt>
            {Object.entries(informational).map(([kind, amount]) => (
              <dd key={kind} className="flex justify-between"><span>{tenderName(kind as TenderKind)}</span><span>{fp(amount)}</span></dd>
            ))}
          </dl>
        ) : null}
        <div className="space-y-2">
          <label className="text-small font-medium text-muted-foreground" htmlFor="pos-counted-cash">
            {t("countedCash")}
          </label>
          {/* Empty until counted: the drawer cannot close on a figure nobody typed. */}
          <NumberInput
            id="pos-counted-cash"
            min={0}
            step={0.01}
            value={countedNow.cash}
            whenEmpty={0}
            placeholder="0"
            onValueChange={(next) => setCounted((prev) => ({ ...prev, cash: next }))}
            className="h-12 rounded-xl text-lg font-semibold tabular-nums [appearance:textfield] placeholder:font-normal [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            autoFocus
          />
          <CashCountPanel
            idPrefix="pos-close"
            denominations={denominations}
            currency={currency}
            draft={draft}
            onDraftChange={setDraft}
            onUseTotal={(total) => setCounted((prev) => ({ ...prev, cash: total }))}
            fp={fp}
            defaultOpen
          />
          {countMismatch}
        </div>
        <div className="space-y-2 rounded-xl border bg-muted/30 p-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="pos-close-left">
                {ts("leaveInDrawer")}
              </label>
              <NumberInput
                id="pos-close-left"
                min={0}
                step={0.01}
                value={cashLeft}
                whenEmpty={0}
                onValueChange={(next) => setLeftTyped(next)}
                aria-invalid={leftTooMuch || undefined}
                className="h-10 rounded-lg bg-background tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              />
            </div>
            <div className="space-y-1">
              <span className="text-xs font-medium text-muted-foreground">{ts("dropped")}</span>
              <p className="flex h-10 items-center rounded-lg border border-dashed px-3 text-sm font-semibold tabular-nums">{fp(Math.max(0, cashDropped))}</p>
            </div>
          </div>
          <p className={cn("text-xs", leftTooMuch ? "text-destructive" : "text-muted-foreground")}>{leftTooMuch ? ts("leftTooMuch") : ts("leaveHint")}</p>
        </div>
        {otherKinds.map((kind) => (
          <div key={kind} className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <label className="text-small font-medium text-muted-foreground" htmlFor={`pos-counted-${kind}`}>
                {t("countedTender", { tender: tenderName(kind) })}
              </label>
              {expected ? <span className="text-xs tabular-nums text-muted-foreground">{t("expectedShort", { amount: fp(expected[kind] ?? 0) })}</span> : null}
            </div>
            <NumberInput
              id={`pos-counted-${kind}`}
              min={0}
              step={0.01}
              value={countedNow[kind]}
              whenEmpty={0}
              placeholder="0"
              onValueChange={(next) => setCounted((prev) => ({ ...prev, [kind]: next }))}
              className="h-11 rounded-xl text-base tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            />
          </div>
        ))}
        <Input
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder={t("notePlaceholder")}
          aria-label={t("note")}
          aria-invalid={(approvalNeeded !== null && !note.trim()) || undefined}
          className="h-11 rounded-xl"
          maxLength={1000}
        />
        {approvalNeeded !== null ? (
          // Shift R4: the count is off past the limit: a note, and a PIN from someone who may approve it.
          <div className="space-y-2 rounded-xl border border-status-warning/40 bg-status-warning/5 p-3">
            <p className="text-xs text-status-warning-ink">{approvalNeeded}</p>
            {can.approveVariance ? null : (
              <div className="grid grid-cols-2 gap-2">
                <NativeSelect
                  className="h-10 rounded-lg bg-background px-2"
                  value={approverId}
                  onChange={(event) => setApproverId(event.target.value)}
                  aria-label={tv("approver")}
                >
                  <option value="">{tv("chooseApprover")}</option>
                  {approvers.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                    </option>
                  ))}
                </NativeSelect>
                <Input
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  value={approverPin}
                  onChange={(event) => setApproverPin(event.target.value.replace(/\D/g, "").slice(0, 16))}
                  aria-label={tv("pin")}
                  placeholder={tv("pin")}
                  className="h-10 rounded-lg"
                />
              </div>
            )}
          </div>
        ) : null}
        {/* Online, the queued sales sync first; offline, the close is queued after them and sent once they are in. */}
        {queuedSales > 0 && !isOffline ? <p className="rounded-lg bg-status-warning/10 px-3 py-2 text-xs text-status-warning-ink">{t("queuedFirst", { count: queuedSales })}</p> : null}
        {!can.close ? <p className="text-xs text-destructive">{t("cannotClose")}</p> : null}
        {offlineNote}
        {/* Pinned to the dialog's foot: the count is long, the way out stays in reach. */}
        <div className="sticky bottom-0 z-10 -mx-5 -mb-5 flex gap-2 border-t bg-background px-5 py-3">
          <Button type="button" variant="outline" className="h-11 flex-1 rounded-xl" onClick={() => setStep("summary")} disabled={busy}>
            {t("back")}
          </Button>
          <Button variant="strong"
            type="button"
            className="h-11 flex-[2] rounded-xl"
            disabled={busy || !can.close || (queuedSales > 0 && !isOffline) || countedNow.cash === undefined || count.mismatch || leftTooMuch || !approvalReady}
            onClick={async () => {
              setBusy(true);
              try {
                const approval = approvalNeeded !== null && !can.approveVariance ? { userId: approverId, pin: approverPin } : undefined;
                const args = [countedNow, note.trim() || undefined, count.lines, quantizeToCurrency(cashLeft, currency)] as const;
                const view = approval ? await register.close(...args, approval) : await register.close(...args);
                toast.success(t("closed"));
                if (view) {
                  setClosedView(view);
                  setStep("closed");
                } else {
                  onOpenChange(false);
                }
              } catch (error) {
                if ((error as { code?: string }).code === "VARIANCE_APPROVAL_REQUIRED") {
                  // Shift R4: ask for the note and the PIN, and list who could give it.
                  setApprovalNeeded(error instanceof Error ? error.message : tv("needed"));
                  setApproverPin("");
                  if (!can.approveVariance && approvers.length === 0) void loadApprovers();
                } else {
                  setApproverPin("");
                  toast.error(error instanceof Error ? error.message : t("failed"));
                }
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Lock className="me-2 h-4 w-4" />}
            {t("closeRegister")}
          </Button>
        </div>
      </div>
    );
  } else if (step === "closed" && closedView?.closing) {
    const closing = closedView.closing;
    body = (
      <div className="space-y-3 p-5">
        <p className="text-sm font-semibold">{t("zReport")}</p>
        {row(t("salesCount"), String(closing.salesCount))}
        {row(t("grossSales"), fp(closing.grossSales))}
        {(closing.coreDepositsIn ?? 0) > 0 ? row(tSafe("autoParts.cores.drawerIn", "Core deposits in"), fp(closing.coreDepositsIn ?? 0)) : null}
        {(closing.coreDepositsOut ?? 0) > 0 ? row(tSafe("autoParts.cores.drawerOut", "Core deposit refunds"), `−${fp(closing.coreDepositsOut ?? 0)}`) : null}
        {row(t("expectedCash"), fp(closing.expected.cash))}
        {row(t("countedCash"), fp(closing.counted.cash))}
        {closing.cashLeft !== undefined ? row(ts("leaveInDrawer"), fp(closing.cashLeft)) : null}
        {closing.cashLeft !== undefined ? row(ts("dropped"), fp(closing.cashDropped ?? 0)) : null}
        {Object.entries(closing.informational ?? {}).map(([kind, amount]) => <React.Fragment key={kind}>{row(tenderName(kind as TenderKind), fp(amount))}</React.Fragment>)}
        {TENDER_KINDS.filter((kind) => kind !== "cash" && drawerMoneyTender(kind) && (closing.expected[kind] !== 0 || closing.counted[kind] !== 0)).map((kind) => (
          <React.Fragment key={kind}>{row(`${tenderName(kind)} (${fp(closing.counted[kind])} / ${fp(closing.expected[kind])})`, fp(closing.variance[kind]))}</React.Fragment>
        ))}
        {row(closing.totalVariance === 0 ? t("balanced") : closing.totalVariance > 0 ? t("over") : t("short"), fp(closing.totalVariance), true)}
        {cashierRows(closedView.cashiers)}
        <Button type="button" variant="outline" className="h-11 w-full rounded-xl" onClick={() => printReport(closedView)}>
          <Printer className="me-2 h-4 w-4" />
          {t("printZ")}
        </Button>
        {/* Shift R5: hand the till to the next cashier: they switch in and open their shift from what was left. */}
        {onHandover ? (
          <Button variant="strong"
            type="button"
            className="h-11 w-full rounded-xl"
            onClick={() => {
              onOpenChange(false);
              onHandover();
            }}
          >
            <UserRound className="me-2 h-4 w-4" />
            {tk("handover")}
          </Button>
        ) : null}
      </div>
    );
  } else {
    const session = register.session;
    body = (
      <div className="space-y-4 p-5">
        {session ? (
          <p className="text-xs text-muted-foreground">
            {t("openedAt", { time: format.dateTime(new Date(session.openedAt), { dateStyle: "medium", timeStyle: "short" }) })}
            {details?.openedBy ? ` · ${details.openedBy}` : ""}
          </p>
        ) : null}
        {blind ? (
          <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">{tv("blindNote")}</p>
        ) : totals && expected ? (
          <div className="space-y-1.5 rounded-xl border p-3">
            {row(t("openingFloat"), fp(details?.openingFloat ?? 0))}
            {row(t("salesCount"), String(totals.salesCount))}
            {row(t("grossSales"), fp(totals.grossSales))}
            {TENDER_KINDS.filter((kind) => kind !== "cash" && expected[kind] !== 0).map((kind) => (
              <React.Fragment key={kind}>{row(tenderName(kind), fp(expected[kind]))}</React.Fragment>
            ))}
            {totals.cashTaken > 0 ? row(t("cashSales"), fp(totals.cashTaken)) : null}
            {totals.receiptsCash > 0 ? row(duesLabel, fp(totals.receiptsCash)) : null}
            {totals.cashIn > 0 ? row(t("cashIn"), fp(totals.cashIn)) : null}
            {totals.cashOut > 0 ? row(t("cashOut"), `−${fp(totals.cashOut)}`) : null}
            {totals.refunds > 0 ? row(t("cashRefunds"), `−${fp(totals.refunds)}`) : null}
            {(totals.coreDepositsIn ?? 0) > 0 ? row(tSafe("autoParts.cores.drawerIn", "Core deposits in"), fp(totals.coreDepositsIn ?? 0)) : null}
            {(totals.coreDepositsOut ?? 0) > 0 ? row(tSafe("autoParts.cores.drawerOut", "Core deposit refunds"), `−${fp(totals.coreDepositsOut ?? 0)}`) : null}
            <div className="border-t pt-1.5">{row(t("expectedCash"), fp(totals.expectedCash), true)}</div>
            {cashierRows(details?.cashiers)}
          </div>
        ) : register.isLoading ? (
          <div className="flex justify-center py-6">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : isOffline && session ? (
          <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">{t("totalsOffline")}</p>
        ) : null}
        {offlineNote}
        <div className="grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant="outline"
            className="h-11 rounded-xl"
            disabled={!can.moveCash}
            onClick={() => {
              setAmount(undefined);
              setStep("in");
            }}
          >
            <ArrowDownToLine className="me-1.5 h-4 w-4" />
            {t("cashIn")}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-11 rounded-xl"
            disabled={!can.moveCash}
            onClick={() => {
              setAmount(undefined);
              setStep("out");
            }}
          >
            <ArrowUpFromLine className="me-1.5 h-4 w-4" />
            {t("cashOut")}
          </Button>
          <Button type="button" variant="outline" className="h-11 rounded-xl" disabled={!details || blind} onClick={() => details && printReport(details)}>
            <Printer className="me-1.5 h-4 w-4" />
            {t("printX")}
          </Button>
          <Button variant="strong"
            type="button"
            className="h-11 rounded-xl"
            disabled={!can.close}
            onClick={() => {
              setCounted({});
              setDraft({});
              setLeftTyped(undefined);
              setApprovalNeeded(null);
              setApproverPin("");
              setStep("close");
            }}
          >
            <Lock className="me-1.5 h-4 w-4" />
            {t("closeRegister")}
          </Button>
        </div>
        {/* Shift R6 (G10): what the drawer opened with, on paper, for the cashier to sign or the safe log. */}
        {session ? (
          <button type="button" className="flex w-full items-center justify-center gap-1.5 text-xs font-medium text-action-ink hover:underline" onClick={printOpeningSlip}>
            <Printer className="h-3.5 w-3.5" />
            {tso("printOpening")}
          </button>
        ) : null}
        {kicksDrawer ? (
          <div className="flex items-center justify-between gap-2 border-t pt-3 text-xs">
            <button
              type="button"
              className="font-medium text-action-ink hover:underline disabled:opacity-50"
              disabled={!can.moveCash || (!drawer && !registerPrinter)}
              title={!drawer && !registerPrinter ? t("printerNotSet") : undefined}
              onClick={() => {
                setReason("");
                setStep("nosale");
              }}
            >
              {t("noSale")}
            </button>
            <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => setStep("printer")}>
              {drawer ? t("printerCurrent", { name: drawer.printerName }) : registerPrinter ? t("printerCurrent", { name: registerPrinter }) : t("printerSetUp")}
            </button>
          </div>
        ) : null}
      </div>
    );
  }

  // On <body>: inside the app's <main> (an `isolate` stacking context) the header's z-40 bar sat over the dialog's top.
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 animate-in fade-in duration-200"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onOpenChange(false);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("title")}
        className={cn(
          "max-h-[92dvh] w-full overflow-y-auto overscroll-contain rounded-2xl border bg-background shadow-2xl animate-in zoom-in-95 duration-200",
          step === "close" ? "max-w-lg" : "max-w-md",
        )}
      >
        {header}
        {body}
      </div>
    </div>,
    document.body,
  );
}
