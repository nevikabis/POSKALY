"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { SheetTitle } from "@/components/ui/sheet";
import { addDays } from "@/lib/hotel/hotel-api";
import type { HotelCan } from "@/lib/hotel/hotel-sections";
import { bookingOfRoom, ROOM_STATE_LOOK, roomActions, type RoomAction, type RoomMapRoom } from "@/lib/hotel/room-map-view";
import { addMonths, arriveOn, monthOf, monthsBetween, nightsBetween } from "@/lib/hotel/room-nights";
import { cn } from "@/lib/utils";
import { RoomCover } from "../pictures/room-cover";
import { RoomBookingForm, type RoomStay } from "./room-booking-form";
import { RoomNightsStrip, STRIP_NIGHTS } from "./room-nights-strip";
import { roomTone } from "./room-tile";
import { useRoomWords } from "./room-words";
import { useRoomNights } from "./use-room-nights";

const RoomDatesDialog = dynamic(() => import("./room-dates-dialog").then((module) => module.RoomDatesDialog), { ssr: false });

/**
 * D-820: the chosen room: a head in its state's colour (number, type, state), the facts of its stay or booking, then what the member
 * may do with it, the main step first and filled (`roomActions`). A free room shows the booking form itself. `sheet`: drawn in the
 * bottom sheet (under 1024), whose title it carries. POS-134: every room shows its next nights and has a window of all its dates; a
 * free night chosen there is booked here, also in a room that is not free now (the form then takes the place of the room's steps).
 */
export function RoomPanel({ room, today, branchId, can, atTill, busy, onAction, onBooked, onOpenStay, onClose, sheet }: {
  room: RoomMapRoom;
  today: string;
  branchId: string;
  can: HotelCan;
  atTill: boolean;
  /** The action under way on this room. */
  busy: RoomAction | null;
  onAction: (action: Exclude<RoomAction, "book">, room: RoomMapRoom) => void;
  onBooked: () => void;
  onOpenStay: (reservationId: string) => void;
  onClose: () => void;
  sheet: boolean;
}) {
  const words = useRoomWords(today);
  const { t } = words;
  const Icon = ROOM_STATE_LOOK[room.state].icon;
  const Title = sheet ? SheetTitle : "h2";
  const actions = roomActions(room, can, atTill);
  const nights = useRoomNights(branchId, room, today);
  const tonight = { arrival: today, departure: addDays(today, 1) };
  const [stay, setStay] = useState<RoomStay>({ ...tonight, adults: Math.min(2, room.maxAdults), planId: "" });
  const [later, setLater] = useState(false);
  const [allDates, setAllDates] = useState(false);
  const [made, setMade] = useState(0);
  const freeNow = actions.includes("book");
  const booksLater = later && can.reserve && !freeNow;
  const { need } = nights;
  // The strip's months, and those of the days in the form with the one after (the nearest free dates may be there).
  useEffect(() => need([...monthsBetween(today, addDays(today, STRIP_NIGHTS - 1)), ...monthsBetween(stay.arrival, stay.departure), addMonths(monthOf(stay.departure), 1)]), [need, today, stay.arrival, stay.departure]);
  const choose = (dates: { arrival: string; departure: string } | null) => {
    if (!dates) return;
    setStay((all) => ({ ...all, ...dates }));
    setLater(true);
  };
  // A booking made for later leaves the room as it is now: the form begins again, its nights are read again.
  const booked = () => {
    setStay((all) => ({ ...all, ...tonight }));
    setLater(false);
    setMade((count) => count + 1);
    nights.refresh();
    onBooked();
  };
  const booking = bookingOfRoom(room);
  const amount = words.unpaid(room);
  const facts: Array<[string, string]> = [];
  if (booking) {
    facts.push([t("panel.guest"), booking.guest], [t("panel.stay"), booking.stayKind === "day_use" ? t("panel.dayUse", { day: words.day(booking.arrival) }) : words.dates(booking.arrival, booking.departure)], [t("panel.booking"), room.arrival?.hold && !room.stay ? t("panel.hold", { number: booking.number }) : booking.number]);
  }
  if (amount) facts.push([t("panel.toPay"), amount]);
  if (room.outOfOrder) facts.push([t("panel.reason"), room.outOfOrder.reason ?? t("panel.noReason")], [t("panel.back"), room.outOfOrder.untilDay ? words.day(room.outOfOrder.untilDay) : t("panel.notKnown")]);
  // The guests leave and the next ones come the same day: the desk sees both.
  const next = room.stay && room.arrival ? room.arrival : null;
  if (next) facts.push([t("panel.nextGuest"), next.guest]);
  return (
    <div className="flex flex-col" data-room-panel={room.id} data-all-dates={allDates ? "" : undefined}>
      <div className={cn("flex items-start gap-3 p-4", roomTone(room))}>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-caption font-semibold">
            <Icon aria-hidden className="size-4 shrink-0" />
            {words.state(room)}
            {words.movement(room) ? ` · ${words.movement(room)}` : ""}
          </p>
          <Title className="break-words text-figure-l">{t("panel.title", { number: room.number })}</Title>
          <p className="text-small">{room.roomType.name}</p>
        </div>
        <Button type="button" variant="quiet" size="icon-lg" className="size-11 shrink-0 rounded-full bg-popover text-foreground hover:bg-popover/80" aria-label={t("panel.close")} onClick={onClose}>
          <X />
        </Button>
      </div>
      <div className="space-y-4 p-4">
        <RoomCover key={room.id} pictures={room.imageUrls} name={t("panel.title", { number: room.number })} />
        {facts.length ? (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-small">
            {facts.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-ink-2">{label}</dt>
                <dd className="break-words text-end font-semibold tabular-nums text-foreground">{value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {room.state === "occupied" && !room.stay ? <p className="text-small text-ink-2">{t("panel.noStay")}</p> : null}
        <RoomNightsStrip nights={nights} today={today} chosen={freeNow || booksLater ? stay : null} onArrive={can.reserve ? (night) => choose(arriveOn(nights.known, night, nightsBetween(stay.arrival, stay.departure))) : undefined} onSeeAll={() => setAllDates(true)} />
        {freeNow || booksLater ? <RoomBookingForm key={made} room={room} branchId={branchId} today={today} can={can} stay={stay} onStay={(change) => setStay((all) => ({ ...all, ...change }))} nights={nights} onBooked={booked} onOpenStay={onOpenStay} /> : null}
        {booksLater ? <Button type="button" size="lg" variant="quiet" className="w-full" onClick={() => setLater(false)}>{t("nights.cancel")}</Button> : null}
        <div className="flex flex-col gap-2 empty:hidden">
          {booksLater ? null : actions.map((action, index) =>
            action === "book" ? null : (
              <Button key={action} type="button" size="lg" variant={index === 0 ? "primary" : "secondary"} loading={busy === action} disabled={busy !== null} onClick={() => onAction(action, room)} data-room-action={action}>
                {t(`actions.${action}`)}
              </Button>
            ),
          )}
        </div>
      </div>
      {allDates ? (
        <RoomDatesDialog
          room={room}
          branchId={branchId}
          today={today}
          stay={stay}
          start={freeNow || booksLater ? stay : null}
          nights={nights}
          onUse={
            can.reserve
              ? (dates) => {
                  choose(dates);
                  setAllDates(false);
                }
              : undefined
          }
          onClose={() => setAllDates(false)}
        />
      ) : null}
    </div>
  );
}
