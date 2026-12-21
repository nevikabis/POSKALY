"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { hGet, hPost, num, requestKey, type DeskTender, type Folio, type FolioListRow } from "@/lib/hotel/hotel-api";
import { useDeskTenders } from "@/lib/hotel/use-desk-tenders";
import { previewFolioBill, type FolioBillPreview, type FolioDiscountBody } from "@/lib/hotel/hotel-billing-api";
import type { HotelCan } from "@/lib/hotel/hotel-sections";
import { DeskDrawerLine, useDeskDrawer } from "./desk-drawer";
import { FolioCorrections } from "./folio-corrections";
import { FolioSplitAndAccount } from "./folio-split-account";
import { FolioPapers } from "./folio-papers";
import { kindWord } from "./guest-bill-print";
import { usePrintBill } from "./use-print-bill";

/**
 * BT H2 Hotel (D-784): one folio. Its lines (room nights at their posted amounts, extras, early and late charges, damages, sales
 * charged to the room; a reversed or moved line struck through), the totals, deposits and money. With `hotel.folio`, while open:
 * an extra, damages or an adjustment; a line taken off with a reason; lines moved to another open folio of the branch (a
 * company's); the final bill (one sale, once); the settlement (payments for the balance, or the deposits' rest refunded). The
 * print is the proforma until the folio is billed, then the final bill with its sale's number.
 *
 * HC lane B (D-811): the bill is previewed first (its lines in their tax groups, the discount, VAT, the service charge, the
 * deposits, what is due) and only then confirmed and settled with the preview's version: a folio changed since (a room charge,
 * a payment) answers a new preview to confirm again (HC-08). Payments and refunds go into the drawer open at this device, or
 * without one with a reason (HC-03). Food and drink is a kind of charge (`fnb`). A billed folio is corrected by a credit note
 * or a supplemental invoice (HC-34), never opened again.
 */

const CHARGE_KINDS = ["extra", "fnb", "damage", "adjustment"] as const;
/** A ConflictError's details when the folio changed since its preview. */
const changedPreviewOf = (error: unknown): FolioBillPreview | null => {
  const details = (error as { details?: { code?: string; preview?: FolioBillPreview } } | null)?.details;
  return details?.code === "FOLIO_CHANGED" && details.preview ? details.preview : null;
};

