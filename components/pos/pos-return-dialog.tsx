"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Minus } from "@/components/icons/i/minus";
import { Plus } from "@/components/icons/i/plus";
import { Printer } from "@/components/icons/i/printer";
import { Undo2 } from "@/components/icons/i/undo-2";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { ReturnSerialPicker, type ReturnSerial } from "@/components/inventory/return-serial-picker";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { cn } from "@/lib/utils";
import { quantizeToCurrency } from "@/lib/intl/money";
import { printSlip } from "@/lib/pos/print-slip";
import { newClientRequestId } from "@/lib/pos/offline-receipt";
import type { SaleRow, ReturnRow } from "@/lib/sales/sale-read";
import { RETURN_REASONS, type RefundMethod, type ReturnCondition } from "@/lib/sales/sale-types";
import { comboRefundTotal, groupReturnedLines, partQtyFor } from "@/lib/sales/combo-return";
import { useShell } from "@/components/shell/shell-provider";
import { CLINIC_RETURN_REASON_WORDS, defaultReturnReason, restockHintShown, returnReasonsFor } from "@/lib/pos/clinic-till-words";
import { useTillIndustry } from "@/components/pos/till/use-till-industry";
import { apGet, apPost, RETURN_REASONS as PARTS_RETURN_REASONS } from "@/lib/auto-parts/auto-parts-api";
import { getReturnRefundHook } from "@/components/pos/return-slots";
import { fetchWithManagerApproval } from "@/components/pos/manager-approval";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

type SerialReturnLine = { trackSerials?: boolean; soldSerials?: ReturnSerial[] };

/** Mirrors `GET /api/pos/returns/options`. */
interface ReturnOptions {
  saleId: string;
  number: string;
  status: string;
  currency: string;
  total: number;
  returnedTotal: number;
  due: number;
  customerId: string | null;
  customerName: string;
  lines: Array<SerialReturnLine & {
    saleLineId: string;
    name: string;
    sku?: string;
    unit: { symbol: string; decimals: number };
    qty: number;
    returnedQty: number;
    returnable: number;
    unitRefund: { amount: number; tax: number };
    kind: string;
    /** Posmic CG-37 (D-490): sold in a pack (its units: packs × factor). */
    pack?: { name: string; symbol: string; factor: number };
  }>;
  /** D2: combos come back whole, their parts with them; `refundLeft` is what the `returnable` still out refund in all. */
  combos?: Array<{
    comboId: string;
    name: string;
    sku?: string;
    qty: number;
    returnedQty: number;
    returnable: number;
    refundLeft: number;
    parts: Array<SerialReturnLine & { saleLineId: string; name: string; sku?: string; unit: { symbol: string; decimals: number }; qtyEach: number; kind: string }>;
  }>;
  refundMethods: RefundMethod[];
  tradeInExchangeOnly?: boolean;
  /** L1: what store credit, gift cards and points paid and can still take back — refunded there first. */
  balanceRefundable?: Array<{ method: string; amount: number; tradeIn?: true }>;
}

const REASONS = RETURN_REASONS;
// Clinic port D (posmic D-944): the clinic's reasons' words (pos.returns.reasons.<code>).
const CLINIC_WORDS: Readonly<Record<string, string>> = CLINIC_RETURN_REASON_WORDS;
const CONDITIONS: ReturnCondition[] = ["sellable", "damaged"];

export interface POSExchangeCredit {
  amount: number;
  returnId: string;
  reference: string;
}

interface POSReturnDialogProps {
  sale: SaleRow | null;
  onClose: () => void;
  fp: (amount: number) => string;
  isOffline: boolean;
  sessionRef: { registerSessionId?: string; registerSessionKey?: string };
  businessName?: string;
  paperWidth: 58 | 80;
  /** An exchange: the refund pays toward the sale rung up next. */
  onExchange: (credit: POSExchangeCredit) => void;
  /** The sale changed: the list behind should reload; cash left the drawer. */
  onReturned: (cashOut: number) => void;
  /** The till's register, for "Ask a manager" when the sale has none (roles review 10). */
  registerId?: string | null;
  /** BT port wave 1 (fashion): Settings → POS "Gift receipts": a return brought with one is an exchange. */
  giftReceipts?: boolean;
}

