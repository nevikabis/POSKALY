"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { describeRefusal } from "@/lib/api/client";
import { newRequestKey, rstT3Api } from "@/lib/restaurant/rst-t3-client";
import type { SeatBillsView, TabPartsView } from "@/lib/restaurant/tab-parts";
import { cn } from "@/lib/utils";

type Mode = "equal" | "seats" | "amount";

/** "Split equally among N": what is left in N parts that add up exactly (the last takes the remainder). */
function equalParts(remaining: number, count: number): number[] {
  const cents = Math.round(remaining * 100);
  const each = Math.floor(cents / count);
  return Array.from({ length: count }, (_, index) => (index === count - 1 ? cents - each * (count - 1) : each) / 100);
}

/**
 * rst-t3 (Posmic CG-47 checkout-parts, CG-17 checkout-seats): a tab's bill split at the till. Equal parts, each seat's
 * bill, or any amount, each part paid by its own way (cash, card, bKash, Nagad … as Settings → Payments switches them on).
 * The tab stays open until the last part: that part makes the tab's one sale with every part's tenders. A part paid by
 * mistake is voided while the tab is open.
 */
export function CheckoutPartsDialog({
  open,
  tabId,
  version,
  registerId,
  registerSessionId,
  tenders,
  tenderLabel,
  formatPrice,
  onClose,
  onChanged,
  onPaid,
}: {
  open: boolean;
  tabId: string;
  version: number;
  registerId: string;
  registerSessionId: string | null;
  /** The ways to pay switched on that hold no balance. */
  tenders: string[];
  tenderLabel: (kind: string) => string;
  formatPrice: (amount: number) => string;
  onClose: () => void;
  /** A part was paid or voided: the order moved to a new version. */
  onChanged: () => void;
  /** The last part paid the bill: the tab's sale is made. */
  onPaid: (saleNumber: string | null) => void;
}) {
  const t = useTranslations("restaurant.till.split");
  const [mode, setMode] = useState<Mode>("equal");
  const [parts, setParts] = useState<TabPartsView | null>(null);
  const [seats, setSeats] = useState<SeatBillsView | null>(null);
  const [count, setCount] = useState(2);
  const [amount, setAmount] = useState("");
  const [kind, setKind] = useState(tenders[0] ?? "cash");
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [currentVersion, setCurrentVersion] = useState(version);

  useEffect(() => setCurrentVersion(version), [version]);

  const load = useCallback(async () => {
    setProblem(null);
    try {
      setParts(await rstT3Api.parts(tabId));
    } catch (error) {
      setProblem(describeRefusal(error, t("loadFailed")));
    }
  }, [tabId, t]);

  const loadSeats = useCallback(async () => {
    try {
      setSeats(await rstT3Api.seatBills(tabId));
    } catch (error) {
      setSeats(null);
      setProblem(describeRefusal(error, t("loadFailed")));
    }
  }, [tabId, t]);

  useEffect(() => {
    if (!open) return;
    setParts(null);
    setSeats(null);
    setAmount("");
    void load();
  }, [open, load]);

  useEffect(() => {
    if (open && mode === "seats") void loadSeats();
  }, [open, mode, loadSeats]);

  const remaining = parts?.remaining ?? 0;
  const live = useMemo(() => (parts?.parts ?? []).filter((part) => part.status === "paid"), [parts]);
  const plan = useMemo(() => (remaining > 0 && count >= 1 ? equalParts(remaining, Math.max(1, count - live.filter((part) => part.seat === null).length)) : []), [remaining, count, live]);

  async function pay(value: number, seat: number | null, key: string) {
    if (!(value > 0) || busy) return;
    setBusy(key);
    setProblem(null);
    try {
      const answer = await rstT3Api.payPart(
        tabId,
        { version: currentVersion, registerId, registerSessionId, amount: value, seat, tenders: [{ kind: kind as never, amount: value }], clientRequestId: newRequestKey("part") },
        registerId,
      );
      setParts(answer.parts);
      setCurrentVersion(answer.tab.version);
      if (answer.saleId) {
        toast.success(t("paidAll", { number: answer.saleNumber ?? "" }));
        onPaid(answer.saleNumber);
        onClose();
        return;
      }
      toast.success(t("partPaid", { amount: formatPrice(value), left: formatPrice(answer.parts.remaining) }));
      onChanged();
      if (mode === "seats") void loadSeats();
      setAmount("");
    } catch (error) {
      setProblem(describeRefusal(error, t("failed")));
      void load();
    } finally {
      setBusy(null);
    }
  }

  async function voidPart(partId: string) {
    const reason = window.prompt(t("voidReason"));
    if (!reason?.trim()) return;
    setBusy(partId);
    try {
      const answer = await rstT3Api.voidPart(tabId, partId, { version: currentVersion, reason: reason.trim() }, registerId);
      setParts(answer.parts);
      setCurrentVersion(answer.tab.version);
      onChanged();
    } catch (error) {
      setProblem(describeRefusal(error, t("failed")));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (!next && !busy ? onClose() : undefined)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-checkout-parts="">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>
            {parts ? t("summary", { bill: formatPrice(parts.billTotal), paid: formatPrice(parts.paid), left: formatPrice(parts.remaining) }) : t("loading")}
          </DialogDescription>
        </DialogHeader>

        <div className="flex gap-1 rounded-control bg-subtle p-1" role="tablist">
          {(["equal", "seats", "amount"] as const).map((entry) => (
            <Button key={entry} type="button" size="sm" variant={mode === entry ? "default" : "ghost"} className="flex-1" onClick={() => setMode(entry)} data-split-mode={entry}>
              {t(`mode.${entry}`)}
            </Button>
          ))}
        </div>

        <div className="space-y-1">
          <p className="text-small font-medium">{t("payWith")}</p>
          <div className="flex flex-wrap gap-1.5">
            {tenders.map((entry) => (
              <Button key={entry} type="button" size="sm" variant="outline" className={cn(kind === entry && "border-primary bg-primary/10")} onClick={() => setKind(entry)} data-split-tender={entry}>
                {tenderLabel(entry)}
              </Button>
            ))}
          </div>
        </div>

        {parts === null && !problem ? (
          <div className="flex justify-center py-6">
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
          </div>
        ) : null}

        {parts && mode === "equal" ? (
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-small">
              <span>{t("among")}</span>
              <Input type="number" min={2} max={50} value={count} onChange={(event) => setCount(Math.max(1, Math.min(50, Number(event.target.value) || 1)))} className="w-20" data-split-count="" />
            </label>
            <ul className="divide-y rounded-card border border-border">
              {plan.map((value, index) => (
                <li key={index} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span className="text-small">{t("partOf", { n: live.length + index + 1, of: live.length + plan.length })}</span>
                  <span className="tabular-nums font-medium">{formatPrice(value)}</span>
                  {index === 0 ? (
                    <Button type="button" size="sm" disabled={Boolean(busy)} onClick={() => void pay(value, null, `equal-${index}`)} data-split-pay="">
                      {busy === `equal-${index}` ? <Loader2 className="size-4 animate-spin" /> : null}
                      {t("pay")}
                    </Button>
                  ) : (
                    <span className="w-16" />
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {parts && mode === "seats" ? (
          seats ? (
            <ul className="divide-y rounded-card border border-border" data-seat-bills="">
              {seats.seats.map((seat) => (
                <li key={seat.seat} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span className="min-w-0 text-small">
                    <span className="font-medium">{t("seat", { n: seat.seat })}</span>
                    <span className="block truncate text-caption text-ink-2">{seat.items.map((item) => item.name).join(", ")}</span>
                  </span>
                  <span className="tabular-nums font-medium">{formatPrice(seat.amount)}</span>
                  {seat.status === "paid" ? (
                    <span className="text-caption text-status-success-ink">{t("paid")}</span>
                  ) : (
                    <Button type="button" size="sm" disabled={Boolean(busy)} onClick={() => void pay(seat.amount, seat.seat, `seat-${seat.seat}`)} data-seat-pay={seat.seat}>
                      {t("pay")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="py-4 text-center text-small text-ink-2">{t("noSeats")}</p>
          )
        ) : null}

        {parts && mode === "amount" ? (
          <div className="flex items-center gap-2">
            <Input inputMode="decimal" value={amount} placeholder={formatPrice(remaining)} onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ""))} className="flex-1 tabular-nums" data-split-amount="" />
            <Button type="button" disabled={Boolean(busy) || !(Number(amount) > 0) || Number(amount) > remaining} onClick={() => void pay(Math.round(Number(amount) * 100) / 100, null, "amount")}>
              {t("pay")}
            </Button>
          </div>
        ) : null}

        {live.length > 0 ? (
          <div className="space-y-1">
            <p className="text-small font-medium">{t("paidParts")}</p>
            <ul className="divide-y rounded-card border border-border" data-parts-paid={live.length}>
              {live.map((part) => (
                <li key={part.id} className="flex items-center justify-between gap-2 px-3 py-2 text-small">
                  <span>
                    {t("partNumber", { n: part.number })}
                    {part.seat ? ` · ${t("seat", { n: part.seat })}` : ""} · {part.tenders.map((tender) => tenderLabel(tender.method)).join(", ")}
                  </span>
                  <span className="tabular-nums">{formatPrice(part.amount)}</span>
                  <Button type="button" size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => void voidPart(part.id)}>
                    {t("void")}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {problem ? (
          <p role="alert" className="rounded-control border border-status-danger-line bg-status-danger-soft px-3 py-2 text-small text-status-danger-ink">
            {problem}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={Boolean(busy)}>
            {t("close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
