"use client";

import type { CSSProperties } from "react";
import { SprayCan } from "@/components/icons/i/spray-can";
import type { Roving } from "@/components/layout-plan/use-roving";
import { Button } from "@/components/ui/button";
import { bookingOfRoom, ROOM_STATE_LOOK, type RoomMapRoom } from "@/lib/hotel/room-map-view";
import { TABLE_STATE_CLASSES } from "@/lib/status-registry";
import { cn } from "@/lib/utils";
import { RoomTileCover } from "../pictures/room-tile-cover";
import { useRoomWords } from "./room-words";

/** The px of a tile that are not lines: its edge and padding, then the number's own line. */
const FRAME = 20;
const NUMBER_LINE = 26;
const LINE = 17;

/** A room's fill, ink and edge: the state's own colour; out of order is hatched, as a blocked table is. */
export function roomTone(room: Pick<RoomMapRoom, "state">): string {
  const classes = TABLE_STATE_CLASSES[ROOM_STATE_LOOK[room.state].colour];
  return room.state === "out_of_order" ? "bg-hatch border-border-strong text-foreground" : cn(classes.fill, classes.ink, classes.edge);
}

/**
 * D-820: a room on the map, drawn at its real size (`width` × `height` px, never scaled, so its words stay sharp and at their own
 * size). The number is the biggest word; the state is the fill, its icon and its word. Between them as many lines as the tile is high
 * enough for: the guest, what happens today, what is unpaid.
 */
export function RoomTile({ room, today, selected, faded, onTap, rove, width, height, style }: { room: RoomMapRoom; today: string; selected: boolean; faded: boolean; onTap: () => void; rove: ReturnType<Roving["item"]>; width: number; height: number; style?: CSSProperties }) {
  const words = useRoomWords(today);
  const Icon = ROOM_STATE_LOOK[room.state].icon;
  const narrow = width < 150;
  const cover = room.imageUrls?.[0];
  const amount = words.unpaid(room);
  const spare = Math.max(0, Math.floor((height - FRAME - NUMBER_LINE) / LINE) - 1);
  const lines = [
    { key: "guest", text: bookingOfRoom(room)?.guest ?? null, strong: true },
    { key: "movement", text: words.movement(room) },
    { key: "unpaid", text: amount === null ? null : narrow ? amount : words.t("facts.toPay", { amount }) },
  ].filter((line) => line.text !== null);
  return (
    <Button
      type="button"
      variant={null}
      size={null}
      {...rove}
      inert={faded}
      aria-pressed={selected}
      aria-label={words.inFull(room)}
      onClick={onTap}
      style={{ ...style, width, height }}
      className={cn(
        "absolute flex touch-manipulation select-none flex-col items-stretch justify-start gap-0 overflow-hidden whitespace-normal rounded-2xl border-2 px-2 py-2 text-start font-normal outline-none transition-shadow duration-(--motion-fast) ease-standard hover:shadow-e2 focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-reduce:transition-none",
        roomTone(room),
        selected ? "ring-[3px] ring-foreground" : "",
        faded ? "opacity-30" : "",
      )}
      data-room-tile={room.id}
      data-room-state={room.state}
    >
      <span className="flex w-full items-baseline justify-between gap-2">
        <span className="shrink-0 text-xl font-bold leading-[26px] tabular-nums">{room.number}</span>
        <span className="min-w-0 truncate text-caption" title={room.roomType.name}>{narrow && room.roomType.code ? room.roomType.code : room.roomType.name}</span>
      </span>
      {lines.slice(0, spare).map((line, index) => (
        <span key={line.key} className={cn("w-full truncate text-caption leading-[17px]", line.strong ? "font-semibold" : "tabular-nums", cover && index > 0 ? "pe-10" : "")} title={line.text ?? undefined}>
          {line.text}
        </span>
      ))}
      <span className={cn("mt-auto flex w-full items-center justify-between gap-1 text-caption font-semibold leading-[17px]", cover ? "pe-10" : "")}>
        <span className="inline-flex min-w-0 items-center gap-1">
          <Icon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">{words.state(room)}</span>
        </span>
        {room.housekeeping === "dirty" && room.state !== "dirty" ? (
          <span className="inline-flex shrink-0" title={words.t("facts.notCleaned")}>
            <SprayCan aria-hidden className="size-3.5" />
          </span>
        ) : null}
      </span>
      {cover ? <RoomTileCover key={cover} url={cover} className="absolute end-1.5 bottom-1.5" /> : null}
    </Button>
  );
}

/** A room as a row of the phone's list: the same words as its tile. */
export function RoomRow({ room, today, onTap }: { room: RoomMapRoom; today: string; onTap: () => void }) {
  const words = useRoomWords(today);
  const Icon = ROOM_STATE_LOOK[room.state].icon;
  const amount = words.unpaid(room);
  const second = [bookingOfRoom(room)?.guest, words.movement(room), amount ? words.t("facts.toPay", { amount }) : null].filter(Boolean).join(" · ");
  return (
    <Button type="button" variant={null} size={null} aria-label={words.inFull(room)} onClick={onTap} className="flex min-h-14 w-full touch-manipulation items-center justify-start gap-3 whitespace-normal px-3 py-2 text-start font-normal outline-none hover:bg-subtle focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring" data-room-row={room.id}>
      <span className={cn("inline-flex h-10 min-w-14 shrink-0 items-center justify-center rounded-xl border-2 px-2 text-body font-bold tabular-nums", roomTone(room))}>{room.number}</span>
      {room.imageUrls?.[0] ? <RoomTileCover key={room.imageUrls[0]} url={room.imageUrls[0]} className="h-10 w-[52px] rounded-lg" /> : null}
      <span className="min-w-0 flex-1">
        <span className="block text-small font-medium text-foreground">{room.roomType.name}</span>
        {second ? <span className="block text-caption text-ink-2">{second}</span> : null}
      </span>
      <span className="inline-flex shrink-0 items-center gap-1.5 text-caption font-semibold text-foreground">
        <Icon aria-hidden className="size-4" />
        {words.state(room)}
      </span>
    </Button>
  );
}
