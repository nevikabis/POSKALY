"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FilterField } from "@/components/common/filters-bar";
import { BedDouble } from "@/components/icons/i/bed-double";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { IconButton } from "@/components/ui/icon-button";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { addDays, hGet, todayDay, type RoomCalendar } from "@/lib/hotel/hotel-api";
import { TableFrame } from "@/components/common/table-frame";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

/**
 * BT H1 Hotel (D-781): the room calendar: a row per room, a column per night, each booked night showing the booking's
 * number and guest (a dashed cell: booked by type, the room not assigned yet), out-of-order nights struck. A cell opens the
 * booking.
 */

const SPANS = [7, 14, 31] as const;

export function CalendarSection({ branchId, onOpen, changed }: { branchId: string; onOpen: (id: string) => void; changed: number }) {
  const t = useTranslations("hotel.calendar");
  const [fromDay, setFromDay] = useState(todayDay());
  const [days, setDays] = useState<number>(14);
  const [calendar, setCalendar] = useState<RoomCalendar | null>(null);

  const load = useCallback(async () => {
    if (!branchId) return;
    try {
      setCalendar(await hGet<RoomCalendar>("/calendar", { locationId: branchId, fromDay, days }));
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [branchId, fromDay, days, t]);
  useEffect(() => void load(), [load, changed]);

  if (!branchId) return <p className="text-small text-ink-3">{t("noBranch")}</p>;
  return (
    <section className="space-y-3" data-testid="hotel-calendar">
      <div className="flex flex-wrap items-center gap-2">
        <IconButton label={t("previous")} variant="secondary" onClick={() => setFromDay(addDays(fromDay, -days))}><ChevronLeft /></IconButton>
        <Button variant="secondary" onClick={() => setFromDay(todayDay())}>{t("today")}</Button>
        <IconButton label={t("next")} variant="secondary" onClick={() => setFromDay(addDays(fromDay, days))}><ChevronRight /></IconButton>
        <FilterField id="hotel-calendar-from" label={t("from")}><DateField id="hotel-calendar-from" className="w-44" value={fromDay} onChange={(value) => value && setFromDay(value)} /></FilterField>
        <NativeSelect className="w-36" aria-label={t("span")} value={String(days)} onChange={(event) => setDays(Number(event.target.value))}>
          {SPANS.map((span) => <option key={span} value={span}>{t("days", { count: span })}</option>)}
        </NativeSelect>
      </div>
      {!calendar ? (
        <div className="space-y-1 rounded-card border border-border bg-card p-3 shadow-card" aria-busy="true">{Array.from({ length: 8 }, (_, index) => <Skeleton key={index} className="h-10 w-full" />)}</div>
      ) : null}
      {calendar && calendar.rooms.length === 0 ? <EmptyState kind="empty" icon={<BedDouble />} title={t("emptyTitle")} description={t("empty")} /> : null}
      {calendar && calendar.rooms.length > 0 ? (
        <TableFrame>
          <TableHeader>
            <TableRow className="bg-subtle">
              <TableHead className="sticky start-0 z-10 bg-subtle font-semibold">{t("room")}</TableHead>
              {calendar.days.map((day) => (
                <TableHead key={day} className="min-w-20 text-center font-medium text-ink-3">{day.slice(5)}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {calendar.rooms.map((room) => (
              <TableRow key={room.id} className="border-t">
                <TableCell className="sticky start-0 z-10 bg-card">
                  <span className="block font-medium">{room.number}</span>
                  <span className="block text-ink-3">{room.roomType.code ?? room.roomType.name} · {t(`housekeeping.${room.housekeeping}`)}</span>
                </TableCell>
                {calendar.days.map((day) => {
                  const cell = room.cells.find((entry) => entry.night === day);
                  const out = room.outOfOrderNights.includes(day);
                  if (cell) {
                    return (
                      <TableCell key={day}>
                        <button
                          type="button"
                          title={`${cell.number} · ${cell.name} · ${cell.arrival} → ${cell.departure}`}
                          className={`w-full truncate rounded-control px-1 py-1 text-start ${cell.status === "hold" ? "bg-status-warning-soft text-status-warning-ink" : "bg-status-info-soft text-status-info-ink"} ${cell.assigned ? "" : "border border-dashed border-status-info-line"}`}
                          onClick={() => onOpen(cell.reservationId)}
                        >
                          {cell.night === cell.arrival || day === calendar.days[0] ? cell.name : "·"}
                        </button>
                      </TableCell>
                    );
                  }
                  return <TableCell key={day} className={`px-0.5 py-0.5 ${out ? "bg-status-danger-soft" : ""}`} title={out ? t("outOfOrder") : undefined} />;
                })}
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      ) : null}
      <p className="text-small text-ink-3">{t("legend")}</p>
    </section>
  );
}
