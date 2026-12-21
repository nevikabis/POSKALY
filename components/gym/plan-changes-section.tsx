"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import type { PickedCustomer } from "@/components/jobs/job-pickers";
import { EmptyState } from "@/components/common/empty-state";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { Repeat } from "@/components/icons/i/repeat";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import { gymGet, gymPost, num, type PlanChange, type PlanChangeQuote, type PlanTerms } from "@/lib/gym/gym-api";
import Link from "@/components/language/link";
import { tillLinkFor } from "@/lib/pos/till-handoff-link";
import type { GymCan } from "./gym-page";
import { CustomerField, DialogActions } from "./gym-ui";

/**
 * BT G Gym & Club (D-779, 09 row 3): upgrade or downgrade. Pick the customer, their membership and the new plan: the quote
 * shows the unused days and their worth (given as store credit) and what the new plan still costs. Changing ends the old
 * membership and gives the credit; the new plan is then sold at the till (the credit pays toward it), and the change is
 * completed by naming that sale's number id. The list shows every change and what is still to complete.
 */

interface Holding {
  id: string;
  kind: "membership" | "package";
  planName: string;
  planId: string | null;
  endsOn: string | null;
}

export function PlanChangesSection({ can }: { can: GymCan }) {
  const t = useTranslations("gym.changes");
  const money = useCurrencyFormatter();
  const [changes, setChanges] = useState<PlanChange[] | null>(null);
  const [plans, setPlans] = useState<PlanTerms[]>([]);
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const [holdings, setHoldings] = useState<Holding[]>([]);
  const [membershipId, setMembershipId] = useState("");
  const [toPlanId, setToPlanId] = useState("");
  const [quote, setQuote] = useState<PlanChangeQuote | null>(null);
  const [reason, setReason] = useState("");
  const [completing, setCompleting] = useState<{ id: string; saleId: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [list, terms] = await Promise.all([gymGet<{ changes: PlanChange[] }>("/plan-changes"), gymGet<{ plans: PlanTerms[] }>("/plan-terms")]);
      setChanges(list.changes);
      setPlans(terms.plans);
    } catch (error) {
      setChanges([]);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [t]);
  useEffect(() => void load(), [load]);

  useEffect(() => {
    setHoldings([]);
    setMembershipId("");
    setQuote(null);
    if (!customer) return;
    apiClient
      .get<{ holdings: Holding[] }>(`/api/customers/${customer.id}/memberships`)
      .then((answer) => {
        const live = (answer.holdings ?? []).filter((row) => row.kind === "membership");
        setHoldings(live);
        setMembershipId(live[0]?.id ?? "");
      })
      .catch(() => setHoldings([]));
  }, [customer]);

  useEffect(() => {
    setQuote(null);
    if (!membershipId || !toPlanId) return;
    gymGet<PlanChangeQuote>(`/memberships/${membershipId}/plan-change`, { toPlanId })
      .then(setQuote)
      .catch((error) => toast.error(describeApiError(error, t("quoteFailed"))));
  }, [membershipId, toPlanId, t]);

  const act = async (run: () => Promise<unknown>) => {
    try {
      await run();
      setQuote(null);
      setCompleting(null);
      setCustomer(null);
      setReason("");
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  const nameOf = (planId: string) => plans.find((row) => row.planId === planId)?.planName ?? "";

  const columns: RecordColumn[] = [
    { key: "when", head: t("when"), width: "8rem" },
    { key: "change", head: t("change"), icon: Repeat, width: "minmax(0,1fr)" },
    { key: "credit", head: t("credit"), width: "9rem", end: true },
    { key: "balance", head: t("balance"), width: "9rem", end: true },
    { key: "status", width: "10rem" },
  ];

  return (
    <section className="space-y-4" data-testid="gym-plan-changes">
      {can.money ? (
        <div className="space-y-4 rounded-card border border-border bg-card p-4 shadow-card">
          <div className="grid gap-4 sm:grid-cols-3">
            <CustomerField value={customer} onChange={setCustomer} />
            <FormField id="gym-change-membership" label={t("membership")}>
              <NativeSelect id="gym-change-membership" value={membershipId} onChange={(event) => setMembershipId(event.target.value)} disabled={holdings.length === 0}>
                {holdings.length === 0 ? <option value="">{t("noMembership")}</option> : null}
                {holdings.map((row) => <option key={row.id} value={row.id}>{row.planName}{row.endsOn ? ` · ${row.endsOn}` : ""}</option>)}
              </NativeSelect>
            </FormField>
            <FormField id="gym-change-to-plan" label={t("toPlan")}>
              <NativeSelect id="gym-change-to-plan" value={toPlanId} onChange={(event) => setToPlanId(event.target.value)}>
                <option value="">{t("toPlan")}</option>
                {plans.map((row) => <option key={row.planId} value={row.planId}>{row.planName}</option>)}
              </NativeSelect>
            </FormField>
          </div>
          {quote ? (
            <div className="space-y-3 border-t border-border pt-4 text-small">
              <p>
                <Badge>{t(`directions.${quote.direction}`)}</Badge> {t("quoteLine", { from: quote.fromPlan.name, to: quote.toPlan.name, left: quote.daysLeft, total: quote.daysTotal, credit: money(num(quote.credit)), price: money(num(quote.toPlan.price)) })}
              </p>
              <p className="text-body font-semibold">{num(quote.balance) >= 0 ? t("toPay", { amount: money(num(quote.balance)) }) : t("creditLeft", { amount: money(-num(quote.balance)) })}</p>
              <div className="grid items-end gap-4 sm:grid-cols-[minmax(0,24rem)_auto]">
                <FormField id="gym-change-reason" label={t("reason")}><Input id="gym-change-reason" value={reason} onChange={(event) => setReason(event.target.value)} /></FormField>
                <Button onClick={() => void act(() => gymPost(`/memberships/${membershipId}/plan-change`, { toPlanId, reason: reason.trim() || null }))}>{t("change")}</Button>
              </div>
              <p className="text-ink-3">{t("then")}</p>
            </div>
          ) : null}
        </div>
      ) : null}

      {changes && changes.length === 0 ? (
        <EmptyState kind="empty" icon={<Repeat />} title={t("empty")} />
      ) : (
        <RecordList columns={columns} aria-busy={!changes}>
          {changes ? (
            <RecordRows>
              {changes.map((row) => (
                <li key={row.id}>
                  <div className={RECORD_ROW}>
                    <RecordLead>
                      <span className="block truncate text-body font-semibold text-ink">{row.at.slice(0, 10)}</span>
                      <RecordFold className="truncate text-caption">{row.fromPlan.name} → {row.toPlan.name || nameOf(row.toPlan.id)} · {money(num(row.balance))}</RecordFold>
                    </RecordLead>
                    <RecordCell className="text-body text-ink">{row.fromPlan.name} → {row.toPlan.name || nameOf(row.toPlan.id)} <Badge>{t(`directions.${row.direction}`)}</Badge></RecordCell>
                    <RecordCell end className="text-body text-ink-2">{money(num(row.credit))}</RecordCell>
                    <RecordCell end className="text-body text-ink">{money(num(row.balance))}</RecordCell>
                    <RecordEnd>
                      {row.status === "completed" ? (
                        <Badge>{t("completed")}</Badge>
                      ) : can.money ? (
                        <span className="flex flex-wrap justify-end gap-1">
                          {/* Gym & Club fixes (B7): the till opens with the customer, the new plan and the store credit; the sale completes the change. */}
                          <Button asChild size="sm">
                            <Link href={tillLinkFor({ customerId: row.customerId, planId: row.toPlan.id, credit: num(row.credit) > 0 })}>{t("sellAtTill")}</Link>
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setCompleting({ id: row.id, saleId: "" })}>{t("complete")}</Button>
                        </span>
                      ) : (
                        <Badge variant="warning">{t("toComplete")}</Badge>
                      )}
                    </RecordEnd>
                  </div>
                </li>
              ))}
            </RecordRows>
          ) : <RecordLoading rows={4} />}
        </RecordList>
      )}

      {completing ? (
        <FormDialog
          size="sm"
          testId="gym-plan-change-complete"
          title={t("complete")}
          onClose={() => setCompleting(null)}
          foot={<DialogActions cancel={t("cancel")} verb={t("complete")} onCancel={() => setCompleting(null)} disabled={!/^[0-9a-f]{24}$/i.test(completing.saleId)} onConfirm={() => void act(() => gymPost(`/plan-changes/${completing.id}/complete`, { saleId: completing.saleId }))} />}
        >
          <FormSection>
            <FormField id="gym-change-sale" label={t("saleId")}><Input id="gym-change-sale" autoFocus value={completing.saleId} onChange={(event) => setCompleting({ ...completing, saleId: event.target.value.trim() })} /></FormField>
          </FormSection>
        </FormDialog>
      ) : null}
    </section>
  );
}
