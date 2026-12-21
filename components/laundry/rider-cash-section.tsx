"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { Banknote } from "@/components/icons/i/banknote";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { lGet, lPost, newKey, type DrawerChoice, type RiderCash } from "@/lib/laundry/laundry-api";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import type { LaundryCan } from "./laundry-page";

/**
 * BT Wave 3 Lane L3 (D-787, 11-laundry.md "Pickup ও delivery"): the cash with each rider (collected at doors, cash on delivery)
 * and its age, oldest first, with the shop's warning (Settings → Laundry); a cashier (`pos.cash_in_out`) takes a rider's cash
 * into an open drawer (a cash-in in that register session, counted at its close).
 */
export function RiderCashSection({ can }: { can: LaundryCan }) {
  const t = useTranslations("laundry.riderCash");
  const formatMoney = useCurrencyFormatter();
  const money = (amount: string) => formatMoney(Number(amount));
  const [report, setReport] = useState<{ riders: RiderCash[]; held: string; warned: number } | null>(null);
  const [drawers, setDrawers] = useState<DrawerChoice[]>([]);
  const [handIn, setHandIn] = useState<{ rider: RiderCash; drawerId: string; amount: string; note: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setReport(await lGet<{ riders: RiderCash[]; held: string; warned: number }>("/rider-cash"));
      if (can.cashInOut) setDrawers((await lGet<{ drawers: DrawerChoice[] }>("/rider-cash/drawers")).drawers);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [can.cashInOut, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    if (!handIn) return;
    setBusy(true);
    try {
      await lPost(`/riders/${handIn.rider.riderId}/cash/hand-in`, { registerSessionId: handIn.drawerId, amount: handIn.amount.trim(), note: handIn.note.trim() || null }, newKey());
      toast.success(t("handedIn"));
      setHandIn(null);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  if (!report) return null;
  const columns: RecordColumn[] = [
    { key: "rider", head: t("heads.rider"), icon: Banknote, width: "minmax(0,1fr)" },
    { key: "held", head: t("heads.held"), width: "10rem", end: true },
    { key: "age", head: t("heads.age"), width: "10rem", end: true },
    { key: "act", head: <span className="sr-only">{t("heads.act")}</span>, width: "auto" },
  ];
  return (
    <section className="space-y-4" data-testid="laundry-rider-cash">
      <p className="text-small text-ink-2">{t("summary", { held: money(report.held), warned: report.warned })}</p>
      {report.riders.length === 0 ? (
        <EmptyState kind="empty" icon={<Banknote />} title={t("empty")} />
      ) : (
        <RecordList columns={columns}>
          <RecordRows>
            {report.riders.map((rider) => (
              <li key={rider.riderId} className={RECORD_ROW}>
                <RecordLead className="row-span-2 @3xl/records:row-span-1">
                  <span className="flex flex-wrap items-center gap-2 text-body font-semibold text-ink">
                    {rider.riderName}
                    {rider.warnings.map((warning) => (
                      <Badge key={warning} variant="danger">
                        {t(`warnings.${warning}`)}
                      </Badge>
                    ))}
                  </span>
                  <RecordFold className="truncate text-caption">{t("held", { amount: money(rider.held) })} · {t("age", { hours: rider.ageHours })}</RecordFold>
                </RecordLead>
                <RecordCell end>{t("held", { amount: money(rider.held) })}</RecordCell>
                <RecordCell end className="text-ink-2">{t("age", { hours: rider.ageHours })}</RecordCell>
                <RecordEnd className="row-span-1 self-center @3xl/records:justify-end">
                  {can.cashInOut && Number(rider.held) > 0 ? (
                    <Button size="sm" variant="secondary" disabled={busy || drawers.length === 0} onClick={() => setHandIn({ rider, drawerId: drawers[0]?.id ?? "", amount: rider.held, note: "" })}>
                      {t("handIn")}
                    </Button>
                  ) : null}
                </RecordEnd>
              </li>
            ))}
          </RecordRows>
        </RecordList>
      )}
      {can.cashInOut && drawers.length === 0 ? <p className="text-small text-ink-3">{t("noDrawer")}</p> : null}
      {handIn ? (
        <FormDialog
          size="sm"
          title={handIn.rider.riderName}
          onClose={() => setHandIn(null)}
          testId="laundry-hand-in"
          foot={
            <>
              <Button variant="secondary" onClick={() => setHandIn(null)}>{t("cancel")}</Button>
              <Button disabled={busy || !handIn.drawerId || !(Number(handIn.amount) > 0)} onClick={() => void save()}>
                {t("confirm")}
              </Button>
            </>
          }
        >
          <FormSection>
            <FormField id="hand-in-drawer" label={t("drawer")}>
              <NativeSelect id="hand-in-drawer" value={handIn.drawerId} onChange={(event) => setHandIn({ ...handIn, drawerId: event.target.value })}>
                {drawers.map((drawer) => (
                  <option key={drawer.id} value={drawer.id}>
                    {drawer.registerName} · {drawer.number}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField id="hand-in-amount" label={t("amount")}>
              <Input id="hand-in-amount" inputMode="decimal" value={handIn.amount} onChange={(event) => setHandIn({ ...handIn, amount: event.target.value })} />
            </FormField>
            <FormField id="hand-in-note" label={t("note")}>
              <Input id="hand-in-note" value={handIn.note} onChange={(event) => setHandIn({ ...handIn, note: event.target.value })} />
            </FormField>
          </FormSection>
        </FormDialog>
      ) : null}
    </section>
  );
}
