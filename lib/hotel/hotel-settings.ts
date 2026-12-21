import { db } from "@/lib/pg/client";
import { hotelSettings } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { failIf, HOTEL_KEYS, HOTEL_READERS, problemsBag, requireHotel, wholeIn, type HotelViewer } from "./hotel-access";

/**
 * BT H1 Hotel (D-781): the hotel's settings, one row (`hotel_settings`); none saved: the defaults below, a Bangladeshi
 * hotel's starting values (12-hotel.md): Thursday and Friday nights at the weekend price (the weekend is Friday and
 * Saturday, so the nights before them), check-in at 14:00 and check-out at 12:00, a child up to 11, a hold kept 24 hours,
 * a stay of at most 90 nights. A setting of this type's own feature, so it lives beside it and not in Posify's settings
 * document. `hotel.setup` changes it; whoever reads the hotel reads it.
 *
 * BT H2 (D-784): the early check-in and late check-out policy. Arriving within `earlyGraceMinutes` before the check-in time
 * (leaving within `lateGraceMinutes` after the check-out time) is free; earlier (later) costs `earlyPercent` (`latePercent`)
 * of a night at the room's plan price; before `earlyFullNightBefore` (after `lateFullNightAfter`) a whole night. To start: an
 * hour's grace, half a night, a whole night before 06:00 or after 18:00.
 */
export interface HotelSettings {
  /** ISO weekdays (1 Monday … 7 Sunday) of the nights priced at the weekend price. */
  weekendNights: number[];
  checkInTime: string;
  checkOutTime: string;
  childMaxAge: number;
  holdHours: number;
  maxStayNights: number;
  earlyGraceMinutes: number;
  earlyPercent: number;
  earlyFullNightBefore: string;
  lateGraceMinutes: number;
  latePercent: number;
  lateFullNightAfter: string;
}

export const HOTEL_DEFAULTS: Readonly<HotelSettings> = Object.freeze({
  weekendNights: [4, 5],
  checkInTime: "14:00",
  checkOutTime: "12:00",
  childMaxAge: 11,
  holdHours: 24,
  maxStayNights: 90,
  earlyGraceMinutes: 60,
  earlyPercent: 50,
  earlyFullNightBefore: "06:00",
  lateGraceMinutes: 60,
  latePercent: 50,
  lateFullNightAfter: "18:00",
});

export async function readHotelSettings(executor: Executor = db): Promise<HotelSettings> {
  const [row] = await executor.select().from(hotelSettings).limit(1);
  if (!row) return { ...HOTEL_DEFAULTS, weekendNights: [...HOTEL_DEFAULTS.weekendNights] };
  return {
    weekendNights: [...row.weekendNights].sort((a, b) => a - b),
    checkInTime: row.checkInTime,
    checkOutTime: row.checkOutTime,
    childMaxAge: row.childMaxAge,
    holdHours: row.holdHours,
    maxStayNights: row.maxStayNights,
    earlyGraceMinutes: row.earlyGraceMinutes,
    earlyPercent: row.earlyPercent,
    earlyFullNightBefore: row.earlyFullNightBefore,
    lateGraceMinutes: row.lateGraceMinutes,
    latePercent: row.latePercent,
    lateFullNightAfter: row.lateFullNightAfter,
  };
}

export async function hotelSettingsFor(viewer: HotelViewer): Promise<HotelSettings> {
  requireHotel(viewer, HOTEL_READERS);
  return readHotelSettings();
}

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

/** The problems of a settings change, by field (pure). */
export function hotelSettingsProblems(input: Partial<HotelSettings>): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (input.weekendNights !== undefined) {
    const days = input.weekendNights;
    if (!Array.isArray(days) || days.length > 7 || days.some((day) => !wholeIn(day, 1, 7)) || new Set(days).size !== days.length) add("weekendNights", "Pick weekdays, each once");
  }
  if (input.checkInTime !== undefined && (typeof input.checkInTime !== "string" || !TIME.test(input.checkInTime))) add("checkInTime", "A time as HH:MM");
  if (input.checkOutTime !== undefined && (typeof input.checkOutTime !== "string" || !TIME.test(input.checkOutTime))) add("checkOutTime", "A time as HH:MM");
  if (input.childMaxAge !== undefined && !wholeIn(input.childMaxAge, 0, 17)) add("childMaxAge", "0 to 17 years");
  if (input.holdHours !== undefined && !wholeIn(input.holdHours, 1, 720)) add("holdHours", "1 to 720 hours");
  if (input.maxStayNights !== undefined && !wholeIn(input.maxStayNights, 1, 365)) add("maxStayNights", "1 to 365 nights");
  if (input.earlyGraceMinutes !== undefined && !wholeIn(input.earlyGraceMinutes, 0, 720)) add("earlyGraceMinutes", "0 to 720 minutes");
  if (input.lateGraceMinutes !== undefined && !wholeIn(input.lateGraceMinutes, 0, 720)) add("lateGraceMinutes", "0 to 720 minutes");
  if (input.earlyPercent !== undefined && !wholeIn(input.earlyPercent, 0, 100)) add("earlyPercent", "0 to 100 percent of a night");
  if (input.latePercent !== undefined && !wholeIn(input.latePercent, 0, 100)) add("latePercent", "0 to 100 percent of a night");
  if (input.earlyFullNightBefore !== undefined && (typeof input.earlyFullNightBefore !== "string" || !TIME.test(input.earlyFullNightBefore))) add("earlyFullNightBefore", "A time as HH:MM");
  if (input.lateFullNightAfter !== undefined && (typeof input.lateFullNightAfter !== "string" || !TIME.test(input.lateFullNightAfter))) add("lateFullNightAfter", "A time as HH:MM");
  return problems;
}

/** Save what was sent; the rest stays (a first save starts from the defaults). */
export async function saveHotelSettings(input: Partial<HotelSettings>, viewer: HotelViewer): Promise<HotelSettings> {
  requireHotel(viewer, HOTEL_KEYS.setup);
  failIf(hotelSettingsProblems(input));
  const sent = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<HotelSettings>;
  const next: HotelSettings = { ...(await readHotelSettings()), ...sent };
  const values = { ...next, weekendNights: [...next.weekendNights].sort((a, b) => a - b), updatedAt: new Date() };
  await db.insert(hotelSettings).values(values).onConflictDoUpdate({ target: [hotelSettings.singleton], set: values });
  return readHotelSettings();
}
