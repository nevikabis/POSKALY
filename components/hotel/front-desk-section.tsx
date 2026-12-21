"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordGroup, RecordLead, RecordList, RecordLoading, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { IconButton } from "@/components/ui/icon-button";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { addDays, hGet, hPost, todayDay, type DeskRow, type FrontDeskBoard } from "@/lib/hotel/hotel-api";
import type { HotelCan } from "@/lib/hotel/hotel-sections";
import { cn } from "@/lib/utils";
import { statusVariant } from "./reservations-section";
import { DayUsePanel, NightAuditPanel } from "./front-office-panels";

/**
 * BT H2 Hotel (D-784): the front desk of a branch for a day: who arrives (ready when every room is assigned), who leaves, who is
 * in the house. A row opens the stay (check-in, deposit, room move, check-out, its folios). The night audit posts every in-house
 * stay's slept nights to its folios.
 */
export function FrontDeskSection({ branchId, can, changed, onOpenStay }: { branchId: string; can: HotelCan; changed: number; onOpenStay: (id: string) => void }) {
  const t = useTranslations("hotel.frontDesk");
  const tp = useTranslations("hotelPort.frontDesk");
  // BT hotel test fixes (D-796): no day picked yet means the shop's today (the server's clock, not the browser's).
  const [picked, setPicked] = useState<string | null>(null);
  const [board, setBoard] = useState<FrontDeskBoard | null>(null);
  const [busy, setBusy] = useState(false);
  // HC lane C (D-812, L-05): a day use has no room night, so the board names its room from the day's day uses.
  const [dayUseRooms, setDayUseRooms] = useState<Map<string, string>>(new Map());

  const load = useCallback(async () => {
    if (!branchId) return;
    try {
      const read = await hGet<FrontDeskBoard>("/front-desk", { locationId: branchId, day: picked ?? undefined });
      setBoard(read);
      const uses = await hGet<{ dayUses: Array<{ id: string; roomNumber: string }> }>("/day-uses", { locationId: branchId, day: read.day }).catch(() => ({ dayUses: [] }));
      setDayUseRooms(new Map(uses.dayUses.map((use) => [use.id, use.roomNumber])));
    } catch (error) {
      setBoard(null);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [branchId, picked, t]);
  const day = picked ?? board?.day ?? todayDay();
  useEffect(() => void load(), [load, changed]);

  const audit = async () => {
    setBusy(true);
    try {
      const answer = await hPost<{ stays: number; posted: number }>("/front-desk/night-audit", { locationId: branchId });
      toast.success(t("audited", { stays: answer.stays, posted: answer.posted }));
      void load();
    } catch (error) {
      toast.error(describeApiError(error, t("auditFailed")));
    } finally {
      setBusy(false);
    }
  };

  const columns: RecordColumn[] = [
    { key: "guest", head: t("heads.guest"), width: "minmax(0,1fr)" },
    { key: "rooms", head: t("heads.rooms"), width: "minmax(0,16rem)" },
    { key: "stay", head: t("heads.stay"), width: "minmax(0,12rem)" },
    { key: "status", head: t("heads.status"), width: "10rem" },
  ];

  const group = (key: "arrivals" | "departures" | "inHouse", rows: DeskRow[]) => (
    <div data-testid={`hotel-desk-${key}`}>
      <RecordGroup count={rows.length} as="h3">{t(`groups.${key}`)}</RecordGroup>
      {rows.length === 0 ? <p className="border-b border-border px-3 py-3 text-small text-ink-3 last:border-b-0">{t("none")}</p> : null}
      <RecordRows>
        {rows.map((row) => {
          const roomWords = row.rooms.map((room) => (room.room ? t("room", { number: room.room.number }) : dayUseRooms.has(row.id) ? t("room", { number: dayUseRooms.get(row.id)! }) : t("notAssigned", { type: room.roomType }))).join(" · ");
          const stayWords = t("stay", { arrival: row.arrival, departure: row.departure });
          return (
            <li key={row.id}>
              <button type="button" className={cn(RECORD_ROW, "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset")} onClick={() => onOpenStay(row.id)}>
                <RecordLead>
                  <span className="block truncate">
                    <span className="text-body font-semibold text-ink">{row.booker.name}</span>
                    <span className="text-ink-3"> · {row.number}</span>
                  </span>
                  <RecordFold className="text-caption">{roomWords} · {stayWords}</RecordFold>
                </RecordLead>
                <RecordCell className="text-ink-2">{roomWords}</RecordCell>
                <RecordCell className="text-ink-2">{stayWords}</RecordCell>
                <RecordEnd className="@3xl/records:justify-start @3xl/records:border-e @3xl/records:border-border">
                  <span className="flex flex-wrap items-center gap-1.5">
                    {/* Hotel port T2 (B11): a booking that should have arrived on an earlier day and has not checked in. */}
                    {key === "arrivals" && row.status === "confirmed" && row.arrival < day ? <Badge variant="warning" data-testid="hotel-desk-late">{tp("late")}</Badge> : null}
                    <Badge variant={statusVariant(row.status)}>{t(`statuses.${row.status}`)}</Badge>
                    {key === "arrivals" && row.status !== "in_house" && !row.ready && !dayUseRooms.has(row.id) ? <Badge variant="warning">{t("assignFirst")}</Badge> : null}
                  </span>
                </RecordEnd>
              </button>
            </li>
          );
        })}
      </RecordRows>
    </div>
  );

  return (
    <section className="space-y-4" data-testid="hotel-front-desk">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("day")}>
        <IconButton variant="secondary" label={t("previousDay")} onClick={() => setPicked(addDays(day, -1))}><ChevronLeft className="rtl:rotate-180" aria-hidden /></IconButton>
        <DateField className="w-44" value={day} onChange={(value) => setPicked(value || null)} />
        <IconButton variant="secondary" label={t("nextDay")} onClick={() => setPicked(addDays(day, 1))}><ChevronRight className="rtl:rotate-180" aria-hidden /></IconButton>
        {/* No day picked is the shop's today (D-796), so Today clears the pick rather than using the browser's date. */}
        {picked !== null ? <Button variant="quiet" onClick={() => setPicked(null)}>{t("today")}</Button> : null}
        {can.frontDesk || can.folio ? (
          <Button variant="secondary" className="sm:ms-auto" disabled={busy || !branchId} onClick={() => void audit()}>
            {t("nightAudit")}
          </Button>
        ) : null}
      </div>
      <RecordList columns={columns} aria-busy={!board}>
        {board ? (
          <>
            {group("arrivals", board.arrivals)}
            {group("departures", board.departures)}
            {group("inHouse", board.inHouse)}
          </>
        ) : <RecordLoading rows={6} face />}
      </RecordList>
      {/* BT H6 (D-790): the day-use stays of the day and the night audit runs. */}
      <div className="grid gap-4 lg:grid-cols-2">
        <DayUsePanel branchId={branchId} day={day} can={can} onChanged={() => void load()} />
        <NightAuditPanel can={can} onChanged={() => void load()} />
      </div>
    </section>
  );
}