export function FolioDialog({ id, can, startAt, onClose, onChanged }: { id: string; can: HotelCan; /** D-820: opened at its charge form (the room map). */ startAt?: "charge"; onClose: () => void; onChanged: () => void }) {
  const t = useTranslations("hotel.folio");
  // B3: a payment offers the shop's switched-on ways to pay, in its currency.
  const tenders = useDeskTenders();
  const [folio, setFolio] = useState<Folio | null>(null);
  const [targets, setTargets] = useState<FolioListRow[]>([]);
  const [charge, setCharge] = useState<{ kind: (typeof CHARGE_KINDS)[number]; description: string; quantity: string; unitPrice: string; reason: string }>({ kind: "extra", description: "", quantity: "1", unitPrice: "", reason: "" });
  const [picked, setPicked] = useState<string[]>([]);
  const [target, setTarget] = useState("");
  const [reversing, setReversing] = useState<{ lineId: string; reason: string } | null>(null);
  // BT hotel test fixes (D-796): a discount (an amount) on the final bill, sent with the bill or the settlement that makes it.
  const [discount, setDiscount] = useState("");
  const [discountReason, setDiscountReason] = useState("");
  const discountValue = (): FolioDiscountBody => (num(discount) > 0 ? { type: "amount", value: discount.trim(), reason: discountReason.trim() || null } : null);
  const [preview, setPreview] = useState<FolioBillPreview | null>(null);
  const drawer = useDeskDrawer();
  // Posmic D-824, POS-181: the guest bill printed as its own page.
  const printer = usePrintBill();
  const [payments, setPayments] = useState<Array<{ key: string; method: DeskTender; amount: string; reference: string }>>([]);
  const [refundMethod, setRefundMethod] = useState<DeskTender | "">("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const read = await hGet<Folio>(`/folios/${id}`);
      setFolio(read);
      setPayments([{ key: requestKey("pay"), method: "cash", amount: num(read.totals.balance) > 0 ? read.totals.balance : "", reference: "" }]);
      if (can.folio && read.status === "open") setTargets((await hGet<{ folios: FolioListRow[] }>("/folios", { locationId: read.locationId, status: "open" })).folios.filter((row) => row.id !== read.id));
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
      onClose();
    }
  }, [id, can.folio, onClose, t]);
  useEffect(() => void load(), [load]);

  const run = async (work: () => Promise<Folio>, done?: string) => {
    setBusy(true);
    try {
      const next = await work();
      setFolio(next);
      setPicked([]);
      if (done) toast.success(done);
      onChanged();
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  const fillPayments = (amount: string) => setPayments([{ key: requestKey("pay"), method: "cash", amount: num(amount) > 0 ? amount : "", reference: "" }]);

  /** HC-08: the bill as it will be made, before anything is written. */
  const takePreview = async (folioId: string) => {
    setBusy(true);
    try {
      const next = await previewFolioBill(folioId, discountValue());
      setPreview(next);
      fillPayments(next.balance);
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  /** HC-08: the preview confirmed: the bill made (if it still has lines) and the folio settled; a stale preview answers a new one. */
  const confirm = async (folioId: string, shown: FolioBillPreview) => {
    setBusy(true);
    try {
      const due = num(shown.balance);
      const next = await hPost<Folio>(`/folios/${folioId}/settle`, {
        payments: due > 0 ? payments.filter((payment) => num(payment.amount) > 0).map((payment) => ({ method: payment.method, amount: payment.amount, reference: payment.reference.trim() || null })) : [],
        refundMethod: refundMethod || null,
        version: shown.version,
        discount: discountValue(),
        ...(due !== 0 ? drawer.body() : {}),
      });
      setFolio(next);
      setPreview(null);
      toast.success(t("settled"));
      onChanged();
      await load();
    } catch (error) {
      const fresh = changedPreviewOf(error);
      if (fresh) {
        setPreview(fresh);
        fillPayments(fresh.balance);
        toast.error(t("preview.changed"));
      } else {
        toast.error(describeApiError(error, t("saveFailed")));
      }
    } finally {
      setBusy(false);
    }
  };

  if (!folio) return null;
  const open = folio.status === "open";
  const version = folio.version;
  const balance = num(folio.totals.balance);
  const unbilled = num(folio.totals.unbilled);

  return (
    <Dialog open onOpenChange={(value) => (value ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto" data-testid="hotel-folio">
        <DialogHeader>
          <DialogTitle>{t("title", { number: folio.number })}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 text-small" data-print-area="hotel-folio">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={folio.status === "closed" ? "neutral" : folio.status === "billed" ? "warning" : "info"}>{t(`statuses.${folio.status}`)}</Badge>
            <span className="font-medium">{folio.payer.name}</span>
            <span className="text-ink-3">{t(`kinds.${folio.kind}`)}</span>
            {folio.reservation ? <span className="text-ink-3">· {t("stay", { number: folio.reservation.number, arrival: folio.reservation.arrival, departure: folio.reservation.departure })}</span> : null}
            {folio.room ? <span className="text-ink-3">· {t("room", { number: folio.room.number })}</span> : null}
          </div>
          <p className="font-semibold">{folio.finalSale ? t("finalBill", { sale: folio.finalSale.number ?? "", total: folio.finalSale.total }) : folio.status === "closed" ? t("closedBill") : t("proforma")}</p>

          <table className="w-full">
            <tbody>
              {folio.lines.map((line) => (
                <tr key={line.id} className={`border-t ${line.open ? "" : "text-ink-3 line-through"}`}>
                  {open && can.folio ? (
                    <td className="py-1 pe-2">
                      {line.open && line.entry !== "reversal" && line.entry !== "transfer_out" ? (
                        <input type="checkbox" aria-label={t("pick")} checked={picked.includes(line.id)} onChange={(event) => setPicked(event.target.checked ? [...picked, line.id] : picked.filter((entry) => entry !== line.id))} />
                      ) : null}
                    </td>
                  ) : null}
                  <td className="py-1">
                    {line.description}
                    {line.reason ? <span className="block text-ink-3">{line.reason}</span> : null}
                  </td>
                  <td className="py-1 text-ink-3">{t(`lineKinds.${line.kind}`)}</td>
                  <td className="py-1 text-end">{num(line.quantity) !== 1 ? `${num(line.quantity)} × ${line.unitPrice}` : ""}</td>
                  <td className="py-1 text-end font-medium">{line.amount}</td>
                  {open && can.folio ? (
                    <td className="py-1 ps-2 text-end">
                      {line.open && line.kind !== "room_charge" && (line.entry === "charge" || line.entry === "transfer_in" || (line.entry as string) === "split_in") ? (
                        <Button size="sm" variant="ghost" onClick={() => setReversing({ lineId: line.id, reason: "" })}>{t("reverse")}</Button>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              ))}
              {folio.lines.length === 0 ? (
                <tr>
                  <td className="py-2 text-ink-3">{t("noLines")}</td>
                </tr>
              ) : null}
            </tbody>
          </table>

          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
            {(["billed", "unbilled", "charges", "paid", "deposits", "balance"] as const).map((key) => (
              <div key={key} className="flex justify-between gap-2">
                <dt className="text-ink-3">{t(`totals.${key}`)}</dt>
                <dd className={key === "balance" ? "font-semibold" : ""}>{folio.totals[key]}</dd>
              </div>
            ))}
          </dl>

          {folio.money.length ? (
            <details>
              <summary className="cursor-pointer text-ink-3">{t("money", { count: folio.money.length })}</summary>
              <ul className="mt-1 space-y-0.5 text-ink-3">
                {folio.money.map((entry) => <li key={entry.id}>{new Date(entry.at).toLocaleString()} · {t(`moneyKinds.${entry.kind}`)} · {entry.amount}{entry.method ? ` · ${t.has(`tenders.${entry.method}`) ? t(`tenders.${entry.method}`) : kindWord(entry.method)}` : ""}</li>)}
              </ul>
            </details>
          ) : null}

          {reversing ? (
            <div className="flex flex-wrap items-center gap-2 border-t pt-3">
              <Input className="w-72" aria-label={t("reverseReason")} placeholder={t("reverseReason")} value={reversing.reason} onChange={(event) => setReversing({ ...reversing, reason: event.target.value })} />
              <Button size="sm" disabled={busy || !reversing.reason.trim()} onClick={() => void run(async () => { const next = await hPost<Folio>(`/folios/${folio.id}/lines/${reversing.lineId}/reverse`, { reason: reversing.reason.trim(), version }); setReversing(null); return next; }, t("reversed"))}>{t("reverseConfirm")}</Button>
              <Button size="sm" variant="ghost" onClick={() => setReversing(null)}>{t("cancel")}</Button>
            </div>
          ) : null}

          {open && can.folio ? (
            <div className="space-y-2 border-t pt-3">
              <h3 className="font-semibold">{t("chargeTitle")}</h3>
              <div className="flex flex-wrap items-center gap-2">
                <NativeSelect className="w-36" aria-label={t("chargeKind")} value={charge.kind} onChange={(event) => setCharge({ ...charge, kind: event.target.value as (typeof CHARGE_KINDS)[number] })}>
                  {CHARGE_KINDS.map((kind) => <option key={kind} value={kind}>{t(`lineKinds.${kind}`)}</option>)}
                </NativeSelect>
                <Input className="w-56" autoFocus={startAt === "charge"} aria-label={t("description")} placeholder={t("description")} value={charge.description} onChange={(event) => setCharge({ ...charge, description: event.target.value })} />
                <Input className="w-20" inputMode="decimal" aria-label={t("quantity")} value={charge.quantity} onChange={(event) => setCharge({ ...charge, quantity: event.target.value })} />
                <Input className="w-28" inputMode="decimal" aria-label={t("unitPrice")} placeholder={t("unitPrice")} value={charge.unitPrice} onChange={(event) => setCharge({ ...charge, unitPrice: event.target.value })} />
                {charge.kind === "damage" ? <Input className="w-56" aria-label={t("reason")} placeholder={t("reason")} value={charge.reason} onChange={(event) => setCharge({ ...charge, reason: event.target.value })} /> : null}
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy || !charge.description.trim() || !(num(charge.unitPrice) > 0) || (charge.kind === "damage" && !charge.reason.trim())}
                  onClick={() =>
                    void run(async () => {
                      const next = await hPost<Folio>(`/folios/${folio.id}/charges`, { kind: charge.kind, description: charge.description.trim(), quantity: charge.quantity || "1", unitPrice: charge.unitPrice, reason: charge.reason.trim() || null, version });
                      setCharge({ kind: charge.kind, description: "", quantity: "1", unitPrice: "", reason: "" });
                      return next;
                    }, t("charged"))
                  }
                >
                  {t("post")}
                </Button>
              </div>
              {picked.length ? (
                <div className="flex flex-wrap items-center gap-2">
                  <NativeSelect className="w-72" aria-label={t("moveTo")} value={target} onChange={(event) => setTarget(event.target.value)}>
                    <option value="">{t("moveTo")}</option>
                    {targets.map((row) => <option key={row.id} value={row.id}>{row.number} · {row.payer.name}</option>)}
                  </NativeSelect>
                  <Button size="sm" variant="secondary" disabled={busy || !target} onClick={() => void run(() => hPost<Folio>(`/folios/${folio.id}/transfer`, { lineIds: picked, toFolioId: target, version }), t("transferred"))}>{t("transfer", { count: picked.length })}</Button>
                </div>
              ) : null}
              {/* BT H6 (D-790): split one picked line to the folio chosen above; a company folio on its account. */}
              <FolioSplitAndAccount folio={folio} picked={picked} target={target} busy={busy} run={run} />
            </div>
          ) : null}

          {can.folio && folio.status !== "closed" ? (
            <div className="space-y-2 border-t pt-3" data-testid="hotel-folio-settle">
              <h3 className="font-semibold">{t("settleTitle")}</h3>
              {open && unbilled > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Input className="w-40" inputMode="decimal" aria-label={t("discount")} placeholder={t("discount")} value={discount} onChange={(event) => { setDiscount(event.target.value); setPreview(null); }} />
                  {num(discount) > 0 ? <Input className="w-56" aria-label={t("preview.discountReason")} placeholder={t("preview.discountReason")} value={discountReason} onChange={(event) => setDiscountReason(event.target.value)} /> : null}
                </div>
              ) : null}
              {!preview ? (
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void takePreview(folio.id)}>{t("preview.take")}</Button>
              ) : (
                <div className="space-y-2 rounded-card border border-border p-3 bg-card shadow-card" data-testid="hotel-folio-preview">
                  <h4 className="font-semibold">{t("preview.title")}</h4>
                  <table className="w-full">
                    <tbody>
                      {preview.lines.map((line, index) => (
                        <tr key={line.lineId ?? `service-${index}`} className="border-t">
                          <td className="py-1">{line.label}</td>
                          <td className="py-1 text-ink-3">{line.taxGroupName === "none" ? t("preview.taxFree") : (line.taxGroupName ?? t("preview.taxDefault"))}</td>
                          <td className="py-1 text-end">{line.amount}</td>
                          <td className="py-1 text-end text-ink-3">{t("preview.lineTax", { tax: line.tax })}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
                    {(
                      [
                        ["subtotal", preview.subtotal],
                        ["discount", preview.discount],
                        ...(preview.serviceCharge ? ([["serviceCharge", preview.serviceCharge.amount]] as Array<[string, string]>) : []),
                        ["tax", preview.tax],
                        ["total", preview.total],
                        ["billedBefore", preview.billedBefore],
                        ["paid", preview.paid],
                        ["deposits", preview.deposits],
                        ["balance", preview.balance],
                      ] as Array<[string, string]>
                    ).map(([key, value]) => (
                      <div key={key} className="flex justify-between gap-2">
                        <dt className="text-ink-3">{t(`preview.${key}`)}</dt>
                        <dd className={key === "balance" || key === "total" ? "font-semibold" : ""}>{value}</dd>
                      </div>
                    ))}
                  </dl>
                  {preview.roomCharges.length ? <p className="text-ink-3">{t("preview.roomCharges", { sales: preview.roomCharges.map((charge) => `${charge.saleNumber ?? ""} ${charge.amount}`).join(", ") })}</p> : null}
                  {num(preview.balance) !== 0 ? <DeskDrawerLine state={drawer} /> : null}
                  {num(preview.balance) > 0
                    ? payments.map((payment, index) => (
                        <div key={payment.key} className="flex flex-wrap items-center gap-2">
                          <NativeSelect className="w-36" aria-label={t("method")} value={payment.method} onChange={(event) => setPayments(payments.map((entry, at) => (at === index ? { ...entry, method: event.target.value as DeskTender } : entry)))}>
                            {tenders.map((method) => <option key={method} value={method}>{t(`tenders.${method}`)}</option>)}
                          </NativeSelect>
                          <Input className="w-32" inputMode="decimal" aria-label={t("amount")} value={payment.amount} onChange={(event) => setPayments(payments.map((entry, at) => (at === index ? { ...entry, amount: event.target.value } : entry)))} />
                          <Input className="w-40" aria-label={t("reference")} placeholder={t("reference")} value={payment.reference} onChange={(event) => setPayments(payments.map((entry, at) => (at === index ? { ...entry, reference: event.target.value } : entry)))} />
                          {index === payments.length - 1 && payments.length < 10 ? <Button size="sm" variant="ghost" onClick={() => setPayments([...payments, { key: requestKey("pay"), method: "card", amount: "", reference: "" }])}>{t("addPayment")}</Button> : null}
                        </div>
                      ))
                    : null}
                  {num(preview.balance) < 0 ? (
                    <NativeSelect className="w-48" aria-label={t("refundMethod")} value={refundMethod} onChange={(event) => setRefundMethod(event.target.value as DeskTender | "")}>
                      <option value="">{t("refundAsTaken")}</option>
                      {tenders.map((method) => <option key={method} value={method}>{t(`tenders.${method}`)}</option>)}
                    </NativeSelect>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" disabled={busy} onClick={() => void confirm(folio.id, preview)}>{t("preview.confirm")}</Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPreview(null)}>{t("cancel")}</Button>
                  </div>
                </div>
              )}
            </div>
          ) : null}

          {/* HC lane B (D-811, HC-34): a billed folio's corrections, never opened again. */}
          {can.billCorrections && folio.finalSale ? <FolioCorrections folio={folio} drawer={drawer} onDone={() => { onChanged(); void load(); }} /> : null}

          {/* Posmic POS-170 (D-896): a closed bill prints as final; POS-181: its receipt, invoice and email beside the bill. */}
          <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
            <Button size="sm" variant="ghost" disabled={printer.printing} onClick={() => void printer.print(folio.id)}>{folio.finalSale || folio.status === "closed" ? t("printBill") : t("printProforma")}</Button>
            {folio.status === "closed" && folio.finalSale ? <FolioPapers saleId={folio.finalSale.id} onPrintBill={() => void printer.print(folio.id)} /> : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
