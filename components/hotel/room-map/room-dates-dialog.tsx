"use client";

import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { useRoving } from "@/components/layout-plan/use-roving";
import { Button } from "@/components/ui/button";
import { describeApiError } from "@/lib/api/client";
import { addDays, hGet, hPost, num, type Availability } from "@/lib/hotel/hotel-api";
import { ROOM_STATE_LOOK, type RoomMapRoom } from "@/lib/hotel/room-map-view";
import { addMonths, allFree, canPick, leaveBy, monthOf, monthSpan, monthWeeks, nightsBetween, offeredPlan, pickDay, type NightState, type StayChoice } from "@/lib/hotel/room-nights";
import { cn } from "@/lib/utils";
import { useCurrency } from "@/providers/currency-provider";
import { DeskDialog } from "../desk-dialog";
import type { RoomStay } from "./room-booking-form";
import { nightTone } from "./room-nights-strip";
import { useNightWords, type RoomNightsRead } from "./use-room-nights";

const LEGEND = ["free", "booked", "occupied", "out_of_order"] as const satisfies readonly NightState[];

/**
 * POS-134: a room's nights by the month: who has the booked ones, what a free one costs, which are out of order. With `onUse` the stay is
 * chosen here: the arrival, the departure, then its nights and total. Loaded when it opens (the till's first load has no room for it).
 */
