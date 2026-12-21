"use client";

import { Button } from "@/components/ui/button";
import { bookingOfRoom, ROOM_STATE_LOOK, type RoomMapRoom, type RoomState } from "@/lib/hotel/room-map-view";
import { cn } from "@/lib/utils";
import { roomTone } from "./room-tile";
import { useRoomWords } from "./room-words";

/** The work of the day, in the order the desk does it. */
const WORK = ["due_out", "dirty", "booked"] as const satisfies readonly RoomState[];

/** D-820: the side column while no room is chosen (from 1280): the rooms that need the desk today, on every floor; one tap opens the room. */
export function RoomsToday({ rooms, today, onTap }: { rooms: readonly RoomMapRoom[]; today: string; onTap: (room: RoomMapRoom) => void }) {
  const words = useRoomWords(today);
  const groups = WORK.map((state) => ({ state, rooms: rooms.filter((room) => room.state === state) })).filter((group) => group.rooms.length > 0);
  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-y-auto rounded-panel bg-card p-4 shadow-card" aria-labelledby="rooms-today-title" data-rooms-today="">
      <h2 id="rooms-today-title" className="text-title-2 text-foreground">{words.t("today.title")}</h2>
      <p className="text-small text-ink-2">{groups.length ? words.t("today.text") : words.t("today.nothing")}</p>
      {groups.map((group) => {
        const Icon = ROOM_STATE_LOOK[group.state].icon;
        return (
          <div key={group.state} className="mt-4">
            <h3 className="flex items-center gap-1.5 text-small font-semibold text-foreground">
              <Icon aria-hidden className="size-4" />
              {words.state(group)} <span className="tabular-nums text-ink-2">{group.rooms.length}</span>
            </h3>
            <ul className="mt-1">
              {group.rooms.map((room) => (
                <li key={room.id}>
                  <Button type="button" variant={null} size={null} aria-label={words.inFull(room)} onClick={() => onTap(room)} className="flex min-h-11 w-full items-center justify-start gap-3 whitespace-normal rounded-control px-1 py-1 text-start font-normal outline-none hover:bg-subtle focus-visible:ring-[3px] focus-visible:ring-ring">
                    <span className={cn("inline-flex h-8 min-w-12 shrink-0 items-center justify-center rounded-lg border-2 px-1.5 text-small font-bold tabular-nums", roomTone(room))}>{room.number}</span>
                    <span className="min-w-0 flex-1 break-words text-small text-foreground">{bookingOfRoom(room)?.guest ?? room.roomType.name}</span>
                    {words.unpaid(room) ? <span className="shrink-0 text-small tabular-nums text-ink-2">{words.unpaid(room)}</span> : null}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
