"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { ApiClientError, describeRefusal } from "@/lib/api/client";
import { newRequestKey, rstT3Api } from "@/lib/restaurant/rst-t3-client";
import type { TipPayoutView, TipsByStaffRow } from "@/lib/restaurant/tips";

/**
 * rst-t3 (Posmic RSTF1, D-379): a person's tip payouts, newest first; a payout made by mistake is voided with a reason
 * (they are owed it again; its cash goes back into its drawer while that is open, else to the branch's cash).
 */
export function TipPayoutsDialog({
  person,
  canVoid,
  formatPrice,
  onClose,
  onChanged,
}: {
  person: { id: string; name: string } | null;
  canVoid: boolean;
  formatPrice: (amount: number) => string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const t = useTranslations("restaurant.tips.payouts");
  const format = useFormatter();
  const [payouts, setPayouts] = useState<TipPayoutView[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [voiding, setVoiding] = useState<TipPayoutView | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!person) return;
    setProblem(null);
    try {
      setPayouts((await rstT3Api.tipPayouts(person.id)).payouts);
    } catch (error) {
      setProblem(describeRefusal(error, t("loadFailed")));
    }
  }, [person, t]);

  useEffect(() => {
    setPayouts(null);
    setVoiding(null);
    void load();
  }, [load]);

  async function confirmVoid() {
    if (!voiding || !reason.trim()) return;
    setBusy(true);
    try {
      const answer = await rstT3Api.voidTipPayout(voiding.id, reason.trim());
      toast.success(answer.cashBack === "drawer" ? t("voidedToDrawer") : t("voidedToBranch"));
      setVoiding(null);
      setReason("");
      onChanged();
      await load();
    } catch (error) {
      setProblem(describeRefusal(error, t("voidFailed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={person !== null} onOpenChange={(next) => (!next && !busy ? onClose() : undefined)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-tip-payouts="">
        <DialogHeader>
          <DialogTitle>{t("title", { name: person?.name ?? "" })}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        {payouts === null && !problem ? (
          <div className="flex justify-center py-6">
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
          </div>
        ) : null}
        {payouts && payouts.length === 0 ? <p className="py-6 text-center text-small text-ink-2">{t("empty")}</p> : null}
        {payouts && payouts.length > 0 ? (
          <ul className="divide-y rounded-card border border-border">
            {payouts.map((payout) => (
              <li key={payout.id} className="flex items-center justify-between gap-2 px-3 py-2 text-small" data-tip-payout={payout.id}>
                <span className="min-w-0">
                  <span className="block font-medium tabular-nums">{formatPrice(payout.amount)}</span>
                  <span className="block truncate text-caption text-ink-2">
                    {format.dateTime(new Date(payout.paidAt), { dateStyle: "medium", timeStyle: "short" })} · {payout.registerSessionId ? t("fromDrawer") : t("noDrawer")} · {t("paidBy", { name: payout.paidByName })}
                  </span>
                  {payout.status === "void" ? <span className="block text-caption text-status-danger-ink">{t("voidedWhy", { reason: payout.voidReason ?? "" })}</span> : null}
                </span>
                {payout.status === "paid" && canVoid ? (
                  <Button type="button" size="sm" variant="quiet" onClick={() => setVoiding(payout)}>
                    {t("void")}
                  </Button>
                ) : (
                  <span className="text-caption text-ink-2">{payout.status === "void" ? t("voided") : t("paid")}</span>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        {voiding ? (
          <div className="space-y-2 rounded-card bg-subtle p-3 text-small">
            <p>{t("voidHint", { name: person?.name ?? "", amount: formatPrice(voiding.amount) })}</p>
            <Input value={reason} placeholder={t("voidReason")} onChange={(event) => setReason(event.target.value)} maxLength={300} />
            <Button type="button" variant="destructive" disabled={busy || !reason.trim()} onClick={() => void confirmVoid()}>
              {t("voidConfirm")}
            </Button>
          </div>
        ) : null}
        {problem ? (
          <p role="alert" className="rounded-control border border-status-danger-line bg-status-danger-soft px-3 py-2 text-small text-status-danger-ink">
            {problem}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * rst-t3 (Posmic RST15 PayTipsDialog): who is owed tips, and a payout to one of them from the branch's cash (at the till,
 * from its open drawer: `registerSessionId`, a cash-out there that the closing expects). One request key per person and
 * amount, so a retry after a lost answer gives back the payout it made. More than owed is refused (409).
 */
export function PayTipsDialog({
  open,
  locationId,
  registerSessionId,
  formatPrice,
  onClose,
  onPaid,
}: {
  open: boolean;
  locationId: string;
  registerSessionId?: string | null;
  formatPrice: (amount: number) => string;
  onClose: () => void;
  onPaid?: () => void;
}) {
  const t = useTranslations("restaurant.till.tips");
  const [rows, setRows] = useState<TipsByStaffRow[] | null>(null);
  const [chosen, setChosen] = useState<TipsByStaffRow | null>(null);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const requestKey = useRef<{ key: string; staffId: string; amount: string } | null>(null);

  const load = useCallback(async () => {
    setProblem(null);
    try {
      setRows((await rstT3Api.tipsOwed()).rows);
    } catch (error) {
      setProblem(describeRefusal(error, t("loadFailed")));
    }
  }, [t]);

  useEffect(() => {
    if (!open) return;
    setRows(null);
    setChosen(null);
    setAmount("");
    requestKey.current = null;
    void load();
  }, [open, load]);

  const typed = Number(amount);
  const tooMuch = chosen ? typed > chosen.owed : false;

  async function pay() {
    if (!chosen || !(typed > 0) || tooMuch || busy) return;
    if (!requestKey.current || requestKey.current.staffId !== chosen.staffId || requestKey.current.amount !== amount) {
      requestKey.current = { key: newRequestKey("tip"), staffId: chosen.staffId, amount };
    }
    setBusy(true);
    setProblem(null);
    try {
      const answer = await rstT3Api.payTips({ staffId: chosen.staffId, amount: typed, ...(registerSessionId ? { registerSessionId } : { locationId }), clientRequestId: requestKey.current.key });
      toast.success(t("paid", { name: answer.payout.staffName || chosen.staffName, amount: formatPrice(answer.payout.amount) }));
      requestKey.current = null;
      setChosen(null);
      setAmount("");
      onPaid?.();
      await load();
    } catch (error) {
      if (error instanceof ApiClientError && error.code === "TIP_PAYOUT_OVER_OWED") {
        setProblem(t("overOwed", { amount: formatPrice(Number((error.details as { owed?: unknown } | undefined)?.owed ?? 0)) }));
        void load();
      } else {
        setProblem(describeRefusal(error, t("failed")));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (!next && !busy ? onClose() : undefined)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md" data-pay-tips="">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{registerSessionId ? t("description") : t("noDrawer")}</DialogDescription>
        </DialogHeader>
        {rows === null && !problem ? (
          <div className="flex justify-center py-8">
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
          </div>
        ) : null}
        {rows !== null && rows.length === 0 ? <p className="py-6 text-center text-small text-ink-2">{t("none")}</p> : null}
        {rows && rows.length > 0 ? (
          <ul className="divide-y rounded-card border border-border">
            {rows.map((row) => (
              <li key={row.staffId}>
                <button
                  type="button"
                  className={`flex min-h-11 w-full items-center justify-between gap-3 px-3 text-start text-small ${chosen?.staffId === row.staffId ? "bg-muted" : ""}`}
                  onClick={() => {
                    setChosen(row);
                    setAmount(String(row.owed));
                  }}
                  disabled={busy}
                  data-tips-staff={row.staffId}
                >
                  <span className="min-w-0 truncate font-medium">{row.staffName || t("someone")}</span>
                  <span className="shrink-0 tabular-nums">{t("owed", { amount: formatPrice(row.owed) })}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {chosen ? (
          <div className="space-y-2 rounded-card bg-subtle p-3 text-small">
            <p className="font-medium">{t("payTo", { name: chosen.staffName || t("someone") })}</p>
            <div className="flex items-center gap-2">
              <Input aria-label={t("amount")} inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ""))} disabled={busy} className="flex-1 tabular-nums" />
              <span className="whitespace-nowrap text-ink-2">{t("ofOwed", { amount: formatPrice(chosen.owed) })}</span>
            </div>
            {tooMuch ? <p className="text-caption text-status-danger-ink">{t("tooMuch")}</p> : null}
          </div>
        ) : null}
        {problem ? (
          <p role="alert" className="rounded-control border border-status-danger-line bg-status-danger-soft px-3 py-2 text-small text-status-danger-ink">
            {problem}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {t("close")}
          </Button>
          <Button type="button" onClick={() => void pay()} disabled={busy || !chosen || !(typed > 0) || tooMuch} data-tips-pay="">
            {busy ? <Loader2 className="size-4 animate-spin" /> : <HandCoins className="size-4" />}
            {typed > 0 ? t("pay", { amount: formatPrice(typed) }) : t("payPlain")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