export function RoomDatesDialog({ room, branchId, today, stay, start, nights, onUse, onClose }: { room: RoomMapRoom; branchId: string; today: string; stay: RoomStay; /** The stay in the form; null: none is being booked yet. */ start: StayChoice | null; nights: RoomNightsRead; onUse?: (dates: { arrival: string; departure: string }) => void; onClose: () => void }) {
  const { t, dates, about } = useNightWords();
  const states = useTranslations("hotel.roomMap.states");
  const format = useFormatter();
  const { formatPrice, currency } = useCurrency();
  const { known, need, refresh } = nights;
  const [choice, setChoice] = useState<StayChoice>(() => (start?.arrival && start.departure && allFree(known, start.arrival, start.departure) ? start : { arrival: null, departure: null }));
  const [month, setMonth] = useState(monthOf(start?.arrival ?? today));
  const [asked, setAsked] = useState<string | null>(null);
  const [prices, setPrices] = useState<ReadonlyMap<string, number>>(new Map());
  const [total, setTotal] = useState<{ amount: number | null; problem: string | null } | null>(null);
  const { adults, planId } = stay;
  const typeId = room.roomType.id;

  useEffect(() => refresh(), [refresh]);
  useEffect(() => need([month]), [need, month]);
  // The month's prices, night by night, as a booking would post them. A plan that is not sold for the whole month shows none.
  useEffect(() => {
    const span = monthSpan(month, today);
    let current = true;
    setPrices(new Map());
    if (span) {
      hPost<{ nights: Array<{ night: string; amount: string }> }>("/quote", { roomTypeId: typeId, ratePlanId: planId || null, arrival: span.fromDay, departure: `${addMonths(month, 1)}-01`, adults })
        .then((quote) => current && setPrices(new Map(quote.nights.map((entry) => [entry.night, num(entry.amount)]))))
        .catch(() => undefined);
    }
    return () => {
      current = false;
    };
  }, [month, today, typeId, planId, adults]);
  const { arrival, departure } = choice;
  useEffect(() => {
    let current = true;
    setTotal(null);
    if (arrival && departure) {
      hGet<Availability>("/availability", { locationId: branchId, arrival, departure, adults, children: 0 })
        .then((answer) => {
          const plan = offeredPlan(answer.types.find((entry) => entry.roomType.id === typeId)?.plans ?? [], planId);
          if (current) setTotal({ amount: plan ? num(plan.total) : null, problem: null });
        })
        .catch((error: unknown) => current && setTotal({ amount: null, problem: describeApiError(error, t("totalFailed")) }));
    }
    return () => {
      current = false;
    };
  }, [arrival, departure, branchId, typeId, planId, adults, t]);

  // A week that is over says nothing.
  const weeks = monthWeeks(month).filter((week) => week.some((day) => day !== null && day >= today));
  // Any week from a Sunday: its days' names.
  const week = Array.from({ length: 7 }, (_, index) => addDays("2026-12-06", index));
  const days = weeks.flat().filter((day): day is string => day !== null && day >= today);
  const rove = useRoving(days);
  const word = (day: string, options: { weekday?: "short"; month?: "long"; year?: "numeric" }) => format.dateTime(new Date(`${day}T00:00:00Z`), { ...options, timeZone: "UTC" });
  const tapped = asked ? known.get(asked) : undefined;
  const loaded = days.every((day) => known.has(day));
  const tap = (day: string) => {
    const entry = known.get(day);
    if (onUse && canPick(choice, day, known)) {
      setAsked(null);
      setChoice(pickDay(choice, day, known));
    } else setAsked(entry && entry.state !== "free" ? day : null);
  };
  const guide = !onUse
    ? null
    : !arrival
      ? t("pickArrival")
      : !departure
        ? known.has(leaveBy(known, arrival)) ? t("pickDepartureBy", { day: dates.short(leaveBy(known, arrival)) }) : t("pickDeparture")
        : null;

  return (
    <DeskDialog
      size="md"
      full
      title={t("windowTitle", { number: room.number })}
      description={room.roomType.name}
      onClose={onClose}
      testId="room-dates"
      footStart={
        <div aria-live="polite" data-room-dates-line="">
          {tapped ? <p className="font-semibold text-foreground">{about(tapped)}</p> : null}
          {arrival && departure ? (
            <>
              <p className="font-semibold text-foreground">{t("chosen", { dates: dates.stay(arrival, departure), count: nightsBetween(arrival, departure) })}</p>
              {total?.problem ? <p className="text-status-danger-ink">{total.problem}</p> : <p className="tabular-nums text-ink-2">{total === null ? t("totalLoading") : total.amount === null ? t("noPrice") : t("total", { amount: formatPrice(total.amount) })}</p>}
            </>
          ) : (
            <p className="text-ink-2">{arrival ? t("arrives", { day: dates.day(arrival), guide: guide ?? "" }) : guide}</p>
          )}
        </div>
      }
      foot={onUse ? <Button type="button" size="lg" disabled={!arrival || !departure || Boolean(total?.problem)} onClick={() => arrival && departure && onUse({ arrival, departure })}>{t("use")}</Button> : <Button type="button" size="lg" variant="secondary" onClick={onClose}>{t("close")}</Button>}
    >
      <div className="space-y-3 py-4">
        <div className="flex items-center justify-between gap-2">
          <Button type="button" aria-label={t("previousMonth")} variant="secondary" size="icon-lg" className="size-11" disabled={month <= monthOf(today)} onClick={() => setMonth(addMonths(month, -1))}><ChevronLeft className="rtl:rotate-180" /></Button>
          <h3 className="text-title-3 font-semibold text-foreground" aria-live="polite">{word(`${month}-01`, { month: "long", year: "numeric" })}</h3>
          <Button type="button" aria-label={t("nextMonth")} variant="secondary" size="icon-lg" className="size-11" onClick={() => setMonth(addMonths(month, 1))}><ChevronRight className="rtl:rotate-180" /></Button>
        </div>
        {nights.error && !loaded ? (
          <div className="flex items-center justify-between gap-2 rounded-control border border-status-warning-line bg-status-warning-soft px-3 py-2 text-status-warning-ink" role="status">
            {t("failed")}
            <Button type="button" size="sm" variant="secondary" onClick={refresh}>{t("retry")}</Button>
          </div>
        ) : null}
        <div className="grid grid-cols-7 gap-1" role="group" aria-label={word(`${month}-01`, { month: "long", year: "numeric" })} aria-busy={!loaded} {...rove.containerProps}>
          {week.map((day) => <span key={`head-${day}`} aria-hidden className="text-center text-caption text-ink-2">{word(day, { weekday: "short" })}</span>)}
          {weeks.flat().map((day, index) => {
            if (day === null) return <span key={`blank-${index}`} aria-hidden />;
            const number = Number(day.slice(8));
            if (day < today) return <span key={day} aria-hidden className="h-16 px-1.5 py-1.5 text-small tabular-nums text-disabled">{number}</span>;
            const entry = known.get(day);
            if (!entry) return <span key={day} className="h-16 rounded-control bg-muted" />;
            const Icon = ROOM_STATE_LOOK[entry.state].icon;
            const end = day === arrival ? t("arrivesShort") : day === departure ? t("leavesShort") : null;
            const within = arrival !== null && departure !== null && day > arrival && day < departure;
            const price = entry.state === "free" ? prices.get(day) : undefined;
            const line = end ?? (entry.cell ? entry.cell.name.split(" ")[0] : entry.state === "free" ? (price ? format.number(price, { maximumFractionDigits: 0 }) : "") : t("outShort"));
            return (
              <Button
                key={day}
                type="button"
                variant={null}
                size={null}
                {...rove.item(day)}
                aria-pressed={onUse ? Boolean(end) || within : undefined}
                aria-label={[t("night", { day: dates.day(day), state: about(entry) }), price ? formatPrice(price) : null, end].filter(Boolean).join(", ")}
                onClick={() => tap(day)}
                className={cn(
                  "flex h-16 min-w-0 touch-manipulation flex-col items-stretch justify-between gap-0 overflow-hidden rounded-control border px-0.5 py-1.5 text-center font-normal outline-none sm:px-1.5 sm:text-start focus-visible:ring-[3px] focus-visible:ring-ring",
                  end ? "border-transparent bg-ink-fill text-ink-fill-foreground" : nightTone(entry.state),
                  (within || asked === day) && "ring-2 ring-foreground",
                )}
                data-night={day}
                data-night-state={entry.state}
              >
                <span className="flex items-center justify-between gap-0.5 max-sm:px-1">
                  <span className="text-small font-semibold leading-none tabular-nums">{number}</span>
                  <Icon aria-hidden className="size-3.5 shrink-0" />
                </span>
                <span className="block overflow-hidden whitespace-nowrap text-caption leading-tight tracking-tight tabular-nums sm:text-ellipsis">{line}</span>
              </Button>
            );
          })}
        </div>
        <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-ink-2">
          {LEGEND.map((state) => {
            const Icon = ROOM_STATE_LOOK[state].icon;
            return <li key={state} className="flex items-center gap-1.5"><span aria-hidden className={cn("flex size-5 items-center justify-center rounded-sm border", nightTone(state))}><Icon className="size-3" /></span>{states(state)}</li>;
          })}
          {prices.size ? <li>{t("pricesIn", { currency: currency?.code ?? "" })}</li> : null}
        </ul>
      </div>
    </DeskDialog>
  );
}
