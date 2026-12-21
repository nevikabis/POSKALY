"use client";

import { useCallback, useEffect, useState } from "react";
import { PageHeader } from "@/components/common/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { creditGet, creditPost, creditPut, money, useCreditT, type CreditBlock, type CreditOverride, type CreditPolicy } from "./credit-api";

/**
 * BT W2 Wholesale (D-764; 04-wholesale.md "Credit hold", "Blacklist"): Sales → Credit hold.
 *
 * - The policy (who holds `settings.pos`): the credit hold on or off, the days a customer's oldest due may be overdue before
 *   their credit is held (90 by default), and credit and debit notes on or off (Settings → POS saves the same).
 * - The credit blacklist (`customers.manage_credit` adds and lifts, with a reason): cash still sells to them.
 * - The overrides: every credit sale, order confirm or portal order let through a hold, with who's reason.
 */
export function CreditHoldPage({ canSetPolicy, canManage }: { canSetPolicy: boolean; canManage: boolean }) {
  const t = useCreditT();
  const [policy, setPolicy] = useState<CreditPolicy | null>(null);
  const [days, setDays] = useState("90");
  const [blocks, setBlocks] = useState<CreditBlock[] | null>(null);
  const [overrides, setOverrides] = useState<CreditOverride[]>([]);
  const [customerId, setCustomerId] = useState("");
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    try {
      const [readPolicy, list, done] = await Promise.all([
        creditGet<CreditPolicy>("/policy"),
        creditGet<{ items: CreditBlock[] }>("/blocks", { includeLifted: "true" }),
        creditGet<{ items: CreditOverride[] }>("/overrides"),
      ]);
      setPolicy(readPolicy);
      setDays(String(readPolicy.creditHoldDays));
      setBlocks(list.items);
      setOverrides(done.items);
    } catch (error) {
      setBlocks([]);
      toast.error(describeApiError(error, t("wholesale.credit.loadFailed", "Credit could not be loaded")));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const savePolicy = async (patch: Partial<CreditPolicy>) => {
    try {
      setPolicy(await creditPut<CreditPolicy>("/policy", patch));
      toast.success(t("wholesale.credit.saved", "Saved"));
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.credit.saveFailed", "Not saved")));
    }
  };

  const block = async () => {
    try {
      await creditPost(`/customers/${customerId.trim()}/block`, { reason });
      setCustomerId("");
      setReason("");
      toast.success(t("wholesale.credit.blocked", "Blacklisted for credit"));
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.credit.saveFailed", "Not saved")));
    }
  };

  const lift = async (row: CreditBlock) => {
    const why = window.prompt(t("wholesale.credit.liftReason", "Why is the hold lifted?")) ?? "";
    if (!why.trim()) return;
    try {
      await creditPost(`/customers/${row.customerId}/lift`, { reason: why });
      toast.success(t("wholesale.credit.lifted", "Taken off the blacklist"));
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.credit.saveFailed", "Not saved")));
    }
  };

  return (
    <div className="mx-auto w-full max-w-[1100px] space-y-6 px-4 py-6 sm:px-6" data-testid="credit-hold-page">
      <PageHeader title={t("wholesale.credit.pageTitle", "Credit hold")} description={t("wholesale.credit.pageDescription", "Hold credit for customers whose dues are long overdue, and keep a credit blacklist.")} />
      <section className="space-y-3" data-testid="credit-policy">
        <h2 className="text-body font-semibold">{t("wholesale.credit.policyTitle", "Policy")}</h2>
        {policy === null ? (
          <Skeleton className="h-20 w-full" />
        ) : (
          <div className="flex flex-wrap items-center gap-4 text-small">
            <label className="flex items-center gap-2">
              <Switch checked={policy.creditHold} disabled={!canSetPolicy} onCheckedChange={(on) => void savePolicy({ creditHold: on })} />
              {t("wholesale.credit.holdOn", "Hold credit for overdue customers")}
            </label>
            <label className="flex items-center gap-2">
              {t("wholesale.credit.holdDays", "After this many days overdue")}
              <Input type="number" min={1} max={3650} className="h-9 w-[100px]" value={days} disabled={!canSetPolicy} onChange={(event) => setDays(event.target.value)} onBlur={() => Number(days) !== policy.creditHoldDays && void savePolicy({ creditHoldDays: Number(days) })} />
            </label>
            <label className="flex items-center gap-2">
              <Switch checked={policy.creditNotes} disabled={!canSetPolicy} onCheckedChange={(on) => void savePolicy({ creditNotes: on })} />
              {t("wholesale.credit.notesOn", "Credit and debit notes")}
            </label>
          </div>
        )}
      </section>
      <section className="space-y-3" data-testid="credit-blacklist">
        <h2 className="text-body font-semibold">{t("wholesale.credit.blacklistTitle", "Credit blacklist")}</h2>
        <p className="text-small text-ink-2">{t("wholesale.credit.blacklistHelp", "A blacklisted customer buys for cash only; the till warns before pay.")}</p>
        {canManage ? (
          <div className="flex flex-wrap items-end gap-2">
            <Input aria-label={t("wholesale.credit.customerId", "Customer id")} placeholder={t("wholesale.credit.customerId", "Customer id")} className="h-9 w-[240px]" value={customerId} onChange={(event) => setCustomerId(event.target.value)} />
            <Input aria-label={t("wholesale.credit.reason", "Reason")} placeholder={t("wholesale.credit.reason", "Reason")} className="h-9 w-[320px]" value={reason} onChange={(event) => setReason(event.target.value)} />
            <Button size="sm" disabled={!customerId.trim() || reason.trim().length < 3} onClick={() => void block()}>
              {t("wholesale.credit.block", "Blacklist")}
            </Button>
          </div>
        ) : null}
        {blocks === null ? (
          <Skeleton className="h-32 w-full" />
        ) : blocks.length === 0 ? (
          <p className="text-small text-ink-2">{t("wholesale.credit.noBlocks", "Nobody is blacklisted.")}</p>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line">
            {blocks.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-small" data-block-status={row.status}>
                <span>
                  <span className="font-medium">{row.customerName}</span> · {row.reason} · {new Date(row.blockedAt).toLocaleDateString()}
                  {row.status === "lifted" ? ` · ${t("wholesale.credit.liftedOn", "lifted")} ${row.liftReason ?? ""}` : ""}
                </span>
                {canManage && row.status === "active" ? (
                  <Button size="sm" variant="secondary" onClick={() => void lift(row)}>
                    {t("wholesale.credit.lift", "Lift")}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="space-y-3" data-testid="credit-overrides">
        <h2 className="text-body font-semibold">{t("wholesale.credit.overridesTitle", "Holds lifted")}</h2>
        {overrides.length === 0 ? (
          <p className="text-small text-ink-2">{t("wholesale.credit.noOverrides", "No hold was lifted.")}</p>
        ) : (
          <table className="w-full text-small">
            <thead className="text-start text-ink-3">
              <tr>
                <th className="py-1">{t("wholesale.credit.when", "When")}</th>
                <th className="py-1">{t("wholesale.credit.document", "Document")}</th>
                <th className="py-1">{t("wholesale.credit.why", "Hold")}</th>
                <th className="py-1 text-end">{t("wholesale.credit.amount", "Amount")}</th>
                <th className="py-1">{t("wholesale.credit.reason", "Reason")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {overrides.map((row) => (
                <tr key={row.id}>
                  <td className="py-1">{new Date(row.overriddenAt).toLocaleString()}</td>
                  <td className="py-1">{t(`wholesale.credit.documents.${row.document}`, row.document)}</td>
                  <td className="py-1">{row.holdKind === "blacklist" ? t("wholesale.credit.kindBlacklist", "Blacklisted") : t("wholesale.credit.kindOverdue", "{days} days overdue", { days: row.daysOverdue ?? 0 })}</td>
                  <td className="py-1 text-end">{money(row.amount)}</td>
                  <td className="py-1">{row.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
