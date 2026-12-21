"use client";

import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { parsePosIntent } from "@/lib/pos/pos-deep-link";
import type { HotelCan } from "@/lib/hotel/hotel-sections";
import { cn } from "@/lib/utils";

/**
 * D-820 (posify port): the hotel's till works its rooms or the counter. The room map is the same component as Hotel → Room
 * map; only a hotel's till fetches it. The workspace (components/pos/pos-workspace.tsx) holds which one shows; this file
 * keeps the switch, the start rule and the map's frame out of it.
 */
const RoomMap = dynamic(() => import("./room-map").then((module) => module.RoomMap), {
  ssr: false,
  loading: () => <div className="m-3 min-h-80 flex-1 animate-pulse rounded-card bg-muted motion-reduce:animate-none" aria-busy="true" />,
});

/**
 * Where a hotel's till opens: on its rooms, unless the address asks the counter for something (held sales, a sale sold
 * again, an appointment's or a lab order's cart) or the till starts without a connection (the counter sells offline, the
 * rooms are the server's).
 */
export function roomsAtStart(offline: boolean): boolean {
  if (offline || (typeof navigator !== "undefined" && navigator.onLine === false)) return false;
  const { search } = window.location;
  const params = new URLSearchParams(search);
  return !params.has("appointment") && !params.has("lab") && parsePosIntent(search) === null;
}

/** The Rooms | Counter switch, at the start of the till's top row (the restaurant's switch's look). */
export function TillRoomsSwitch({ rooms, onRooms, disabled = false }: { rooms: boolean; onRooms: (rooms: boolean) => void; disabled?: boolean }) {
  const t = useTranslations("hotel.roomMap.modes");
  const tc = useTranslations("restaurant.till.modes");
  return (
    <div role="tablist" aria-label={t("label")} className="inline-flex h-10 shrink-0 items-center gap-1 rounded-full bg-muted p-1" data-till-modes="">
      {([true, false] as const).map((option) => {
        const chosen = option === rooms;
        return (
          <button
            key={String(option)}
            type="button"
            role="tab"
            aria-selected={chosen}
            disabled={disabled && !chosen}
            onClick={() => (chosen ? undefined : onRooms(option))}
            className={cn(
              "inline-flex h-full min-w-11 touch-manipulation items-center justify-center rounded-full px-4 text-small font-semibold outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring-soft disabled:cursor-not-allowed disabled:text-disabled",
              chosen ? "bg-foreground text-background" : "text-ink-2 hover:text-foreground",
            )}
            data-till-mode={option ? "rooms" : "counter"}
          >
            {option ? t("rooms") : tc("counter")}
          </button>
        );
      })}
    </div>
  );
}

/** The till's rooms: the map of the register's branch; a room's charge goes to the counter, the floors to the top row. */
export function TillRooms({ branchId, can, onCounter, floorsSlot }: { branchId: string; can: HotelCan; onCounter: () => void; floorsSlot: HTMLElement | null }) {
  return <RoomMap key={branchId} branchId={branchId} can={can} onCounter={onCounter} floorsSlot={floorsSlot} className="flex-1 p-3 md:p-4" />;
}
