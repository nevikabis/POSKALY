"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { describeApiError } from "@/lib/api/client";
import { EmptyState } from "@/components/common/empty-state";
import { RecordGroup } from "@/components/common/record-list";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { useDayLabel } from "@/components/common/use-day-label";
import { toast } from "@/components/ui/toast-notification";
import { WarningBanner } from "@/components/ui/warning-banner";
import { addDays, hGet, num, todayDay, type Availability, type Deposit, type FolioListRow, type FrontDeskBoard, type Room } from "@/lib/hotel/hotel-api";
import type { HotelCan } from "@/lib/hotel/hotel-sections";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import type { NightAuditStatus } from "./minibar-view";

/**
 * BT hotel test fixes (D-796): the hotel today at a glance (`/hotel/dashboard`, the bare `/hotel` opens it): rooms by state
 * (occupied, vacant, dirty, out of order) and the occupancy, the day's arrivals, departures and in-house guests (each opens
 * its stay), the open folios' balance and the deposits held. It reads what the other tabs read (rooms, the front desk's
 * board, folios, deposits); nothing new is stored.
 *
 * HC lane D (D-813, HC-13, Q7): the night audit's standing: the last night audited, and a warning when it is behind (nights the
 * server missed: the next hourly run or the desk's "Run night audit" catches them up in order), when runs wait for a retry or
 * bookings wait in review (each sends the desk to the front desk's night audit).
 */
