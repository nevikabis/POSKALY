"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { EmptyState } from "@/components/common/empty-state";
import { BedDouble } from "@/components/icons/filled/bed-double";
import { Pencil } from "@/components/icons/i/pencil";
import Link from "@/components/language/link";
import { PlanViewport, SCROLL_MARGIN } from "@/components/layout-plan/plan-viewport";
import { useRoving } from "@/components/layout-plan/use-roving";
import { TableStatusChip } from "@/components/restaurant/table-status-chip";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { useMedia } from "@/hooks/use-media";
import { describeApiError } from "@/lib/api/client";
import { hPost } from "@/lib/hotel/hotel-api";
import type { HotelCan } from "@/lib/hotel/hotel-sections";
import { ROOM_STATE_LOOK, ROOM_STATES, type RoomAction, type RoomMapRoom, type RoomState } from "@/lib/hotel/room-map-view";
import { floorPlanOf, floorScale, ROOM_UNIT, stackedPlanOf } from "@/lib/hotel/room-plan";
import { cn } from "@/lib/utils";
import { FolioDialog } from "../folio-dialog";
import { ReservationDialog } from "../reservation-dialog";
import { StayDialog } from "../stay-dialog";
import { RoomPanel } from "./room-panel";
import { RoomRow, RoomTile } from "./room-tile";
import { useFloorName, useRoomWords } from "./room-words";
import { RoomsToday } from "./rooms-today";
import { useRoomMap } from "./use-room-map";

/** Half the space between two rooms that touch on the grid, in px. */
const INSET = 3;

/** The tab that shows every floor (no floor's key: those are its building and name). */
const ALL_FLOORS = "*all";

type Opened = { kind: "booking"; id: string } | { kind: "stay"; id: string; startAt?: "checkOut" } | { kind: "folio"; id: string; startAt?: "charge" };

/**
 * D-820 (POS-097): the hotel's rooms by floor, as they stand now: the floors, the legend that is also the filter (a state and how many
 * rooms of the hotel are in it), the plan, and the chosen room's panel with what can be done. The one component of Hotel → Room map and
 * of the hotel's till (`onCounter`: the till's Counter, where a sale is charged to the room; `floorsSlot`: the till's top row, which
 * takes the floors). Under 640 the rooms are a list, floor by floor. The booking, stay and bill are the hotel's own dialogs.
 */
