"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import type { PickedCustomer } from "@/components/jobs/job-pickers";
import { PagePrimary } from "@/components/common/section-page";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { Wallet } from "@/components/icons/i/wallet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { gymGet, gymPost, num, useBranches, useGymPayWays, type Deposit } from "@/lib/gym/gym-api";
import type { GymCan } from "./gym-page";
import { CustomerField, DialogActions } from "./gym-ui";

/**
 * BT G Gym & Club (D-779, 09 row 3): members' security deposits: what is held (and settled ones on request), taking one (a
 * customer, what for, the amount, the way it is paid, the branch), giving it back (all or part, by a way of paying) and
 * keeping it (all or part, saying why). Every move posts to the books after it is saved.
 */
export function DepositsSection({ can }: { can: GymCan }) {
  const t = useTranslations("gym.deposits");
  const tTender = useTranslations("pos.tenders");
  const money = useCurrencyFormatter();
  const branches = useBranches();
  // Gym & Club fixes (B11): every money tender the shop has on, not only Cash and Card.
  const payWays = useGymPayWays();
  const wayLabel = (value: string) => (tTender.has(value) ? tTender(value) : value);
  const [status, setStatus] = useState<"held" | "refunded" | "forfeited" | "settled" | "all">("held");
  const [word, setWord] = useState("");
  const [data, setData] = useState<{ deposits: Deposit[]; heldTotal: string } | null>(null);
  const [taking, setTaking] = useState<{ customer: PickedCustomer | null; purpose: string; amount: string; method: string; locationId: string } | null>(null);
  const [settling, setSettling] = useState<{ id: string; mode: "refund" | "forfeit"; amount: string; method: string; note: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await gymGet("/deposits", { status, q: word.trim() }));
    } catch (error) {
      setData({ deposits: [], heldTotal: "0" });
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [status, word, t]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 200);
    return () => clearTimeout(timer);
  }, [load]);

  const act = async (run: () => Promise<unknown>) => {
    try {
      await run();
      setTaking(null);
      setSettling(null);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  const columns: RecordColumn[] = [
    { key: "customer", head: t("customer"), icon: Wallet, width: "minmax(0,1.2fr)" },
    { key: "purpose", head: t("purpose"), width: "minmax(0,1.2fr)" },
    { key: "amount", head: t("amount"), width: "10rem", end: true },
    { key: "held", head: t("held"), width: "9rem", end: true },
    { key: "taken", head: t("taken"), width: "10rem" },
    { key: "actions", width: "12rem" },
  ];
  const settlingRow = settling && data ? data.deposits.find((row) => row.id === settling.id) : undefined;
  const takeButton = can.money ? <Button onClick={() => setTaking({ customer: null, purpose: "", amount: "", method: payWays[0] ?? "cash", locationId: branches[0]?.id ?? "" })}>{t("take")}</Button> : null;

  return (
    <section className="space-y-3" data-testid="gym-deposits">
      <PagePrimary>{takeButton}</PagePrimary>
      <FiltersBar end={data ? <span>{t("heldTotal", { amount: money(num(data.heldTotal)) })}</span> : null}>
        <SearchField label={t("search")} value={word} onChange={setWord} />
        <NativeSelect aria-label={t("status")} value={status} onChange={(event) => setStatus(event.target.value as typeof status)}>
          {(["held", "refunded", "forfeited", "settled", "all"] as const).map((value) => <option key={value} value={value}>{t(`statuses.${value}`)}</option>)}
        </NativeSelect>
      </FiltersBar>

      {data && data.deposits.length === 0 ? (
        <EmptyState kind={word.trim() || status !== "held" ? "filtered" : "empty"} icon={<Wallet />} title={t("empty")} />
      ) : (
        <RecordList columns={columns} aria-busy={!data}>
          {data ? (
            <RecordRows>
              {data.deposits.map((row) => (
                <li key={row.id}>
                  <div className={RECORD_ROW}>
                    <RecordLead>
                      <span className="block truncate text-body font-semibold text-ink">{row.customer.name}</span>
                      <RecordFold className="truncate text-caption">{row.purpose} · {money(num(row.heldAmount))}</RecordFold>
                    </RecordLead>
                    <RecordCell className="text-body text-ink">{row.purpose}{row.planName ? <span className="text-ink-3"> · {row.planName}</span> : null}</RecordCell>
                    <RecordCell end className="text-body text-ink-2">{money(num(row.amount))} <span className="text-ink-3">{wayLabel(row.method)}</span></RecordCell>
                    <RecordCell end className="text-body text-ink">{money(num(row.heldAmount))}</RecordCell>
                    <RecordCell className="text-body text-ink-2">{row.createdAt.slice(0, 10)} {row.status !== "held" ? <Badge>{t(`statuses.${row.status}`)}</Badge> : null}</RecordCell>
                    <RecordEnd>
                      {can.money && row.status === "held" ? (
                        <>
                          <Button size="sm" variant="secondary" onClick={() => setSettling({ id: row.id, mode: "refund", amount: String(num(row.heldAmount)), method: row.method, note: "" })}>{t("refund")}</Button>
                          <Button size="sm" variant="quiet" onClick={() => setSettling({ id: row.id, mode: "forfeit", amount: String(num(row.heldAmount)), method: row.method, note: "" })}>{t("keep")}</Button>
                        </>
                      ) : null}
                    </RecordEnd>
                  </div>
                </li>
              ))}
            </RecordRows>
          ) : <RecordLoading rows={5} />}
        </RecordList>
      )}

      {taking ? (
        <FormDialog
          size="sm"
          testId="gym-deposit-take"
          title={t("take")}
          onClose={() => setTaking(null)}
          foot={
            <DialogActions
              cancel={t("cancel")}
              verb={t("save")}
              onCancel={() => setTaking(null)}
              disabled={!taking.customer || !taking.purpose.trim() || !(Number(taking.amount) > 0)}
              onConfirm={() => void act(() => gymPost("/deposits", { customerId: taking.customer!.id, purpose: taking.purpose, amount: taking.amount, method: taking.method, locationId: taking.locationId || branches[0]?.id, requestKey: `deposit-${taking.customer!.id}-${Date.now()}` }))}
            />
          }
        >
          <FormSection>
            <CustomerField value={taking.customer} onChange={(customer) => setTaking({ ...taking, customer })} />
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="gym-deposit-purpose" label={t("purpose")} className="sm:col-span-2"><Input id="gym-deposit-purpose" value={taking.purpose} onChange={(event) => setTaking({ ...taking, purpose: event.target.value })} /></FormField>
              <FormField id="gym-deposit-amount" label={t("amount")}><Input id="gym-deposit-amount" inputMode="decimal" value={taking.amount} onChange={(event) => setTaking({ ...taking, amount: event.target.value.replace(/[^\d.]/g, "") })} /></FormField>
              <FormField id="gym-deposit-method" label={t("method")}>
                <NativeSelect id="gym-deposit-method" value={taking.method} onChange={(event) => setTaking({ ...taking, method: event.target.value })}>
                  {payWays.map((value) => <option key={value} value={value}>{wayLabel(value)}</option>)}
                </NativeSelect>
              </FormField>
              {branches.length > 1 ? (
                <FormField id="gym-deposit-branch" label={t("branch")} className="sm:col-span-2">
                  <NativeSelect id="gym-deposit-branch" value={taking.locationId || branches[0]?.id || ""} onChange={(event) => setTaking({ ...taking, locationId: event.target.value })}>
                    {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                  </NativeSelect>
                </FormField>
              ) : null}
            </div>
          </FormSection>
        </FormDialog>
      ) : null}

      {settling ? (
        <FormDialog
          size="sm"
          testId="gym-deposit-settle"
          title={settling.mode === "refund" ? t("refund") : t("keep")}
          description={settlingRow?.customer.name}
          onClose={() => setSettling(null)}
          foot={
            <DialogActions
              cancel={t("cancel")}
              verb={settling.mode === "refund" ? t("refund") : t("keep")}
              onCancel={() => setSettling(null)}
              disabled={settling.mode === "forfeit" && !settling.note.trim()}
              onConfirm={() =>
                void act(() =>
                  settling.mode === "refund"
                    ? gymPost(`/deposits/${settling.id}/refund`, { amount: settling.amount || null, method: settling.method, note: settling.note || null })
                    : gymPost(`/deposits/${settling.id}/forfeit`, { amount: settling.amount || null, note: settling.note }),
                )
              }
            />
          }
        >
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="gym-settle-amount" label={t("amount")}><Input id="gym-settle-amount" inputMode="decimal" value={settling.amount} onChange={(event) => setSettling({ ...settling, amount: event.target.value.replace(/[^\d.]/g, "") })} /></FormField>
              {settling.mode === "refund" ? (
                <FormField id="gym-settle-method" label={t("method")}>
                  <NativeSelect id="gym-settle-method" value={settling.method} onChange={(event) => setSettling({ ...settling, method: event.target.value })}>
                    {(payWays.includes(settling.method) ? payWays : [settling.method, ...payWays]).map((value) => <option key={value} value={value}>{wayLabel(value)}</option>)}
                  </NativeSelect>
                </FormField>
              ) : null}
              <FormField id="gym-settle-note" label={settling.mode === "forfeit" ? t("whyKept") : t("note")} className="sm:col-span-2"><Input id="gym-settle-note" value={settling.note} onChange={(event) => setSettling({ ...settling, note: event.target.value })} /></FormField>
            </div>
          </FormSection>
        </FormDialog>
      ) : null}
    </section>
  );
}
