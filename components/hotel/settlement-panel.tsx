"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { CustomerPicker, type PickedCustomer } from "@/components/jobs/job-pickers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { hPost } from "@/lib/hotel/hotel-api";
import { useDeskTenders } from "@/lib/hotel/use-desk-tenders";
import type { StaySettlement } from "@/lib/hotel/hotel-booking-api";
import { DeskDrawerLine, useDeskDrawer } from "./desk-drawer";

/**
 * HC lane C (D-812, HC-11): what a cancelled or no-show booking left: the fee, the advance kept and given back, the fee above
 * the advance. A refund that failed (or waits, from the night audit) is retried here or recorded as given back by hand with its
 * reference (a wallet's merchant portal); a fee above the advance with no account to go on is billed to a customer picked,
 * taken now, or waived with a reason. Every action needs `hotel.folio`; the server does each once.
 */
export function SettlementPanel({ settlement, canAct, onChanged }: { settlement: StaySettlement; canAct: boolean; onChanged: (next: StaySettlement) => void }) {
  const t = useTranslations("hotel.settlement");
  const [mode, setMode] = useState<null | "byHand" | "bill" | "pay" | "waive">(null);
  const [method, setMethod] = useState<string>("cash");
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const [busy, setBusy] = useState(false);
  // POS-096 (D-822): what is given back or collected here goes through the drawer open at this device.
  const drawer = useDeskDrawer();
  const tenders = useDeskTenders();

  const act = async (path: string, body: unknown) => {
    setBusy(true);
    try {
      const next = await hPost<StaySettlement>(`/settlements/${settlement.id}/${path}`, body);
      onChanged(next);
      setMode(null);
      setReference("");
      setReason("");
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  };

  const refundOpen = settlement.refundStatus === "pending" || settlement.refundStatus === "failed";
  const dueOpen = settlement.dueStatus === "pending" || settlement.dueStatus === "review";

  return (
    <div className="space-y-2 rounded-card border border-border p-3 text-small bg-card shadow-card" data-testid="hotel-settlement">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{settlement.reservationNumber}</span>
        <span className="text-ink-3">{settlement.bookerName}</span>
        <Badge variant="neutral">{t(`kinds.${settlement.kind}`)}</Badge>
      </div>
      <p>{t("summary", { fee: settlement.fee, advance: settlement.advance, kept: settlement.feeFromAdvance })}</p>
      {Number(settlement.advance) > 0 ? (
        <p className="flex flex-wrap items-center gap-2">
          <span>{t("refund", { amount: settlement.refundAmount })}</span>
          <Badge variant={settlement.refundStatus === "failed" ? "danger" : settlement.refundStatus === "pending" ? "warning" : "success"}>{t(`refundStatuses.${settlement.refundStatus}`)}</Badge>
          {settlement.refundReference ? <span className="text-ink-3">{settlement.refundReference}</span> : null}
        </p>
      ) : null}
      {settlement.refundError && refundOpen ? <p className="text-status-danger-ink">{settlement.refundError}</p> : null}
      {Number(settlement.dueAmount) > 0 ? (
        <p className="flex flex-wrap items-center gap-2">
          <span>{t("due", { amount: settlement.dueAmount, payer: settlement.payer?.name || t("noPayer") })}</span>
          <Badge variant={settlement.dueStatus === "review" ? "warning" : settlement.dueStatus === "pending" ? "neutral" : "success"}>{t(`dueStatuses.${settlement.dueStatus}`)}</Badge>
          {settlement.dueSaleNumber ? <span className="text-ink-3">{settlement.dueSaleNumber}</span> : null}
          {settlement.dueNote ? <span className="text-ink-3">{settlement.dueNote}</span> : null}
        </p>
      ) : null}
      {settlement.dueError && dueOpen ? <p className="text-ink-3">{settlement.dueError}</p> : null}

      {canAct && (refundOpen || dueOpen) ? <DeskDrawerLine state={drawer} /> : null}
      {canAct && (refundOpen || dueOpen) ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy} onClick={() => void act("retry", { ...drawer.body() })}>{t("retry")}</Button>
          {refundOpen ? <Button size="sm" variant="secondary" onClick={() => setMode("byHand")}>{t("byHand")}</Button> : null}
          {dueOpen ? <Button size="sm" variant="secondary" onClick={() => setMode("bill")}>{t("bill")}</Button> : null}
          {dueOpen ? <Button size="sm" variant="secondary" onClick={() => setMode("pay")}>{t("pay")}</Button> : null}
          {dueOpen ? <Button size="sm" variant="ghost" onClick={() => setMode("waive")}>{t("waive")}</Button> : null}
        </div>
      ) : null}

      {mode === "byHand" || mode === "pay" ? (
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect className="w-40" aria-label={t("method")} value={method} onChange={(event) => setMethod(event.target.value)}>
            {tenders.map((tender) => <option key={tender} value={tender}>{t(`methods.${tender}`)}</option>)}
          </NativeSelect>
          <Input className="w-56" aria-label={t("reference")} placeholder={t("reference")} value={reference} onChange={(event) => setReference(event.target.value)} />
          <Button
            size="sm"
            disabled={busy || (mode === "byHand" && !reference.trim())}
            onClick={() => void (mode === "byHand" ? act("refund-by-hand", { method, reference: reference.trim(), ...drawer.body() }) : act("collect", { action: "pay", method, reference: reference.trim() || null, ...drawer.body() }))}
          >
            {mode === "byHand" ? t("byHandSave") : t("paySave", { amount: settlement.dueAmount })}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setMode(null)}>{t("close")}</Button>
        </div>
      ) : null}
      {mode === "bill" ? (
        <div className="space-y-2">
          <CustomerPicker value={customer} onChange={setCustomer} />
          <div className="flex gap-2">
            <Button size="sm" disabled={busy || (!customer && !settlement.payer)} onClick={() => void act("collect", { action: "bill", customerId: customer?.id ?? settlement.payer?.customerId ?? null })}>
              {t("billSave", { name: customer?.name ?? settlement.payer?.name ?? "" })}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setMode(null)}>{t("close")}</Button>
          </div>
        </div>
      ) : null}
      {mode === "waive" ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input className="w-72" aria-label={t("reason")} placeholder={t("reason")} value={reason} onChange={(event) => setReason(event.target.value)} />
          <Button size="sm" disabled={busy || !reason.trim()} onClick={() => void act("collect", { action: "waive", reason: reason.trim() })}>{t("waiveSave")}</Button>
          <Button size="sm" variant="ghost" onClick={() => setMode(null)}>{t("close")}</Button>
        </div>
      ) : null}
    </div>
  );
}