export function RoomMap({ branchId, can, onCounter, floorsSlot, className }: { branchId: string; can: HotelCan; onCounter?: () => void; floorsSlot?: HTMLElement | null; className?: string }) {
  const { map, error, refresh } = useRoomMap(branchId);
  const words = useRoomWords(map?.today ?? "");
  const { t } = words;
  const floorName = useFloorName();
  const [floorKey, setFloorKey] = useState<string | null>(null);
  const [filter, setFilter] = useState<RoomState | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [busy, setBusy] = useState<RoomAction | null>(null);
  const planned = useMedia("(min-width: 640px)", true);
  const docked = useMedia("(min-width: 1024px)", true);
  const wide = useMedia("(min-width: 1280px)", true);

  const rooms = map?.rooms ?? [];
  const floors = map?.floors ?? [];
  const today = map?.today ?? "";
  const matches = (room: RoomMapRoom) => filter === null || room.state === filter;
  // POS-097: a hotel of a few floors opens on all of them, one under the other; a floor's tab shows that floor alone, larger.
  const together = floors.length > 1 && (floorKey === ALL_FLOORS || (floorKey === null && floors.length <= 4));
  const floor = together ? undefined : (floors.find((entry) => entry.key === floorKey) ?? floors[0]);
  const onFloor = together ? rooms : rooms.filter((room) => room.floorKey === floor?.key);
  const plan = stackedPlanOf(together ? floors.map((entry) => ({ key: entry.key, rooms: rooms.filter((room) => room.floorKey === entry.key) })) : [], onCounter && wide ? 1.35 : 1);
  if (!together) Object.assign(plan, floorPlanOf(onFloor));
  const scale = floorScale(plan.rooms.map((entry) => entry.place));
  const rove = useRoving(plan.rooms.filter(({ room }) => matches(room)).map(({ room }) => room.id));
  const selected = rooms.find((room) => room.id === selectedId) ?? null;

  const choose = (room: RoomMapRoom) => {
    if (!together) setFloorKey(room.floorKey);
    setSelectedId(room.id);
  };
  const changeFilter = (state: RoomState | null) => {
    setFilter(state);
    // The floor shown has no such room: go to the first that has one.
    if (state !== null && !onFloor.some((room) => room.state === state)) setFloorKey(rooms.find((room) => room.state === state)?.floorKey ?? floorKey);
  };

  /** A change of the room itself, by one call; the map is read again whether it worked or not (a refusal means it moved on). */
  const run = async (action: RoomAction, work: () => Promise<unknown>, done: string) => {
    setBusy(action);
    try {
      await work();
      toast.success(done);
    } catch (failure) {
      toast.error(describeApiError(failure, t("actionFailed")));
    }
    await refresh();
    setBusy(null);
  };
  const act = (action: Exclude<RoomAction, "book">, room: RoomMapRoom) => {
    const { stay, arrival } = room;
    switch (action) {
      case "markClean":
        return void run(action, () => hPost(`/rooms/${room.id}/state`, { housekeeping: "clean" }), t("done.clean", { room: room.number }));
      case "backInService":
        return void run(action, () => hPost(`/rooms/${room.id}/state`, { outOfOrder: false }), t("done.backInService", { room: room.number }));
      case "checkIn":
        if (arrival?.stayKind === "day_use") return void run(action, () => hPost(`/day-uses/${arrival.reservationId}/check-in`, { version: arrival.version }), t("done.checkedIn", { room: room.number, name: arrival.guest }));
        return arrival ? setOpened({ kind: "stay", id: arrival.reservationId }) : undefined;
      case "checkOut":
        if (stay?.stayKind === "day_use") return void run(action, () => hPost(`/day-uses/${stay.reservationId}/check-out`, { version: stay.version }), t("done.checkedOut", { room: room.number, name: stay.guest }));
        return stay ? setOpened({ kind: "stay", id: stay.reservationId, startAt: "checkOut" }) : undefined;
      case "openStay":
        return stay ? setOpened({ kind: "stay", id: stay.reservationId }) : undefined;
      case "openBooking": {
        const booking = stay ?? arrival;
        return booking ? setOpened({ kind: "booking", id: booking.reservationId }) : undefined;
      }
      case "openBill":
        return stay?.folio ? setOpened({ kind: "folio", id: stay.folio.id }) : undefined;
      case "addCharge":
        return stay?.folio ? setOpened({ kind: "folio", id: stay.folio.id, startAt: "charge" }) : undefined;
      case "chargeFromTill":
        return onCounter?.();
    }
  };

  if (!branchId) return <EmptyState kind="empty" icon={<BedDouble />} title={t("empty.noBranch")} />;
  if (!map) {
    return error ? (
      <div className={cn("flex min-h-80 items-center justify-center", className)}>
        <EmptyState kind="error" title={t("loadFailed")} description={describeApiError(error, "")} onRetry={() => void refresh()} retryLabel={t("retry")} />
      </div>
    ) : (
      <div className={cn("grid min-h-80 grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] content-start gap-2", className)} aria-busy="true" aria-label={t("loading")}>
        {Array.from({ length: 12 }, (_, index) => <div key={index} className="h-28 rounded-2xl bg-muted" />)}
      </div>
    );
  }
  if (!rooms.length) {
    return (
      <div className={cn("flex min-h-80 items-center justify-center", className)}>
        <EmptyState kind="empty" icon={<BedDouble />} title={t("empty.title")} description={t("empty.text")} />
      </div>
    );
  }

  const floorTabs =
    planned && floors.length > 1 ? (
      <Tabs value={together ? ALL_FLOORS : floor?.key} onValueChange={setFloorKey} className="min-w-0 gap-0">
        <TabsList className="h-12 justify-start overflow-x-auto scrollbar-hide" aria-label={t("floors.label")}>
          <TabsTrigger value={ALL_FLOORS} className="flex-none px-4 text-body" aria-controls={undefined} count={rooms.filter(matches).length}>
            {t("floors.all")}
          </TabsTrigger>
          {floors.map((entry) => (
            <TabsTrigger key={entry.key} value={entry.key} className="flex-none px-4 text-body" aria-controls={undefined} count={rooms.filter((room) => room.floorKey === entry.key && matches(room)).length}>
              {floorName(entry)}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    ) : null;
  const panel = selected ? (
    <RoomPanel key={selected.id} room={selected} today={today} branchId={branchId} can={can} atTill={onCounter !== undefined} busy={busy} onAction={act} onBooked={() => void refresh()} onOpenStay={(id) => setOpened({ kind: "stay", id })} onClose={() => setSelectedId(null)} sheet={!docked} />
  ) : null;

  return (
    <div className={cn("flex min-h-0 flex-col gap-3", className)} data-room-map="">
      {floorsSlot && floorTabs ? createPortal(floorTabs, floorsSlot) : floorTabs}
      <div className="flex shrink-0 items-center gap-2">
        <div role="group" aria-label={t("filter.label")} className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto scrollbar-hide" data-room-legend="">
          <TableStatusChip size="sm" state="all" word={t("filter.all")} count={rooms.length} on={filter === null} onClick={() => changeFilter(null)} />
          {ROOM_STATES.map((state) => (
            <TableStatusChip key={state} size="sm" state={ROOM_STATE_LOOK[state].colour} icon={ROOM_STATE_LOOK[state].icon} word={t(`states.${state}`)} wordWhenEmpty count={rooms.filter((room) => room.state === state).length} on={filter === state} onClick={() => changeFilter(filter === state ? null : state)} data-room-filter={state} />
          ))}
        </div>
        {/* The layout is the hotel's set-up: not in the till, and not for whoever may only watch. */}
        {can.setup && onCounter === undefined ? (
          <Button asChild variant="secondary" size="sm" className="shrink-0">
            <Link href="/hotel/room-map/layout" data-room-layout-link="">
              <Pencil aria-hidden className="size-4" />
              {t("editLayout")}
            </Link>
          </Button>
        ) : null}
      </div>
      {error ? (
        <div role="status" className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-control border border-status-warning-line bg-status-warning-soft px-3 py-2 text-small text-status-warning-ink">
          {t("stale")}
          <Button type="button" size="sm" variant="secondary" onClick={() => void refresh()}>{t("retry")}</Button>
        </div>
      ) : null}
      {planned ? (
        <div className="flex min-h-0 flex-1 gap-4">
          <section className="flex min-h-0 min-w-0 flex-1 rounded-panel border border-border bg-card" aria-label={floor ? floorName(floor) : t("floors.all")}>
            <PlanViewport
              width={plan.cols * ROOM_UNIT}
              height={plan.rows * ROOM_UNIT}
              minScale={scale.min}
              maxScale={scale.max}
              label={floor ? floorName(floor) : t("floors.label")}
              rove={rove.containerProps}
              chosen={together || selected?.floorKey === floor?.key ? selected?.id : undefined}
              chosenAttribute="data-room-tile"
              className="p-4"
            >
              {(factor) => {
                const unit = ROOM_UNIT * factor;
                return (
                  <>
                    {plan.titles.map(({ key, place }) => {
                      const entry = floors.find((each) => each.key === key);
                      return entry ? <h2 key={key} className="absolute flex items-end pb-1 text-small font-semibold text-foreground" style={{ left: place.x * unit + INSET, top: place.y * unit, width: place.width * unit, height: place.height * unit }}>{floorName(entry)}</h2> : null;
                    })}
                    {plan.corridors.map((band) => (
                      <div key={`${band.x}-${band.y}`} aria-hidden className="absolute flex items-center justify-center overflow-hidden rounded-lg bg-muted text-caption text-ink-2" style={{ left: band.x * unit + INSET, top: band.y * unit + INSET, width: band.width * unit - INSET * 2, height: band.height * unit - INSET * 2 }}>
                        <span className={cn(band.height > band.width ? "[writing-mode:vertical-rl]" : "")}>{Math.min(band.width, band.height) * unit - INSET * 2 >= 18 ? t("corridor") : null}</span>
                      </div>
                    ))}
                    {plan.rooms.map(({ room, place }) => (
                      <RoomTile key={room.id} room={room} today={today} selected={room.id === selectedId} faded={!matches(room)} onTap={() => setSelectedId(room.id === selectedId ? null : room.id)} rove={rove.item(room.id)} width={place.width * unit - INSET * 2} height={place.height * unit - INSET * 2} style={{ left: place.x * unit + INSET, top: place.y * unit + INSET, scrollMargin: SCROLL_MARGIN }} />
                    ))}
                  </>
                );
              }}
            </PlanViewport>
          </section>
          {docked && (panel || wide) ? (
            <aside className="flex min-h-0 w-[352px] shrink-0 flex-col overflow-y-auto" aria-label={t("panel.label")}>
              {panel ? <div className="shrink-0 overflow-hidden rounded-panel bg-card shadow-card">{panel}</div> : <RoomsToday rooms={rooms} today={today} onTap={choose} />}
            </aside>
          ) : null}
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
          {floors.map((entry) => {
            const shown = rooms.filter((room) => room.floorKey === entry.key && matches(room));
            return shown.length ? (
              <section key={entry.key} aria-label={floorName(entry)}>
                <h2 className="mb-1 text-small font-semibold text-foreground">{floorName(entry)}</h2>
                <ul className="divide-y overflow-hidden rounded-panel border border-border bg-card">
                  {shown.map((room) => <li key={room.id}><RoomRow room={room} today={today} onTap={() => choose(room)} /></li>)}
                </ul>
              </section>
            ) : null;
          })}
        </div>
      )}
      {/* One surface at a time: the sheet gives way to a dialog it opened and is back when that closes. It is only hidden behind the window of a room's dates, which fills the form in it. */}
      {!docked && panel && !opened ? (
        <Sheet open onOpenChange={(open) => (open ? undefined : setSelectedId(null))}>
          <SheetContent side="bottom" showCloseButton={false} aria-describedby={undefined} className="max-h-[85dvh] has-data-all-dates:invisible gap-0 overflow-y-auto rounded-t-sheet p-0 duration-(--motion-slow) ease-drawer motion-reduce:animate-none motion-reduce:transition-none">
            <div className="mx-auto w-full max-w-[560px]">{panel}</div>
          </SheetContent>
        </Sheet>
      ) : null}
      {opened?.kind === "booking" ? <ReservationDialog id={opened.id} branchId={branchId} can={can} onClose={() => setOpened(null)} onChanged={() => void refresh()} /> : null}
      {opened?.kind === "stay" ? <StayDialog id={opened.id} can={can} startAt={opened.startAt} onClose={() => setOpened(null)} onChanged={() => void refresh()} onOpenBooking={(id) => setOpened({ kind: "booking", id })} onOpenFolio={(id) => setOpened({ kind: "folio", id })} /> : null}
      {opened?.kind === "folio" ? <FolioDialog id={opened.id} can={can} startAt={opened.startAt} onClose={() => setOpened(null)} onChanged={() => void refresh()} /> : null}
    </div>
  );
}
