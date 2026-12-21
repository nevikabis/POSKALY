"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FilterField, FiltersBar, SearchField } from "@/components/common/filters-bar";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { CalendarRange } from "@/components/icons/i/calendar-range";
import { PersonAvatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { DateField } from "@/components/ui/date-field";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { hGet, num, todayDay, type ReservationSummary } from "@/lib/hotel/hotel-api";
import type { HotelCan } from "@/lib/hotel/hotel-sections";
import { cn } from "@/lib/utils";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { PendingSettlements } from "./pending-settlements";

/** BT H1 Hotel (D-781): the bookings of the branch: by a word, an arrival day or a status; a row opens the booking. */

// BT H2 (D-784): + in the house and checked out.
const STATUSES = ["", "hold", "confirmed", "in_house", "checked_out", "cancelled", "no_show"] as const;

export function statusVariant(status: string, expired = false): "warning" | "success" | "neutral" | "danger" | "info" {
  if (expired) return "danger";
  return status === "hold" ? "warning" : status === "confirmed" ? "success" : status === "in_house" ? "info" : status === "no_show" ? "danger" : "neutral";
}

export function ReservationsSection({ branchId, onOpen, changed, can }: { branchId: string; onOpen: (id: string) => void; changed: number; can?: HotelCan }) {
  const t = useTranslations("hotel.reservations");
  const money = useCurrencyFormatter();
  const [q, setQ] = useState("");
  const [arrivalDay, setArrivalDay] = useState("");
  const [status, setStatus] = useState<(typeof STATUSES)[number]>("");
  const [rows, setRows] = useState<ReservationSummary[] | null>(null);
  const filtered = Boolean(q.trim() || arrivalDay || status);
  const clear = () => {
    setQ("");
    setArrivalDay("");
    setStatus("");
  };
  const columns: RecordColumn[] = [
    { key: "booking", head: t("heads.booking"), width: "minmax(0,1fr)" },
    { key: "stay", head: t("heads.stay"), width: "minmax(0,22rem)" },
    { key: "status", head: t("status"), width: "9rem" },
    { key: "total", head: t("heads.total"), width: "9rem", end: true },
  ];

  const load = useCallback(async () => {
    try {
      const fromDay = arrivalDay || q || status ? undefined : todayDay();
      setRows((await hGet<{ reservations: ReservationSummary[] }>("/reservations", { locationId: branchId || undefined, q: q.trim() || undefined, arrivalDay: arrivalDay || undefined, status: status || undefined, fromDay })).reservations);
    } catch (error) {
      setRows([]);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [branchId, q, arrivalDay, status, t]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 250);
    return () => clearTimeout(timer);
  }, [load, changed]);

  return (
    <section className="space-y-4" data-testid="hotel-reservations">
      {/* HC lane C (D-812, HC-11): refunds pending and fees to collect, first. */}
      <PendingSettlements branchId={branchId} canAct={Boolean(can?.folio)} changed={changed} />
      <FiltersBar onClear={filtered ? clear : undefined}>
        <SearchField label={t("search")} value={q} onChange={setQ} />
        <FilterField id="hotel-arrival-day" label={t("arrivalDay")}>
          <DateField id="hotel-arrival-day" clearable value={arrivalDay} onChange={setArrivalDay} />
        </FilterField>
        <NativeSelect aria-label={t("status")} value={status} onChange={(event) => setStatus(event.target.value as (typeof STATUSES)[number])}>
          {STATUSES.map((value) => <option key={value} value={value}>{value ? t(`statuses.${value}`) : t("open")}</option>)}
        </NativeSelect>
      </FiltersBar>
      {rows && rows.length === 0 ? (
        filtered ? (
          <EmptyState kind="filtered" icon={<CalendarRange />} title={t("noMatch")} />
        ) : (
          <EmptyState kind="empty" icon={<CalendarRange />} title={t("empty")} description={t("emptyText")} />
        )
      ) : (
        <RecordList columns={columns} aria-busy={!rows}>
          {rows ? (
            <RecordRows>
              {rows.map((row) => (
                <li key={row.id}>
                  <button type="button" className={cn(RECORD_ROW, "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset")} onClick={() => onOpen(row.id)}>
                    <RecordLead className="row-span-2 @3xl/records:row-span-1" mark={<PersonAvatar name={row.booker.name} />}>
                      <span className="block truncate">
                        <span className="text-body font-semibold text-ink">{row.booker.name}</span>
                        {row.groupName ? <span className="text-ink-2"> · {row.groupName}</span> : null}
                      </span>
                      <span className="hidden truncate text-caption font-normal text-ink-3 @3xl/records:block">{row.number}</span>
                      <RecordFold className="text-caption">{t("stay", { arrival: row.arrival, departure: row.departure, nights: row.nights, rooms: row.roomCount })}</RecordFold>
                    </RecordLead>
                    <RecordCell className="text-ink-2">{t("stay", { arrival: row.arrival, departure: row.departure, nights: row.nights, rooms: row.roomCount })}</RecordCell>
                    <RecordEnd className="row-span-1 self-end @3xl/records:justify-start @3xl/records:border-e @3xl/records:border-border">
                      <Badge variant={statusVariant(row.status, row.holdExpired)}>{row.holdExpired ? t("holdExpired") : t(`statuses.${row.status}`)}</Badge>
                    </RecordEnd>
                    <RecordCell end keep className="col-start-2 row-start-2 ps-0 text-end font-semibold text-ink @3xl/records:row-start-auto">{money(num(row.roomTotal))}</RecordCell>
                  </button>
                </li>
              ))}
            </RecordRows>
          ) : <RecordLoading rows={8} face />}
        </RecordList>
      )}
    </section>
  );
}
