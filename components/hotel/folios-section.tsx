"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { FormDialog, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { ReceiptText } from "@/components/icons/i/receipt-text";
import { CustomerPicker, type PickedCustomer } from "@/components/jobs/job-pickers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { FOLIO_STATUSES, hGet, hPost, num, type Folio, type FolioListRow, type FolioStatus } from "@/lib/hotel/hotel-api";
import type { HotelCan } from "@/lib/hotel/hotel-sections";
import { cn } from "@/lib/utils";
import { useCurrencyFormatter } from "@/providers/currency-provider";

/**
 * BT H2 Hotel (D-784): the branch's folios (open and billed unless a status is picked), by a word (folio, payer, booking); a row
 * opens the folio. With `hotel.folio`, a company's folio is opened here (the company is a customer): a stay's lines are moved to
 * it from their own folio.
 */
export function FoliosSection({ branchId, can, changed, onOpen }: { branchId: string; can: HotelCan; changed: number; onOpen: (id: string) => void }) {
  const t = useTranslations("hotel.folios");
  const tc = useTranslations("common");
  const money = useCurrencyFormatter();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<FolioStatus | "">("");
  const [rows, setRows] = useState<FolioListRow[] | null>(null);
  const [company, setCompany] = useState<PickedCustomer | null>(null);
  const [opening, setOpening] = useState(false);
  const filtered = Boolean(q.trim() || status);
  const clear = () => {
    setQ("");
    setStatus("");
  };
  const columns: RecordColumn[] = [
    { key: "payer", head: t("heads.payer"), width: "minmax(0,1fr)" },
    { key: "folio", head: t("heads.folio"), width: "minmax(0,16rem)" },
    { key: "status", head: t("status"), width: "9rem" },
    { key: "balance", head: t("heads.balance"), width: "10rem", end: true },
  ];

  const load = useCallback(async () => {
    try {
      setRows((await hGet<{ folios: FolioListRow[] }>("/folios", { locationId: branchId || undefined, status: status || undefined, q: q.trim() || undefined })).folios);
    } catch (error) {
      setRows([]);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [branchId, status, q, t]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 250);
    return () => clearTimeout(timer);
  }, [load, changed]);

  const openCompany = async () => {
    if (!company) return;
    try {
      const folio = await hPost<Folio>("/folios", { kind: "company", payerCustomerId: company.id, locationId: branchId });
      setCompany(null);
      setOpening(false);
      void load();
      onOpen(folio.id);
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  return (
    <section className="space-y-4" data-testid="hotel-folios">
      <FiltersBar onClear={filtered ? clear : undefined} end={can.folio ? <Button variant="secondary" disabled={!branchId} onClick={() => setOpening(true)}>{t("openCompany")}</Button> : null}>
        <SearchField label={t("search")} value={q} onChange={setQ} />
        <NativeSelect aria-label={t("status")} value={status} onChange={(event) => setStatus(event.target.value as FolioStatus | "")}>
          <option value="">{t("openAndBilled")}</option>
          {FOLIO_STATUSES.map((value) => <option key={value} value={value}>{t(`statuses.${value}`)}</option>)}
        </NativeSelect>
      </FiltersBar>
      {rows && rows.length === 0 ? (
        filtered ? (
          <EmptyState kind="filtered" icon={<ReceiptText />} title={t("noMatch")} />
        ) : (
          <EmptyState kind="empty" icon={<ReceiptText />} title={t("emptyTitle")} description={t("emptyText")} />
        )
      ) : (
        <RecordList columns={columns} aria-busy={!rows}>
          {rows ? (
            <RecordRows>
              {rows.map((row) => {
                const detail = [row.kind === "guest" ? null : t(`kinds.${row.kind}`), row.number, row.reservationNumber].filter(Boolean).join(" · ");
                return (
                  <li key={row.id}>
                    <button type="button" className={cn(RECORD_ROW, "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset")} onClick={() => onOpen(row.id)}>
                      <RecordLead>
                        <span className="block truncate text-body font-semibold text-ink">{row.payer.name}</span>
                        <RecordFold className="text-caption">{detail}</RecordFold>
                      </RecordLead>
                      <RecordCell className="text-ink-2">{detail}</RecordCell>
                      <RecordEnd className="@3xl/records:justify-start @3xl/records:border-e @3xl/records:border-border">
                        <Badge variant={row.status === "closed" ? "neutral" : row.status === "billed" ? "warning" : "info"}>{t(`statuses.${row.status}`)}</Badge>
                      </RecordEnd>
                      <RecordCell end keep className="col-start-2 row-start-2 ps-0 text-end font-semibold text-ink @3xl/records:row-start-auto">{t("balance", { amount: money(num(row.balance)) })}</RecordCell>
                    </button>
                  </li>
                );
              })}
            </RecordRows>
          ) : <RecordLoading rows={8} />}
        </RecordList>
      )}
      {opening ? (
        <FormDialog
          size="sm"
          title={t("companyFolio")}
          onClose={() => setOpening(false)}
          foot={<><Button variant="secondary" onClick={() => setOpening(false)}>{tc("cancel")}</Button><Button disabled={!company || !branchId} onClick={() => void openCompany()}>{t("openCompany")}</Button></>}
        >
          <FormSection>
            <CustomerPicker value={company} onChange={setCompany} />
          </FormSection>
        </FormDialog>
      ) : null}
    </section>
  );
}
