"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { ClipboardList } from "@/components/icons/i/clipboard-list";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { gymGet, gymPut, num, numOrNull, type PlanTerms } from "@/lib/gym/gym-api";
import type { GymCan } from "./gym-page";
import { DialogActions } from "./gym-ui";

/**
 * BT G Gym & Club (D-779, 09 rows 2 and 5): each membership plan's terms: individual, couple, family or corporate (its most
 * members), lifetime (no expiry), the guests a member brings free each month and the fee beyond (with the product a paid
 * pass is sold as). Plans themselves are made in Customers → Memberships and packages.
 */

const KINDS = ["individual", "couple", "family", "corporate"] as const;

interface Draft {
  kind: PlanTerms["kind"];
  maxMembers: string;
  lifetime: boolean;
  guestQuotaPerMonth: string;
  guestFee: string;
  guestProductId: string;
}

export function PlansSection({ can }: { can: GymCan }) {
  const t = useTranslations("gym.plans");
  const money = useCurrencyFormatter();
  const [plans, setPlans] = useState<PlanTerms[] | null>(null);
  const [editing, setEditing] = useState<{ planId: string; draft: Draft } | null>(null);

  const load = useCallback(async () => {
    try {
      setPlans((await gymGet<{ plans: PlanTerms[] }>("/plan-terms")).plans);
    } catch (error) {
      setPlans([]);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [t]);
  useEffect(() => void load(), [load]);

  const columns: RecordColumn[] = [
    { key: "plan", head: t("plan"), icon: ClipboardList, width: "minmax(0,1.4fr)" },
    { key: "kind", head: t("kind"), width: "minmax(0,1fr)" },
    { key: "members", head: t("members"), width: "6rem", end: true },
    { key: "guests", head: t("guests"), width: "minmax(0,1.2fr)" },
    { key: "price", head: t("price"), width: "9rem", end: true },
    { key: "edit", width: "6rem" },
  ];
  const priceText = (row: PlanTerms) => (row.price === null ? "—" : money(num(row.price)));
  const guestText = (row: PlanTerms) => (row.guestQuotaPerMonth > 0 || row.guestFee !== null ? t("guestLine", { quota: row.guestQuotaPerMonth, fee: row.guestFee === null ? "—" : money(num(row.guestFee)) }) : "—");

  const save = async () => {
    if (!editing) return;
    const { draft } = editing;
    try {
      await gymPut(`/plan-terms/${editing.planId}`, {
        kind: draft.kind,
        maxMembers: draft.kind === "family" || draft.kind === "corporate" ? numOrNull(draft.maxMembers) : null,
        lifetime: draft.lifetime,
        guestQuotaPerMonth: numOrNull(draft.guestQuotaPerMonth) ?? 0,
        guestFee: draft.guestFee.trim() ? draft.guestFee.trim() : null,
        guestProductId: draft.guestProductId.trim() || null,
      });
      setEditing(null);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  const draft = editing?.draft;
  const setDraft = (change: Partial<Draft>) => editing && setEditing({ ...editing, draft: { ...editing.draft, ...change } });
  const editedPlan = editing ? (plans ?? []).find((row) => row.planId === editing.planId) : undefined;

  return (
    <section className="space-y-3" data-testid="gym-plans">
      <p className="text-small text-ink-2">{t("intro")}</p>
      {plans && plans.length === 0 ? (
        <EmptyState kind="empty" icon={<ClipboardList />} title={t("empty")} />
      ) : (
        <RecordList columns={columns} aria-busy={!plans}>
          {plans ? (
            <RecordRows>
              {plans.map((row) => (
                <li key={row.planId}>
                  <div className={RECORD_ROW}>
                    <RecordLead>
                      <span className="block truncate text-body font-semibold text-ink">{row.planName}</span>
                      <RecordFold className="truncate text-caption">{t(`kinds.${row.kind}`)} · {priceText(row)}</RecordFold>
                    </RecordLead>
                    <RecordCell className="text-body text-ink-2">{t(`kinds.${row.kind}`)} {row.lifetime ? <Badge>{t("lifetime")}</Badge> : null}</RecordCell>
                    <RecordCell end className="text-body text-ink-2">{row.maxMembers}</RecordCell>
                    <RecordCell className="text-body text-ink-2">{guestText(row)}</RecordCell>
                    <RecordCell end className="text-body text-ink">{priceText(row)}</RecordCell>
                    <RecordEnd>
                      {can.members ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => setEditing({ planId: row.planId, draft: { kind: row.kind, maxMembers: String(row.maxMembers), lifetime: row.lifetime, guestQuotaPerMonth: String(row.guestQuotaPerMonth), guestFee: row.guestFee === null ? "" : String(num(row.guestFee)), guestProductId: row.guestProductId ?? "" } })}
                        >
                          {t("edit")}
                        </Button>
                      ) : null}
                    </RecordEnd>
                  </div>
                </li>
              ))}
            </RecordRows>
          ) : <RecordLoading rows={4} />}
        </RecordList>
      )}

      {editing && draft ? (
        <FormDialog size="sm" testId="gym-plan-terms" title={editedPlan?.planName ?? ""} onClose={() => setEditing(null)} foot={<DialogActions cancel={t("cancel")} verb={t("save")} onCancel={() => setEditing(null)} onConfirm={() => void save()} />}>
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="gym-plan-kind" label={t("kind")}>
                <NativeSelect id="gym-plan-kind" value={draft.kind} onChange={(event) => setDraft({ kind: event.target.value as Draft["kind"] })}>
                  {KINDS.map((value) => <option key={value} value={value}>{t(`kinds.${value}`)}</option>)}
                </NativeSelect>
              </FormField>
              {draft.kind === "family" || draft.kind === "corporate" ? (
                <FormField id="gym-plan-members" label={t("members")}><Input id="gym-plan-members" inputMode="numeric" value={draft.maxMembers} onChange={(event) => setDraft({ maxMembers: event.target.value.replace(/\D/g, "") })} /></FormField>
              ) : (
                <FormField id="gym-plan-members" label={t("members")}><Input id="gym-plan-members" disabled value={draft.kind === "couple" ? 2 : 1} readOnly /></FormField>
              )}
              <div className="flex items-center gap-2 sm:col-span-2">
                <Checkbox id="gym-plan-lifetime" checked={draft.lifetime} onCheckedChange={(checked) => setDraft({ lifetime: checked })} />
                <Label htmlFor="gym-plan-lifetime" className="cursor-pointer text-small font-normal">{t("lifetime")}</Label>
              </div>
              <FormField id="gym-plan-quota" label={t("quota")}><Input id="gym-plan-quota" inputMode="numeric" value={draft.guestQuotaPerMonth} onChange={(event) => setDraft({ guestQuotaPerMonth: event.target.value.replace(/\D/g, "") })} /></FormField>
              <FormField id="gym-plan-fee" label={t("guestFee")}><Input id="gym-plan-fee" inputMode="decimal" value={draft.guestFee} onChange={(event) => setDraft({ guestFee: event.target.value.replace(/[^\d.]/g, "") })} /></FormField>
              <FormField id="gym-plan-product" label={t("guestProduct")} className="sm:col-span-2"><Input id="gym-plan-product" value={draft.guestProductId} onChange={(event) => setDraft({ guestProductId: event.target.value.trim() })} /></FormField>
            </div>
          </FormSection>
        </FormDialog>
      ) : null}
    </section>
  );
}