/**
 * Taking goods back at the till against one of its sales (main-app F6's
 * dialog on T1's own service): choose the lines, their quantity (in the
 * unit's decimals) and condition, see what comes back, choose how the money
 * goes. Online only (D-E13).
 */
export function POSReturnDialog({ sale, onClose, fp, isOffline, sessionRef, businessName, paperWidth, onExchange, onReturned, registerId = null, giftReceipts = false }: POSReturnDialogProps) {
  const t = useTranslations("pos.returns");
  const autoParts = useShell().features.includes("autoparts.vehicles");
  const partsText = useTranslations("autoParts.wrongFit");
  const [partsReason, setPartsReason] = React.useState<(typeof PARTS_RETURN_REASONS)[number] | "">("");
  const tSafe = useFallbackTranslator(useTranslations());
  const [options, setOptions] = React.useState<ReturnOptions | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [serialChoices, setSerialChoices] = React.useState<Record<string, string[]>>({});
  // A service already given is not goods back on the shelf: the cashier confirms its return once.
  const [serviceAsked, setServiceAsked] = React.useState(false);
  const [quantities, setQuantities] = React.useState<Record<string, number>>({});
  // Whole combos coming back, by the sale's combo; their parts' conditions sit with the lines' (P10).
  const [comboCounts, setComboCounts] = React.useState<Record<string, number>>({});
  const [conditions, setConditions] = React.useState<Record<string, ReturnCondition>>({});
  // Clinic port D (posmic CLN-D, D-944): a clinic offers its own reasons (lib/pos/clinic-till-words.ts) and starts on "Charged by mistake".
  const tillIndustry = useTillIndustry();
  const reasons = returnReasonsFor(tillIndustry, REASONS);
  const reasonWords = (code: string) => (code in CLINIC_WORDS && !REASONS.includes(code as (typeof REASONS)[number]) ? tSafe(`pos.returns.reasons.${code}`, CLINIC_WORDS[code]!) : t(`reasons.${code}`));
  const [reason, setReason] = React.useState<string>(() => defaultReturnReason(tillIndustry));
  const [note, setNote] = React.useState("");
  const [method, setMethod] = React.useState<RefundMethod | null>(null);
  const [fromGift, setFromGift] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [result, setResult] = React.useState<ReturnRow | null>(null);
  // One key per return, kept across retries until it goes through.
  const [requestId, setRequestId] = React.useState<string | null>(null);

  const saleId = sale?.id ?? null;
  const [loadedFor, setLoadedFor] = React.useState<string | null>(null);
  if (saleId !== loadedFor) {
    setLoadedFor(saleId);
    setOptions(null);
    setLoadError(null);
    setQuantities({});
    setSerialChoices({});
    setFromGift(false);
    setComboCounts({});
    setConditions({});
    setReason(defaultReturnReason(tillIndustry));
    setPartsReason("");
    setNote("");
    setMethod(null);
    setResult(null);
    setRequestId(null);
  }

  React.useEffect(() => {
    if (!saleId || isOffline) return;
    const controller = new AbortController();
    fetch(`/api/pos/returns/options?saleId=${encodeURIComponent(saleId)}`, { signal: controller.signal })
      .then(async (res) => {
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.success) throw new Error(json?.message || t("loadFailed"));
        const data = json.data as ReturnOptions;
        setOptions(data);
        setMethod(data.refundMethods[0] ?? null);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setLoadError(error instanceof Error ? error.message : t("loadFailed"));
      });
    return () => controller.abort();
  }, [saleId, isOffline, t]);

  const selectedSerials = (id: string, qty: number) => (serialChoices[id] ?? []).slice(0, Math.floor(qty));
  const lines = [
      ...(options?.lines ?? [])
        .filter((line) => (quantities[line.saleLineId] ?? 0) > 0)
        .map((line) => ({
          saleLineId: line.saleLineId,
          qty: quantities[line.saleLineId]!,
          condition: conditions[line.saleLineId] ?? ("sellable" as ReturnCondition),
          serials: line.trackSerials ? selectedSerials(line.saleLineId, quantities[line.saleLineId]!) : undefined,
        })),
      // A combo's every part, k combos' worth each (D2).
      ...(options?.combos ?? [])
        .filter((combo) => (comboCounts[combo.comboId] ?? 0) > 0)
        .flatMap((combo) =>
          combo.parts.map((part) => ({
            saleLineId: part.saleLineId,
            qty: partQtyFor(comboCounts[combo.comboId]!, part.qtyEach),
            serials: part.trackSerials ? selectedSerials(part.saleLineId, partQtyFor(comboCounts[combo.comboId]!, part.qtyEach)) : undefined,
            condition: conditions[part.saleLineId] ?? ("sellable" as ReturnCondition),
          })),
        ),
  ];
  const serialsUnnamed = lines.some((line) => line.serials && line.serials.length !== line.qty);
  const currency = options?.currency ?? "USD";
  const previewTotal = quantizeToCurrency(
    (options?.lines ?? []).reduce((sum, line) => sum + (line.unitRefund.amount + line.unitRefund.tax) * (quantities[line.saleLineId] ?? 0), 0) +
      (options?.combos ?? []).reduce((sum, combo) => sum + comboRefundTotal(combo.refundLeft, comboCounts[combo.comboId] ?? 0, combo.returnable, currency), 0),
    currency,
  );
  const dueReduced = options ? Math.min(options.due, previewTotal) : 0;
  const afterDue = quantizeToCurrency(previewTotal - dueReduced, currency);
  // Balances first (L1): the part paid with store credit, a gift card or points goes back there.
  const balanceShares = (options?.balanceRefundable ?? []).filter((share) => !fromGift || !share.tradeIn);
  const otherBalances = Math.min(afterDue, balanceShares.filter((share) => !share.tradeIn).reduce((sum, share) => sum + share.amount, 0));
  const tradeInCredit = quantizeToCurrency(Math.min(afterDue - otherBalances, balanceShares.filter((share) => share.tradeIn).reduce((sum, share) => sum + share.amount, 0)), currency);
  const backToBalances = quantizeToCurrency(
    otherBalances + tradeInCredit,
    currency,
  );
  const paidOut = quantizeToCurrency(afterDue - backToBalances, currency);
  const balanceLabel = (method: string) =>
    method === "loyalty" ? tSafe("pos.tenders.loyalty", "Loyalty points") : method === "gift_card" ? tSafe("pos.tenders.gift_card", "Gift card") : tSafe("pos.tenders.store_credit", "Store credit");
  const balanceLine = (entry: { method: string; amount: number; points?: number; cardNumber?: string }) =>
    entry.method === "loyalty" && entry.points
      ? tSafe("loyalty.returns.backToPoints", "{points} points back ({amount})", { points: entry.points, amount: fp(entry.amount) })
      : entry.method === "gift_card"
        ? tSafe("loyalty.returns.backToCard", "{amount} back on gift card {card}", { amount: fp(entry.amount), card: entry.cardNumber ?? "" })
        : tSafe("loyalty.returns.backToCredit", "{amount} back to store credit", { amount: fp(entry.amount) });
  const balancesOf = (data: ReturnRow) => quantizeToCurrency((data.refund.balances ?? []).reduce((sum, entry) => sum + entry.amount, 0), currency);

  if (!sale) return null;

  const canSubmit = Boolean(options) && lines.length > 0 && Boolean(method) && !submitting && !isOffline && !(reason === "other" && !note.trim()) && !serialsUnnamed;

  const serialPicker = (line: SerialReturnLine & { saleLineId: string }, qty: number) =>
    line.trackSerials && qty > 0 ? (
      <ReturnSerialPicker units={line.soldSerials ?? []} count={qty} selected={selectedSerials(line.saleLineId, qty)}
        onChange={(serials) => setSerialChoices((current) => ({ ...current, [line.saleLineId]: serials }))} />
    ) : null;

  // The services the return takes back (a line's or a combo's part's), which were already given.
  const servicesBack = lines.some((entry) =>
    [...(options?.lines ?? []), ...(options?.combos ?? []).flatMap((combo) => combo.parts)].some((line) => line.saleLineId === entry.saleLineId && line.kind === "service"),
  );

  const submit = async (serviceConfirmed = false) => {
    if (!canSubmit || !method || !options) return;
    if (servicesBack && !serviceConfirmed) return void setServiceAsked(true);
    setServiceAsked(false);
    const key = requestId ?? newClientRequestId();
    setRequestId(key);
    setSubmitting(true);
    try {
      const payload = { saleId: options.saleId, lines, reason, note: note.trim() || undefined, refundMethod: method, requestId: key, ...sessionRef, ...(fromGift ? { giftReceipt: true } : {}) };
      // Roles review 10: without `pos.return`, or past the refund limit, a manager approves this one return
      // (checked where the sale was rung up, as the return itself is).
      const res = await fetchWithManagerApproval(
        (approval) => fetch("/api/pos/returns", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(approval ? { ...payload, approval } : payload) }),
        { registerId: sale.registerId ?? registerId },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        toast.error(json?.message || t("failed"));
        return;
      }
      setRequestId(null);
      const data = json.data.return as ReturnRow;
      setResult(data);
      if (autoParts && partsReason) {
        try {
          const vehicle = await apGet<{ lines: Array<{ saleLineId: string }> }>(`/sales/${options.saleId}/vehicle`);
          if (data.lines.some((line) => vehicle.lines.some((entry) => entry.saleLineId === line.saleLineId))) {
            await apPost(`/returns/${data.id}/vehicle`, { reason: partsReason });
          }
        } catch {
          toast.error(partsText("linkFailed"));
        }
      }
      onReturned(data.refund.method === "cash" ? data.refund.amount : 0);
      toast.success(t("done", { numbers: data.number }));
      if (data.refund.method === "exchange" && data.refund.amount > 0) {
        onExchange({ amount: data.refund.amount, returnId: data.id, reference: t("exchangeReference", { numbers: data.number }) });
      }
    } catch {
      toast.error(t("failed"));
    } finally {
      setSubmitting(false);
    }
  };

  const printReturnSlip = () => {
    if (!result || !options) return;
    // A combo once, "Family Pack × 1", its parts under it (P9).
    const saleLines = (options.combos ?? []).flatMap((combo) => combo.parts.map((part) => ({ id: part.saleLineId, comboId: combo.comboId, comboQtyEach: part.qtyEach })));
    const combos = (options.combos ?? []).map((combo) => ({ id: combo.comboId, name: combo.name }));
    const rows: Array<[string, string]> = [
      [t("slipSale"), options.number],
      ...groupReturnedLines(result.lines, saleLines, combos).flatMap((row) =>
        row.kind === "line"
          ? [[`${row.line.qty} × ${row.line.name}`, t(`conditions.${row.line.condition}`)] as [string, string]]
          : [
              [`${row.name} × ${row.qty}`, tSafe("pos.combo.badge", "Combo")] as [string, string],
              ...row.parts.map((line) => [`  ${line.qty} × ${line.name}`, t(`conditions.${line.condition}`)] as [string, string]),
            ],
      ),
      [t("reason"), reasons.includes(reason) ? reasonWords(reason) : reason],
      [t("refundTotal"), fp(result.total)],
      ...((result.refund.balances ?? []).map((entry) => [balanceLabel(entry.method), balanceLine(entry)]) as Array<[string, string]>),
      [t("refundTo"), `${t(`methods.${result.refund.method}`)} ${fp(result.refund.amount)}`],
      ...(quantizeToCurrency(result.total - result.refund.amount - balancesOf(result), currency) > 0
        ? ([[t("offAccount"), fp(quantizeToCurrency(result.total - result.refund.amount - balancesOf(result), currency))]] as Array<[string, string]>)
        : []),
    ];
    if (!printSlip({ title: t("slipTitle"), heading: [businessName, result.number], rows, footer: note.trim() || null, paperWidth })) toast.error(t("printBlocked"));
  };

  const doneMessage = (data: ReturnRow) => {
    if (data.refund.method === "exchange") return t("doneExchange", { amount: fp(data.refund.amount) });
    if (data.refund.method === "store_credit") return t("doneCredit", { amount: fp(data.refund.amount) });
    if (data.refund.method === "cash") return t("doneCash", { amount: fp(data.refund.amount) });
    return t("doneRefunded", { amount: fp(data.refund.amount) });
  };

  let body: React.ReactNode;
  if (isOffline) {
    body = <p className="p-5 text-sm text-muted-foreground">{t("offline")}</p>;
  } else if (loadError) {
    body = <p className="p-5 text-sm text-status-danger-ink">{loadError}</p>;
  } else if (!options) {
    body = (
      <div className="flex justify-center p-10">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  } else if (result) {
    const hook = getReturnRefundHook(result.refund.method as RefundMethod);
    body = (
      <div className="space-y-4 p-5">
        <div className="rounded-xl bg-status-success/10 px-4 py-3 text-sm text-status-success-ink">
          <p className="font-semibold">{t("done", { numbers: result.number })}</p>
          <p className="mt-1">{doneMessage(result)}</p>
          {(result.refund.balances ?? []).map((entry, index) => (
            <p key={index} className="mt-1">
              {balanceLine(entry)}
            </p>
          ))}
          {quantizeToCurrency(result.total - result.refund.amount - balancesOf(result), currency) > 0 ? (
            <p className="mt-1">{t("offAccountNote", { amount: fp(quantizeToCurrency(result.total - result.refund.amount - balancesOf(result), currency)) })}</p>
          ) : null}
          {hook?.done ? <div className="mt-1">{hook.done({ saleReturn: result, fp })}</div> : null}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="outline" className="h-11 rounded-xl" onClick={printReturnSlip}>
            <Printer className="me-1.5 h-4 w-4" />
            {t("print")}
          </Button>
          <Button variant="strong" type="button" className="h-11 rounded-xl" onClick={onClose}>
            {t("close")}
          </Button>
        </div>
      </div>
    );
  } else {
    const returnable = [...options.lines.filter((line) => line.returnable > 0), ...(options.combos ?? []).filter((combo) => combo.returnable > 0)];
    // Posmic CG-37 (D-490): a line sold in a pack comes back a pack at a time (its units: packs × factor).
    const step = (line: ReturnOptions["lines"][number]) => (line.pack ? line.pack.factor : 1 / 10 ** line.unit.decimals);
    body = (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          {options.status === "voided" ? <p className="text-sm text-muted-foreground">{t("voided")}</p> : returnable.length === 0 ? <p className="text-sm text-muted-foreground">{t("nothingReturnable")}</p> : null}
          <ul className="space-y-2">
            {options.lines.map((line) => {
              const quantity = quantities[line.saleLineId] ?? 0;
              const blocked = line.returnable <= 0;
              return (
                <li key={line.saleLineId} className={cn("rounded-xl border p-3", blocked && "opacity-60")}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{line.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {fp(line.unitRefund.amount + line.unitRefund.tax)} · {blocked ? t("allReturned") : t("returnable", { count: line.returnable, unit: line.unit.symbol })}
                      </p>
                      {line.pack && quantity > 0 ? (
                        <p className="text-xs text-muted-foreground" data-return-packs={line.saleLineId}>
                          {`${Math.round((quantity / line.pack.factor) * 1e6) / 1e6} ${line.pack.symbol}`}
                        </p>
                      ) : null}
                    </div>
                    {!blocked ? (
                      <div className="flex shrink-0 items-center gap-1">
                        <Button type="button" variant="outline" size="icon" className="h-8 w-8 rounded-lg" disabled={quantity <= 0} aria-label={t("less")} onClick={() => setQuantities((prev) => ({ ...prev, [line.saleLineId]: Math.max(0, Math.round((quantity - step(line)) * 1e6) / 1e6) }))}>
                          <Minus className="h-3.5 w-3.5" />
                        </Button>
                        {line.unit.decimals > 0 ? (
                          <Input
                            type="number"
                            min={0}
                            max={line.returnable}
                            step={step(line)}
                            value={quantity}
                            onChange={(event) => setQuantities((prev) => ({ ...prev, [line.saleLineId]: Math.min(line.returnable, Math.max(0, Number(event.target.value) || 0)) }))}
                            className="h-8 w-20 rounded-lg text-center text-sm tabular-nums"
                            aria-label={line.name}
                          />
                        ) : (
                          <span className="w-7 text-center text-sm font-semibold tabular-nums">{quantity}</span>
                        )}
                        <Button type="button" variant="outline" size="icon" className="h-8 w-8 rounded-lg" disabled={quantity >= line.returnable} aria-label={t("more")} onClick={() => setQuantities((prev) => ({ ...prev, [line.saleLineId]: Math.min(line.returnable, Math.round((quantity + step(line)) * 1e6) / 1e6) }))}>
                          <Plus className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  {quantity > 0 && line.kind === "stock" ? (
                    <label className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      {t("condition")}
                      <NativeSelect size="sm" className="rounded-lg bg-background px-2 text-xs text-foreground" value={conditions[line.saleLineId] ?? "sellable"} onChange={(event) => setConditions((prev) => ({ ...prev, [line.saleLineId]: event.target.value as ReturnCondition }))}>
                        {CONDITIONS.map((condition) => (
                          <option key={condition} value={condition}>
                            {t(`conditions.${condition}`)}
                          </option>
                        ))}
                      </NativeSelect>
                    </label>
                  ) : null}
                  {serialPicker(line, quantities[line.saleLineId] ?? 0)}
                </li>
              );
            })}
          </ul>
          {(options.combos ?? []).length > 0 ? (
            <ul className="space-y-2" data-testid="return-combos">
              {(options.combos ?? []).map((combo) => {
                const count = comboCounts[combo.comboId] ?? 0;
                const blocked = combo.returnable <= 0;
                const setCount = (next: number) => setComboCounts((prev) => ({ ...prev, [combo.comboId]: Math.min(combo.returnable, Math.max(0, next)) }));
                return (
                  <li key={combo.comboId} className={cn("rounded-xl border p-3", blocked && "opacity-60")} data-combo-return="">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="flex items-center gap-1.5 text-sm font-medium">
                          <span className="truncate">{combo.name}</span>
                          <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-caption font-medium text-action-ink">{tSafe("pos.combo.badge", "Combo")}</span>
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {blocked ? t("allReturned") : `${fp(comboRefundTotal(combo.refundLeft, 1, combo.returnable, currency))} · ${t("comboReturnable", { count: combo.returnable, qty: combo.qty })}`}
                        </p>
                      </div>
                      {!blocked ? (
                        <div className="flex shrink-0 items-center gap-1">
                          <Button type="button" variant="outline" size="icon" className="h-8 w-8 rounded-lg" disabled={count <= 0} aria-label={t("less")} onClick={() => setCount(count - 1)}>
                            <Minus className="h-3.5 w-3.5" />
                          </Button>
                          <span className="w-7 text-center text-sm font-semibold tabular-nums" aria-label={combo.name}>
                            {count}
                          </span>
                          <Button type="button" variant="outline" size="icon" className="h-8 w-8 rounded-lg" disabled={count >= combo.returnable} aria-label={t("more")} onClick={() => setCount(count + 1)}>
                            <Plus className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      ) : null}
                    </div>
                    {/* Whole combos only (D2); each item's own condition (P10). */}
                    <ul className="mt-2 space-y-1 border-s-2 ps-3">
                      {combo.parts.map((part) => (
                        <li key={part.saleLineId} className="space-y-1 text-xs text-muted-foreground">
                          <div className="flex items-center justify-between gap-2">
                          <span className="min-w-0 truncate">{t("comboPart", { qty: partQtyFor(Math.max(1, count), part.qtyEach), unit: part.unit.symbol, name: part.name })}</span>
                          {count > 0 && part.kind === "stock" ? (
                            <NativeSelect
                              size="sm"
                              className="shrink-0 rounded-lg bg-background px-2 text-xs text-foreground"
                              value={conditions[part.saleLineId] ?? "sellable"}
                              aria-label={`${t("condition")}: ${part.name}`}
                              onChange={(event) => setConditions((prev) => ({ ...prev, [part.saleLineId]: event.target.value as ReturnCondition }))}
                            >
                              {CONDITIONS.map((condition) => (
                                <option key={condition} value={condition}>
                                  {t(`conditions.${condition}`)}
                                </option>
                              ))}
                            </NativeSelect>
                          ) : null}
                          </div>
                          {serialPicker(part, partQtyFor(count, part.qtyEach))}
                        </li>
                      ))}
                    </ul>
                    {!blocked ? <p className="mt-2 text-xs text-muted-foreground">{t("comboWhole")}</p> : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
          {/* Clinic port D: in a clinic only while a stock line can come back (a consultation goes back into no stock). */}
          {restockHintShown(tillIndustry, [...(options?.lines ?? []).filter((line) => line.returnable > 0), ...(options?.combos ?? []).filter((combo) => combo.returnable > 0).flatMap((combo) => combo.parts)]) ? <p className="text-xs text-muted-foreground">{t("restockHint")}</p> : null}
          {returnable.length > 0 ? (
            <div className="space-y-2">
              <label className="block text-small font-medium text-muted-foreground" htmlFor="pos-return-reason">
                {t("reason")}
              </label>
              <NativeSelect id="pos-return-reason" className="h-10 w-full rounded-xl bg-background" value={reason} onChange={(event) => setReason(event.target.value)}>
                {reasons.map((code) => (
                  <option key={code} value={code}>
                    {reasonWords(code)}
                  </option>
                ))}
              </NativeSelect>
              {autoParts ? (
                <NativeSelect aria-label={partsText("partReturnReason")} value={partsReason} onChange={(event) => setPartsReason(event.target.value as typeof partsReason)}>
                  <option value="">{partsText("partReturnReason")}</option>
                  {PARTS_RETURN_REASONS.map((value) => <option key={value} value={value}>{partsText(`reasons.${value}`)}</option>)}
                </NativeSelect>
              ) : null}
              <Input value={note} onChange={(event) => setNote(event.target.value)} placeholder={reason === "other" ? t("noteRequired") : t("notePlaceholder")} aria-label={t("note")} className="h-10 rounded-xl" maxLength={1000} />
            </div>
          ) : null}
          {returnable.length > 0 ? (
            <div className="space-y-2">
              {giftReceipts && options.refundMethods.includes("exchange") ? (
                <label className="flex items-start gap-2 rounded-xl border px-3 py-2 text-sm" data-return-gift="">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4"
                    checked={fromGift}
                    onChange={(event) => {
                      setFromGift(event.target.checked);
                      if (event.target.checked) setMethod("exchange");
                    }}
                  />
                  <span>
                    {tSafe("pos.returns.giftReceipt", "Brought with a gift receipt")}
                    <span className="block text-xs text-muted-foreground">{tSafe("pos.returns.giftReceiptHint", "The refund is an exchange for something else, never money.")}</span>
                  </span>
                </label>
              ) : null}
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("refundTo")}</p>
              <div className="grid grid-cols-2 gap-2">
                {options.refundMethods.map((candidate) => (
                  <button key={candidate} type="button" disabled={fromGift && candidate !== "exchange"} onClick={() => setMethod(candidate)} className={cn("rounded-xl border px-3 py-2 text-left text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50", method === candidate ? "border-primary bg-primary/5 font-medium" : "hover:bg-muted")} aria-pressed={method === candidate}>
                    {t(`methods.${candidate}`)}
                  </button>
                ))}
              </div>
              {method === "exchange" ? <p className="text-xs text-muted-foreground">{t("exchangeHint")}</p> : null}
              {method ? getReturnRefundHook(method)?.hint?.({ customerId: options.customerId, fp }) : null}
            </div>
          ) : null}
        </div>
        {returnable.length > 0 ? (
          <div className="space-y-2 border-t bg-muted/30 px-5 py-4">
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">{t("refundTotal")}</span>
              <span className="font-semibold tabular-nums">{lines.length ? fp(previewTotal) : "—"}</span>
            </div>
            {dueReduced > 0 && lines.length ? <p className="text-xs text-muted-foreground">{t("dueFirst", { due: fp(dueReduced), paid: fp(afterDue) })}</p> : null}
            {options.tradeInExchangeOnly && lines.length > 0 ? (
              <p className="text-xs text-muted-foreground">{tSafe("electronics.returns.tradeInExchange", "{amount} for another purchase. Cash refund: {cash}.", { amount: fp(paidOut), cash: fp(0) })}</p>
            ) : null}
            {tradeInCredit > 0 && lines.length > 0 ? (
              <p className="text-xs text-muted-foreground">{tSafe("electronics.returns.tradeInSplit", "{credit} in store credit for the trade-in. {rest} by the method chosen.", { credit: fp(tradeInCredit), rest: fp(paidOut) })}</p>
            ) : null}
            {otherBalances > 0 && lines.length ? (
              <p className="text-xs text-muted-foreground">
                {tSafe("loyalty.returns.balancesFirst", "{balances} goes back to {methods} first (it was paid that way); {rest} by the method chosen.", {
                  balances: fp(otherBalances),
                  methods: [...new Set(balanceShares.filter((share) => !share.tradeIn).map((share) => balanceLabel(share.method)))].join(", "),
                  rest: fp(quantizeToCurrency(paidOut + tradeInCredit, currency)),
                })}
              </p>
            ) : null}
            {serviceAsked && servicesBack ? (
              // Asked before a service already given comes back like goods.
              <div role="alertdialog" aria-live="assertive" className="space-y-2 rounded-xl border border-status-warning/40 bg-status-warning/10 p-3 text-small" data-service-return="">
                <p className="font-medium text-status-warning-ink">{tSafe("pos.return.serviceGiven", "This service was already given — return it?")}</p>
                <div className="flex gap-2">
                  <Button type="button" size="sm" className="rounded-lg" disabled={!canSubmit} onClick={() => void submit(true)}>
                    {tSafe("pos.return.serviceGivenConfirm", "Return it")}
                  </Button>
                  <Button type="button" size="sm" variant="outline" className="rounded-lg" onClick={() => setServiceAsked(false)}>
                    {tSafe("common.cancel", "Cancel")}
                  </Button>
                </div>
              </div>
            ) : (
              <Button type="button" className="h-11 w-full rounded-xl" disabled={!canSubmit} onClick={() => void submit()}>
                {submitting ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Undo2 className="me-2 h-4 w-4" />}
                {t("submit")}
              </Button>
            )}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 animate-in fade-in duration-200"
      onClick={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={t("title")} className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border bg-background shadow-2xl">
        <div className="flex items-center justify-between border-b px-5 py-3.5">
          <div>
            <h2 className="text-base font-semibold">{t("title")}</h2>
            <p className="font-mono text-xs text-muted-foreground">{sale.number}</p>
          </div>
          <Button type="button" variant="ghost" size="icon" className="h-8 w-8 rounded-full" onClick={onClose} disabled={submitting} aria-label={t("close")}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        {body}
      </div>
    </div>
  );
}
