"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { UserRound } from "@/components/icons/i/user-round";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { POSCustomerSearch } from "@/components/pos/customer-search";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import type { Booking } from "@/lib/restaurant/booking-view";
import { DEPOSIT_METHODS, depositAmountOf, type DepositMethod } from "@/lib/restaurant/booking-deposit";
import { useCurrencyFormatter } from "@/providers/currency-provider";

function requestKey(prefix: string): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${random}`.slice(0, 64);
}

/**
 * CG-18 (D-463): a booking's deposit. `take`: the amount and how it was paid (record-only, as every tender), taken as a
 * receipt for the booking's customer, all of it their advance (a booking without a customer is given one first, found
 * by name or phone). `refund`: a deposit owed back goes out as that advance's refund (`sales.receipt` and
 * `accounting.transfers`), with why. One request key per opening, so a retry takes or pays nothing twice.
 */
export function BookingDepositDialog({
  booking,
  mode,
  onClose,
  onSaved,
}: {
  booking: Booking | null;
  mode: "take" | "refund";
  onClose: () => void;
  onSaved: (booking: Booking) => void;
}) {
  const t = useTranslations("restaurant.reservations.deposit");
  const tTender = useTranslations("pos.tenders");
  const tc = useTranslations("common");
  const fp = useCurrencyFormatter();
  const [current, setCurrent] = useState<Booking | null>(booking);
  const [query, setQuery] = useState("");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<DepositMethod>("cash");
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const key = useRef("");

  useEffect(() => {
    if (!booking) return;
    setCurrent(booking);
    setQuery("");
    setAmount("");
    setMethod("cash");
    setReference("");
    setReason("");
    setBusy(false);
    setProblem(null);
    key.current = requestKey(mode === "take" ? "deposit" : "deposit-refund");
  }, [booking, mode]);

  if (!booking || !current) return null;
  const needsCustomer = mode === "take" && !current.customerId;
  const value = depositAmountOf(amount);

  async function pickCustomer(customerId: string) {
    if (!current || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      setCurrent(await native(api.PATCH("/api/restaurant/bookings/{id}", { params: { path: { id: current.id } }, body: { customerId } })));
    } catch (error) {
      setProblem(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (!current || busy) return;
    if (mode === "take" && value === null) return setProblem(t("amountRequired"));
    if (mode === "refund" && !reason.trim()) return setProblem(t("reasonRequired"));
    setBusy(true);
    setProblem(null);
    try {
      const saved =
        mode === "take"
          ? await native(
              api.POST("/api/restaurant/bookings/{id}/deposit", {
                params: { path: { id: current.id } },
                body: { amount: value!, method, reference: reference.trim() || null, clientRequestId: key.current },
              }),
            )
          : await native(
              api.POST("/api/restaurant/bookings/{id}/deposit/refund", {
                params: { path: { id: current.id } },
                body: { method, reference: reference.trim() || null, reason: reason.trim(), clientRequestId: key.current },
              }),
            );
      onSaved(saved);
    } catch (error) {
      setBusy(false);
      setProblem(describeApiError(error, t("failed")));
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md" data-booking-deposit={mode}>
        <DialogHeader>
          <DialogTitle>{mode === "take" ? t("takeTitle", { name: current.name }) : t("refundTitle", { name: current.name })}</DialogTitle>
          <DialogDescription>{mode === "take" ? t("takeDescription") : t("refundDescription", { amount: fp(Number(current.deposit?.amount ?? 0)) })}</DialogDescription>
        </DialogHeader>
        {needsCustomer ? (
          <div className="space-y-2" data-deposit-customer="">
            <p className="text-small text-ink-3">{t("customerFirst")}</p>
            <POSCustomerSearch query={query} onQueryChange={setQuery} onSelect={(customer) => void pickCustomer(customer._id)} fp={fp} />
          </div>
        ) : (
          <form
            className="space-y-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            {mode === "take" ? (
              <p className="flex items-center gap-2 text-small">
                <UserRound className="size-4 text-ink-3" />
                {t("forCustomer")}
              </p>
            ) : null}
            <div className="grid gap-4 sm:grid-cols-2">
              {mode === "take" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="deposit-amount" required>{t("amount")}</Label>
                  <Input id="deposit-amount" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ""))} disabled={busy} autoFocus className="tabular-nums" />
                </div>
              ) : null}
              <div className="space-y-1.5">
                <Label htmlFor="deposit-method">{t("method")}</Label>
                <NativeSelect id="deposit-method" value={method} onChange={(event) => setMethod(event.target.value as DepositMethod)} disabled={busy}>
                  {DEPOSIT_METHODS.map((kind) => (
                    <option key={kind} value={kind}>
                      {tTender.has(kind) ? tTender(kind) : kind}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            </div>
            {method !== "cash" ? (
              <div className="space-y-1.5">
                <Label htmlFor="deposit-reference">{t("reference")}</Label>
                <Input id="deposit-reference" value={reference} maxLength={120} onChange={(event) => setReference(event.target.value)} disabled={busy} />
              </div>
            ) : null}
            {mode === "refund" ? (
              <div className="space-y-1.5">
                <Label htmlFor="deposit-reason" required>{t("reason")}</Label>
                <Textarea id="deposit-reason" rows={2} value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} disabled={busy} />
              </div>
            ) : null}
            {problem ? (
              <p role="alert" className="text-small text-status-danger-ink">
                {problem}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
                {tc("cancel")}
              </Button>
              <Button type="submit" disabled={busy} data-deposit-save="">
                {busy ? <Loader2 className="size-4 animate-spin" /> : null}
                {mode === "take" ? t("take") : t("refund")}
              </Button>
            </DialogFooter>
          </form>
        )}
        {needsCustomer && problem ? (
          <p role="alert" className="text-small text-status-danger-ink">
            {problem}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
