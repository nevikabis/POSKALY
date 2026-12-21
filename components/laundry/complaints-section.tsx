"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { PagePrimary } from "@/components/common/section-page";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import { lGet, lPost, newKey, type Complaint, type Garment } from "@/lib/laundry/laundry-api";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import type { LaundryCan } from "./laundry-page";

/**
 * BT L Laundry (D-780): lost, wrong and damaged garment complaints. Record one on a garment found by its number; settle it
 * (who is liable, what is paid, in cash recorded as an expense or as store credit) or reject it.
 */

interface Option {
  id: string;
  name: string;
}

export function ComplaintsSection({ can }: { can: LaundryCan }) {
  const t = useTranslations("laundry.complaints");
  const formatMoney = useCurrencyFormatter();
  const money = (amount: string) => formatMoney(Number(amount));
  const [complaints, setComplaints] = useState<Complaint[] | null>(null);
  const [opening, setOpening] = useState<{ number: string; garment: Garment | null; kind: Complaint["kind"]; description: string; declared: string } | null>(null);
  const [settling, setSettling] = useState<{ id: string; liability: string; compensation: string; settlement: string; categoryAccountId: string; paidAccountId: string; note: string } | null>(null);
  const [categories, setCategories] = useState<Option[]>([]);
  const [accounts, setAccounts] = useState<Option[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setComplaints((await lGet<{ complaints: Complaint[] }>("/complaints", { limit: 100 })).complaints);
    } catch (error) {
      setComplaints([]);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [t]);
  useEffect(() => void load(), [load]);

  useEffect(() => {
    if (!can.payout) return;
    apiClient
      .get<{ categories: Option[] }>("/api/accounting/expenses/categories", { query: { all: 1 } })
      .then((answer) => setCategories(answer.categories.map((row) => ({ id: row.id, name: row.name }))))
      .catch(() => setCategories([]));
    apiClient
      .get<{ accounts: Option[] }>("/api/accounting/money-accounts")
      .then((answer) => setAccounts(answer.accounts.map((row) => ({ id: row.id, name: row.name }))))
      .catch(() => setAccounts([]));
  }, [can.payout]);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  const findGarment = async () => {
    if (!opening) return;
    try {
      const garment = await lGet<Garment>(`/garments/by-number/${encodeURIComponent(opening.number.trim().toUpperCase())}`);
      setOpening({ ...opening, garment });
    } catch (error) {
      toast.error(describeApiError(error, t("notFound")));
    }
  };

  const columns: RecordColumn[] = [
    { key: "complaint", head: t("heads.complaint"), icon: TriangleAlert, width: "minmax(0,1fr)" },
    { key: "customer", head: t("heads.customer"), width: "12rem" },
    { key: "status", head: t("heads.status"), width: "8rem" },
    { key: "act", head: <span className="sr-only">{t("heads.act")}</span>, width: "8rem" },
  ];
  const settled = (complaint: Complaint) =>
    [complaint.liability ? t(`liability.${complaint.liability}`) : null, Number(complaint.compensation) > 0 ? t("paid", { amount: money(complaint.compensation), how: t(`settlement.${complaint.settlement ?? "none"}`) }) : null, complaint.decisionNote].filter(Boolean).join(" · ");
  const settlingComplaint = settling ? (complaints ?? []).find((complaint) => complaint.id === settling.id) : undefined;

  return (
    <section className="space-y-4" data-testid="laundry-complaints">
      <PagePrimary>{can.update ? <Button onClick={() => setOpening({ number: "", garment: null, kind: "lost", description: "", declared: "" })}>{t("add")}</Button> : null}</PagePrimary>
      {complaints && complaints.length === 0 ? (
        <EmptyState kind="empty" icon={<TriangleAlert />} title={t("empty")} description={t("emptyText")} />
      ) : (
        <RecordList columns={columns} aria-busy={!complaints}>
          {complaints ? (
            <RecordRows>
              {complaints.map((complaint) => {
                const badge = <Badge variant={complaint.status === "open" ? "warning" : complaint.status === "settled" ? "success" : "neutral"} dot>{t(`status.${complaint.status}`)}</Badge>;
                const settle =
                  can.claims && complaint.status === "open" ? (
                    <Button size="sm" variant="secondary" onClick={() => setSettling({ id: complaint.id, liability: "shop", compensation: complaint.declaredValue ?? "", settlement: "store_credit", categoryAccountId: categories[0]?.id ?? "", paidAccountId: accounts[0]?.id ?? "", note: "" })}>{t("settle")}</Button>
                  ) : null;
                return (
                  <li key={complaint.id} className={RECORD_ROW}>
                    <RecordLead className="row-span-2 @3xl/records:row-span-1">
                      <span className="block truncate text-body font-semibold text-ink">{complaint.number} · {t(`kinds.${complaint.kind}`)} · {complaint.garmentNumber} {complaint.garmentKind}</span>
                      <span className="block truncate text-caption font-normal text-ink-3">{[complaint.description, complaint.declaredValue ? t("declaredIs", { amount: money(complaint.declaredValue) }) : null].filter(Boolean).join(" · ")}</span>
                      {complaint.status !== "open" ? <span className="block truncate text-caption font-normal text-ink-3">{settled(complaint)}</span> : null}
                      <RecordFold className="truncate text-caption">{complaint.customerName}</RecordFold>
                    </RecordLead>
                    <RecordCell className="truncate">{complaint.customerName}</RecordCell>
                    <RecordCell>{badge}</RecordCell>
                    <RecordEnd className="row-span-1 self-center @3xl/records:justify-end">
                      <span className="@3xl/records:hidden">{badge}</span>
                      {settle}
                    </RecordEnd>
                  </li>
                );
              })}
            </RecordRows>
          ) : <RecordLoading rows={4} />}
        </RecordList>
      )}

      {opening ? (
        <FormDialog
          size="sm"
          title={t("add")}
          onClose={() => setOpening(null)}
          testId="laundry-complaint-form"
          foot={
            <>
              <Button variant="secondary" onClick={() => setOpening(null)}>{t("cancel")}</Button>
              {opening.garment ? (
                <Button
                  disabled={busy || !opening.description.trim()}
                  onClick={() =>
                    void run(async () => {
                      await lPost("/complaints", { garmentId: opening.garment!.id, kind: opening.kind, description: opening.description.trim(), declaredValue: opening.declared.trim() || null }, newKey());
                      setOpening(null);
                    })
                  }
                >
                  {t("save")}
                </Button>
              ) : null}
            </>
          }
        >
          <FormSection>
            <FormField id="complaint-number" label={t("garmentNumber")}>
              <div className="flex gap-2">
                <Input id="complaint-number" value={opening.number} onChange={(event) => setOpening({ ...opening, number: event.target.value, garment: null })} />
                <Button variant="secondary" disabled={!opening.number.trim()} onClick={() => void findGarment()}>{t("find")}</Button>
              </div>
            </FormField>
          </FormSection>
          {opening.garment ? (
            <FormSection>
              <p className="text-small text-ink-2">{opening.garment.number} · {opening.garment.kind} {opening.garment.colour ?? ""} · {opening.garment.customerName} · {opening.garment.jobNumber}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField id="complaint-kind" label={t("kind")}>
                  <NativeSelect id="complaint-kind" value={opening.kind} onChange={(event) => setOpening({ ...opening, kind: event.target.value as Complaint["kind"] })}>
                    {(["lost", "wrong_garment", "damaged", "other"] as const).map((kind) => <option key={kind} value={kind}>{t(`kinds.${kind}`)}</option>)}
                  </NativeSelect>
                </FormField>
                <FormField id="complaint-declared" label={t("declared")}>
                  <Input id="complaint-declared" inputMode="decimal" value={opening.declared} onChange={(event) => setOpening({ ...opening, declared: event.target.value })} />
                </FormField>
              </div>
              <FormField id="complaint-description" label={t("description")}>
                <Input id="complaint-description" value={opening.description} onChange={(event) => setOpening({ ...opening, description: event.target.value })} />
              </FormField>
            </FormSection>
          ) : null}
        </FormDialog>
      ) : null}

      {settling ? (
        <FormDialog
          size="sm"
          title={t("settle")}
          description={settlingComplaint ? `${settlingComplaint.number} · ${settlingComplaint.customerName}` : undefined}
          onClose={() => setSettling(null)}
          testId="laundry-complaint-settle"
          foot={
            <>
              <Button variant="secondary" onClick={() => setSettling(null)}>{t("cancel")}</Button>
              <Button variant="ghost" disabled={busy || !settling.note.trim()} onClick={() => void run(async () => { await lPost(`/complaints/${settling.id}/reject`, { reason: settling.note.trim() }); setSettling(null); })}>{t("reject")}</Button>
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await lPost(`/complaints/${settling.id}/settle`, {
                      liability: settling.liability,
                      compensation: settling.compensation.trim() || "0",
                      settlement: settling.settlement,
                      ...(settling.settlement === "payout" ? { categoryAccountId: settling.categoryAccountId || null, paidAccountId: settling.paidAccountId || null } : {}),
                      note: settling.note.trim() || null,
                    });
                    setSettling(null);
                  })
                }
              >
                {t("confirm")}
              </Button>
            </>
          }
        >
          <FormSection>
            <FormField id="settle-liability" label={t("liabilityLabel")}>
              <NativeSelect id="settle-liability" value={settling.liability} onChange={(event) => setSettling({ ...settling, liability: event.target.value, ...(event.target.value === "customer" || event.target.value === "none" ? { compensation: "0", settlement: "none" } : {}) })}>
                {(["shop", "shared", "customer", "none"] as const).map((value) => <option key={value} value={value}>{t(`liability.${value}`)}</option>)}
              </NativeSelect>
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="settle-compensation" label={t("compensation")}>
                <Input id="settle-compensation" inputMode="decimal" value={settling.compensation} onChange={(event) => setSettling({ ...settling, compensation: event.target.value })} />
              </FormField>
              <FormField id="settle-settlement" label={t("settlementLabel")}>
                <NativeSelect id="settle-settlement" value={settling.settlement} onChange={(event) => setSettling({ ...settling, settlement: event.target.value })}>
                  <option value="store_credit">{t("settlement.store_credit")}</option>
                  {can.payout ? <option value="payout">{t("settlement.payout")}</option> : null}
                  <option value="none">{t("settlement.none")}</option>
                </NativeSelect>
              </FormField>
            </div>
            {settling.settlement === "payout" ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField id="settle-category" label={t("category")}>
                  <NativeSelect id="settle-category" value={settling.categoryAccountId} onChange={(event) => setSettling({ ...settling, categoryAccountId: event.target.value })}>
                    {categories.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
                  </NativeSelect>
                </FormField>
                <FormField id="settle-account" label={t("account")}>
                  <NativeSelect id="settle-account" value={settling.paidAccountId} onChange={(event) => setSettling({ ...settling, paidAccountId: event.target.value })}>
                    {accounts.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
                  </NativeSelect>
                </FormField>
              </div>
            ) : null}
            <FormField id="settle-note" label={t("note")}>
              <Input id="settle-note" value={settling.note} onChange={(event) => setSettling({ ...settling, note: event.target.value })} />
            </FormField>
          </FormSection>
        </FormDialog>
      ) : null}
    </section>
  );
}
