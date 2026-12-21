"use client";

import { useTranslations } from "next-intl";
import { num } from "@/lib/hotel/hotel-api";
import { useHotelDates } from "@/lib/hotel/use-hotel-dates";
import { bookingOfRoom, type RoomMapFloor, type RoomMapRoom } from "@/lib/hotel/room-map-view";
import { useCurrency } from "@/providers/currency-provider";

/** D-820: what a room says, worded once for its tile, its row in the phone's list and its panel, so the three always match. */
export function useRoomWords(today: string) {
  const t = useTranslations("hotel.roomMap");
  const { formatPrice } = useCurrency();
  const { short: day, stay } = useHotelDates();

  /** "Leaves today", "Was due out 6 Dec", "Arrives today", "Was due 6 Dec"; null: nothing happens in the room today. */
  const movement = (room: RoomMapRoom): string | null => {
    if (room.stay) {
      if (room.stay.departure > today) return null;
      return room.stay.departure === today ? t("facts.leavesToday") : t("facts.wasDueOut", { day: day(room.stay.departure) });
    }
    if (!room.arrival) return null;
    return room.arrival.arrival === today ? t("facts.arrivesToday") : t("facts.wasDueIn", { day: day(room.arrival.arrival) });
  };
  /** The unpaid amount, formatted; null: nothing unpaid, or not for this member to see. */
  const unpaid = (room: RoomMapRoom): string | null => {
    const balance = num(room.stay?.folio?.balance);
    return balance > 0 ? formatPrice(balance) : null;
  };
  const state = (room: Pick<RoomMapRoom, "state">) => t(`states.${room.state}`);
  /** The room in one line, its shown words first (WCAG 2.5.3): "101 Deluxe, Karim Rahman, Leaves today, ৳3,200 to pay, Due out". */
  const inFull = (room: RoomMapRoom): string => {
    const amount = unpaid(room);
    return [`${room.number} ${room.roomType.name}`, bookingOfRoom(room)?.guest, movement(room), amount ? t("facts.toPay", { amount }) : null, state(room), room.housekeeping === "dirty" && room.state !== "dirty" ? t("facts.notCleaned") : null].filter(Boolean).join(", ");
  };
  return { t, day, dates: stay, movement, unpaid, state, inFull };
}

/** "Floor 2", "Ground", "Annex, floor 2"; rooms that name no floor are "Other rooms". */
export function useFloorName() {
  const t = useTranslations("hotel.roomMap");
  return ({ building, floor }: Pick<RoomMapFloor, "building" | "floor">): string => {
    const name = floor === null ? null : /^-?\d+$/.test(floor.trim()) ? t("floors.number", { floor: floor.trim() }) : floor;
    if (building === null) return name ?? t("floors.none");
    return name === null ? building : t("floors.inBuilding", { building, floor: name });
  };
}