export function DashboardSection({ branchId, can, changed, onOpenStay }: { branchId: string; can: HotelCan; changed: number; onOpenStay: (id: string) => void }) {
  const t = useTranslations("hotel.dashboard");
  const [rooms, setRooms] = useState<Room[] | null>(null);
  const [board, setBoard] = useState<FrontDeskBoard | null>(null);
  const [folios, setFolios] = useState<FolioListRow[]>([]);
  const [held, setHeld] = useState(0);
  // HC lane C (D-812, L-08): a room vacant now (its guest left today) is not always free tonight: tonight's free rooms, apart.
  const [freeTonight, setFreeTonight] = useState<number | null>(null);
  const tl = useTranslations("hotel.today");
  const money = useCurrencyFormatter();
  const [audit, setAudit] = useState<NightAuditStatus | null>(null);

  const load = useCallback(async () => {
    if (!branchId) return;
    try {
      setRooms((await hGet<{ rooms: Room[] }>("/rooms", { locationId: branchId })).rooms);
      const desk = can.frontDesk || can.folio || can.deposits || can.reserve || can.setup;
      const deskBoard = desk ? await hGet<FrontDeskBoard>("/front-desk", { locationId: branchId }).catch(() => null) : null;
      setBoard(deskBoard);
      setAudit(desk ? await hGet<NightAuditStatus>("/night-audits/status").catch(() => null) : null);
      setFolios(await hGet<{ folios: FolioListRow[] }>("/folios", { locationId: branchId }).then((answer) => answer.folios).catch(() => []));
      const deposits = await hGet<{ deposits: Deposit[] }>("/deposits", { locationId: branchId }).catch(() => ({ deposits: [] as Deposit[] }));
      setHeld(deposits.deposits.filter((entry) => entry.status === "held").reduce((sum, entry) => sum + num(entry.heldAmount), 0));
      // Hotel port T2: tonight is the shop's today (the board's day, the server's clock), not the browser's.
      const today = deskBoard?.day ?? todayDay();
      const tonight = await hGet<Availability>("/availability", { locationId: branchId, arrival: today, departure: addDays(today, 1), adults: 1, children: 0 }).catch(() => null);
      setFreeTonight(tonight ? tonight.types.reduce((sum, type) => sum + type.free, 0) : null);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [branchId, can, t]);
  useEffect(() => void load(), [load, changed]);

  if (!rooms) return null;
  const total = rooms.length;
  const occupied = rooms.filter((room) => room.occupancy === "occupied").length;
  const outOfOrder = rooms.filter((room) => room.outOfOrder).length;
  const dirty = rooms.filter((room) => room.housekeeping === "dirty").length;
  const vacantReady = rooms.filter((room) => room.occupancy === "vacant" && !room.outOfOrder && room.housekeeping !== "dirty").length;
  const sellable = total - outOfOrder;
  const occupancy = sellable > 0 ? Math.round((occupied / sellable) * 1000) / 10 : 0;
  const openBalance = folios.filter((folio) => folio.status !== "closed").reduce((sum, folio) => sum + num(folio.balance), 0);

  const list = (title: string, rows: FrontDeskBoard["arrivals"], testId: string) => (
    <div data-testid={testId}>
      <RecordGroup as="h3" count={rows.length}>{title}</RecordGroup>
      {rows.length > 0 ? (
        <ul className="divide-y divide-border text-small">
          {rows.map((row) => (
            <li key={row.id}>
              <button type="button" className="w-full px-3 py-2 text-start hover:bg-subtle" onClick={() => onOpenStay(row.id)}>
                <span className="font-medium">{row.number}</span> · {row.booker.name}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-3 py-3 text-small text-ink-3">{t("none")}</p>
      )}
    </div>
  );
  const dayIsQuiet = board !== null && board.arrivals.length + board.departures.length + board.inHouse.length === 0;

  return (
    <section className="space-y-6" data-testid="hotel-dashboard">
      <StatStrip data-testid="hotel-dash-figures" className="max-sm:[&_.text-figure-m]:text-title-3">
        <StatStripCell label={t("occupancy")} value={t("percent", { percent: occupancy })} hint={t("occupiedHint", { occupied, total })} />
        <StatStripCell label={tl("vacantNow")} value={vacantReady} hint={freeTonight !== null ? t("freeTonightHint", { count: freeTonight }) : undefined} />
        <StatStripCell label={t("dirty")} value={dirty} hint={t("outOfOrderHint", { count: outOfOrder })} />
        <StatStripCell label={t("openFolios")} value={money(openBalance)} hint={t("depositsHeld", { amount: money(held) })} />
      </StatStrip>
      {freeTonight !== null && freeTonight < vacantReady ? <p className="text-small text-ink-3" data-testid="hotel-dash-tonight-note">{tl("tonightNote", { vacant: vacantReady, free: freeTonight })}</p> : null}
      {audit ? <NightAuditStanding audit={audit} /> : null}
      {board ? (
        dayIsQuiet ? (
          <EmptyState kind="empty" variant="inline" title={t("quietDay")} />
        ) : (
          <div className="grid divide-y divide-border overflow-hidden rounded-card border border-border bg-card shadow-card md:grid-cols-3 md:divide-x md:divide-y-0">
            {list(t("arrivals"), board.arrivals, "hotel-dash-arrivals")}
            {list(t("departures"), board.departures, "hotel-dash-departures")}
            {list(t("inHouse"), board.inHouse, "hotel-dash-inhouse")}
          </div>
        )
      ) : null}
    </section>
  );
}

/** HC lane D (D-813, HC-13): the last night audit and what waits (behind, failures to retry, bookings in review). */
function NightAuditStanding({ audit }: { audit: NightAuditStatus }) {
  const d = useTranslations("hotelDaily.today");
  const s = useTranslations("hotelDaily.scheduler");
  const dayLabel = useDayLabel();
  const warn = audit.behind > 0 || audit.failedRuns > 0 || audit.openReviews > 0 || Boolean(audit.scheduler?.stale);
  const lines = (
    <>
      <p className="font-medium">{audit.lastNight ? d("lastAudit", { night: dayLabel(audit.lastNight) }) : d("noAudit")}</p>
      {audit.behind > 0 ? <p>{d("behind", { count: audit.behind, due: dayLabel(audit.dueNight) })}</p> : null}
      {audit.failedRuns > 0 ? <p>{d("failedRuns", { count: audit.failedRuns })}</p> : null}
      {audit.openReviews > 0 ? <p>{d("openReviews", { count: audit.openReviews })}</p> : null}
      {/* Hotel port T2 (B7): no outside cron calls the scheduled jobs, so the night audit only runs from the desk. */}
      {audit.scheduler?.stale ? <p data-testid="hotel-dash-scheduler-off">{audit.scheduler.lastRunAt ? s("offSince", { at: audit.scheduler.lastRunAt.slice(0, 16).replace("T", " ") }) : s("off")}</p> : null}
      <p>{warn ? d("goToDesk") : d("upToDate")}</p>
    </>
  );
  return warn ? (
    <WarningBanner data-testid="hotel-dash-night-audit">{lines}</WarningBanner>
  ) : (
    <div className="space-y-0.5 text-small text-ink-3" data-testid="hotel-dash-night-audit">{lines}</div>
  );
}
