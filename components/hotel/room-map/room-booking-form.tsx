"use client";

import { useEffect, useId, useState } from "react";
import { useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { addDays, hGet, hPost, ID_KINDS, num, requestKey, type Availability, type AvailabilityType, type GuestDetail, type Reservation, type Stay } from "@/lib/hotel/hotel-api";
import { fieldProblemsOf } from "@/lib/hotel/hotel-booking-api";
import type { HotelCan } from "@/lib/hotel/hotel-sections";
import type { RoomMapRoom } from "@/lib/hotel/room-map-view";
import { firstTaken, nearestFree, offeredPlan } from "@/lib/hotel/room-nights";
import { useCurrency } from "@/providers/currency-provider";
import { BookingPersonPicker, type PickedPerson } from "../booking-person-picker";
import { useNightWords, type RoomNightsRead } from "./use-room-nights";

type IdKind = (typeof ID_KINDS)[number];

/** A calendar day as the date field's own day (the viewer's midnight). */
const dateOf = (day: string) => new Date(`${day}T00:00:00`);

/** The price and the plans of the room's type for the days asked; `free`: how many rooms of the type are left on every night. */
type Offer = Pick<AvailabilityType, "plans" | "free">;

/** POS-134: what is being booked, kept by the panel: the nights above the form and the window of all dates set the days too. */
export interface RoomStay {
  arrival: string;
  departure: string;
  adults: number;
  planId: string;
}

/**
 * D-820: a free room booked from the map: who (found in the guest register or typed), the days (tonight unless changed), the rate plan
 * with its price. "Book and check in" is for a guest at the desk today: their ID is taken here, the guest registered, the room booked
 * and the guest checked in. Where the desk has something to decide first (an early arrival's charge) or the check-in is refused, the
 * booking is kept and its stay opens instead (`onOpenStay`), so nothing is charged unseen. A retry after a failure sends the same
 * request key and the guest already registered, so it never books or registers twice. POS-134: days that hit a taken night say so at
 * once, with the nearest free ones; a room that is not free now is booked for its later nights, never checked in from here.
 */
export function RoomBookingForm({ room, branchId, today, can, stay, onStay, nights, onBooked, onOpenStay }: { room: RoomMapRoom; branchId: string; today: string; can: HotelCan; stay: RoomStay; onStay: (change: Partial<RoomStay>) => void; nights: RoomNightsRead; onBooked: () => void; onOpenStay: (reservationId: string) => void }) {
  const t = useTranslations("hotel.roomMap.book");
  const tGuests = useTranslations("hotel.guests");
  const { formatPrice } = useCurrency();
  const id = useId();
  const { arrival, departure, adults, planId } = stay;
  const words = useNightWords();
  const [person, setPerson] = useState<PickedPerson | null>(null);
  const [booker, setBooker] = useState({ name: "", phone: "" });
  const [idCard, setIdCard] = useState<{ kind: IdKind; number: string; country: string }>({ kind: "nid", number: "", country: "" });
  const [offer, setOffer] = useState<Offer | null>(null);
  const [pricesError, setPricesError] = useState<unknown>(null);
  const [registered, setRegistered] = useState<{ key: string; guestId: string } | null>(null);
  const [clientRequestId, setClientRequestId] = useState(() => requestKey("hmap"));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"book" | "checkIn" | null>(null);

  useEffect(() => {
    let current = true;
    setOffer(null);
    setPricesError(null);
    hGet<Availability>("/availability", { locationId: branchId, arrival, departure, adults, children: 0 })
      .then((answer) => {
        const type = answer.types.find((entry) => entry.roomType.id === room.roomType.id);
        if (!current) return;
        const plans = type?.plans ?? [];
        setOffer({ plans, free: type?.free ?? 0 });
      })
      .catch((error: unknown) => {
        if (current) setPricesError(error);
      });
    return () => {
      current = false;
    };
  }, [branchId, arrival, departure, adults, room.roomType.id]);

  // The plan kept is the one chosen: while it is not sold for these days, the default one is shown and booked.
  const plan = offeredPlan(offer?.plans ?? [], planId)?.id ?? "";
  const guest = person?.kind === "guest" ? person.hit.guest : null;
  const customerId = guest ? (guest.customer?.id ?? null) : person?.kind === "customer" ? person.customer.id : null;
  // A change of what is booked is a new request: the old key would answer the booking it already made.
  const changed = () => {
    setClientRequestId(requestKey("hmap"));
    setErrors({});
  };
  // The days also change from the nights above the form.
  useEffect(() => {
    setClientRequestId(requestKey("hmap"));
    setErrors({});
  }, [arrival, departure]);
  const pick = (value: PickedPerson | null) => {
    changed();
    setPerson(value);
    if (value) setBooker(value.kind === "guest" ? { name: value.hit.guest.fullName, phone: value.hit.guest.phone ?? "" } : { name: value.customer.name, phone: value.customer.phone ?? "" });
  };
  const forToday = arrival === today;
  const mayCheckIn = can.frontDesk && room.state === "free" && forToday && (can.guestIds || guest !== null);
  const asksDocument = mayCheckIn && guest === null;

  /** The staying guest: the one picked, or the one typed, registered once with their document. */
  const guestIdOf = async (): Promise<string> => {
    if (guest) return guest.id;
    const key = JSON.stringify([booker, idCard, customerId]);
    if (registered?.key === key) return registered.guestId;
    const made = await hPost<GuestDetail>("/guests", { fullName: booker.name.trim(), phone: booker.phone.trim() || null, customerId, idKind: idCard.kind, idNumber: idCard.number.trim(), idCountry: idCard.country.trim().toUpperCase() || null });
    setRegistered({ key, guestId: made.guest.id });
    return made.guest.id;
  };

  const submit = async (checkIn: boolean) => {
    const missing: Record<string, string> = {};
    if (!booker.name.trim()) missing.name = t("nameMissing");
    if (checkIn && asksDocument && !idCard.number.trim()) missing.idNumber = t("idMissing");
    if (checkIn && asksDocument && idCard.kind === "passport" && !/^[A-Za-z]{2}$/.test(idCard.country.trim())) missing.idCountry = t("countryMissing");
    setErrors(missing);
    if (Object.keys(missing).length) return;
    setBusy(checkIn ? "checkIn" : "book");
    let booking: Reservation;
    try {
      const guestId = checkIn ? await guestIdOf() : (guest?.id ?? null);
      booking = await hPost<Reservation>("/reservations", {
        locationId: branchId,
        arrival,
        departure,
        source: "walk_in",
        bookerCustomerId: customerId,
        bookerName: booker.name.trim(),
        bookerPhone: booker.phone.trim() || null,
        rooms: [{ roomId: room.id, ratePlanId: plan || null, adults, guestId }],
        clientRequestId,
      });
    } catch (error) {
      const fields = fieldProblemsOf(error);
      setErrors({ ...fields, form: describeApiError(error, t("failed")) });
      // Someone else may have taken the room meanwhile: the nights say so.
      nights.refresh();
      setBusy(null);
      return;
    }
    if (!checkIn) {
      toast.success(t("booked", { room: room.number, name: booker.name.trim(), number: booking.number }));
      onBooked();
      return;
    }
    try {
      const stay = await hGet<Stay>(`/stays/${booking.id}`);
      if ((stay.early ?? []).some((quote) => num(quote.charge.amount) > 0)) {
        onOpenStay(booking.id);
      } else {
        await hPost(`/stays/${booking.id}/check-in`, { version: stay.reservation.version });
        toast.success(t("checkedIn", { room: room.number, name: booker.name.trim() }));
      }
    } catch (error) {
      toast.error(describeApiError(error, t("checkInFailed", { number: booking.number })));
      onOpenStay(booking.id);
    }
    onBooked();
  };

  const problem = (field: string) => (errors[field] ? <p id={`${id}-${field}-error`} className="text-caption text-status-danger-ink">{errors[field]}</p> : null);
  const described = (field: string) => ({ "aria-invalid": errors[field] ? true : undefined, "aria-describedby": errors[field] ? `${id}-${field}-error` : undefined });
  const taken = firstTaken(nights.known, arrival, departure);
  const nearest = taken ? nearestFree(nights.known, arrival, departure, today) : null;
  const clash = taken ? { invalid: true, ariaDescribedBy: `${id}-dates-error` } : {};
  const full = !taken && offer !== null && offer.free === 0;
  // POS-126: without a price nothing can be booked: say so, with the way to set one.
  const unpriced = offer !== null && !full && offer.plans.length === 0;
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(mayCheckIn);
      }}
      data-room-book=""
    >
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-arrival`}>{t("arrival")}</Label>
          <DateField
            id={`${id}-arrival`}
            className="min-w-0"
            value={arrival}
            disableBefore={dateOf(today)}
            onChange={(value) => value && onStay({ arrival: value, departure: departure <= value ? addDays(value, 1) : departure })}
            {...clash}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-departure`}>{t("departure")}</Label>
          <DateField
            id={`${id}-departure`}
            className="min-w-0"
            value={departure}
            disableBefore={dateOf(addDays(arrival, 1))}
            onChange={(value) => value && onStay({ departure: value })}
            {...clash}
          />
        </div>
        {taken ? (
          <div className="col-span-2 space-y-2" role="alert" data-room-clash="">
            <p id={`${id}-dates-error`} className="text-small text-status-danger-ink">{words.t("clash", { night: words.dates.day(taken.night), what: words.about(taken) })}</p>
            {nearest ? <Button type="button" variant="secondary" size="lg" className="w-full" onClick={() => onStay(nearest)}>{words.t("useNearest", { dates: words.dates.stay(nearest.arrival, nearest.departure) })}</Button> : null}
          </div>
        ) : null}
      </div>
      <div className="space-y-1.5">
        <BookingPersonPicker value={person} onChange={pick} />
      </div>
      {person ? null : (
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-name`} required>{t("name")}</Label>
            <Input id={`${id}-name`} value={booker.name} maxLength={160} autoComplete="off" onChange={(event) => { changed(); setBooker({ ...booker, name: event.target.value }); }} {...described("name")} />
            {problem("name")}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-phone`}>{t("phone")}</Label>
            <Input id={`${id}-phone`} type="tel" inputMode="tel" value={booker.phone} maxLength={40} autoComplete="off" onChange={(event) => { changed(); setBooker({ ...booker, phone: event.target.value }); }} />
          </div>
        </div>
      )}
      <div className="grid grid-cols-[5rem_minmax(0,1fr)] gap-3">
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-adults`}>{t("adults")}</Label>
          <NativeSelect id={`${id}-adults`} value={String(adults)} onChange={(event) => { changed(); onStay({ adults: Number(event.target.value) }); }}>
            {Array.from({ length: room.maxAdults }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}</option>)}
          </NativeSelect>
        </div>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor={`${id}-plan`}>{t("plan")}</Label>
          <NativeSelect id={`${id}-plan`} value={plan} disabled={!offer?.plans.length} onChange={(event) => { changed(); onStay({ planId: event.target.value }); }} aria-invalid={pricesError ? true : undefined} aria-describedby={pricesError ? `${id}-plan-error` : undefined}>
            {offer?.plans.length ? null : <option value="">{offer ? t("noPlan") : pricesError ? t("noPrices") : t("loadingPrices")}</option>}
            {offer?.plans.map((entry) => <option key={entry.id} value={entry.id}>{t("planPrice", { plan: entry.name, price: formatPrice(num(entry.total)) })}</option>)}
          </NativeSelect>
          {pricesError ? <p id={`${id}-plan-error`} className="text-caption text-status-danger-ink">{describeApiError(pricesError, t("pricesFailed"))}</p> : null}
        </div>
      </div>
      {asksDocument ? (
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-kind`}>{t("idKind")}</Label>
            <NativeSelect id={`${id}-kind`} value={idCard.kind} onChange={(event) => setIdCard({ ...idCard, kind: event.target.value as IdKind })}>
              {ID_KINDS.map((kind) => <option key={kind} value={kind}>{tGuests(`idKinds.${kind}`)}</option>)}
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-idNumber`}>{t("idNumber")}</Label>
            <Input id={`${id}-idNumber`} value={idCard.number} maxLength={40} autoComplete="off" onChange={(event) => setIdCard({ ...idCard, number: event.target.value })} {...described("idNumber")} />
            {problem("idNumber")}
          </div>
          {idCard.kind === "passport" ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-idCountry`}>{t("idCountry")}</Label>
              <Input id={`${id}-idCountry`} value={idCard.country} maxLength={2} autoComplete="off" onChange={(event) => setIdCard({ ...idCard, country: event.target.value })} {...described("idCountry")} />
              {problem("idCountry")}
            </div>
          ) : null}
        </div>
      ) : null}
      {full ? <p className="text-small text-status-danger-ink" role="alert">{t("full", { type: room.roomType.name })}</p> : null}
      {unpriced ? (
        <p className="rounded-control border border-status-warning-line bg-status-warning-soft px-3 py-2.5 text-small text-status-warning-ink" role="status" data-room-unpriced="">
          {t(can.setup ? "unpriced" : "unpricedAsk", { type: room.roomType.name })}{" "}
          {can.setup ? <Link href="/hotel/rates" className="font-semibold underline underline-offset-4">{t("setPrice")}</Link> : null}
        </p>
      ) : null}
      {errors.form ? <p className="text-small text-status-danger-ink" role="alert">{errors.form}</p> : null}
      <div className="flex flex-col gap-2">
        {mayCheckIn ? <Button type="submit" size="lg" loading={busy === "checkIn"} disabled={busy !== null || full || taken !== null || !plan}>{t("bookAndCheckIn")}</Button> : null}
        <Button type={mayCheckIn ? "button" : "submit"} size="lg" variant={mayCheckIn ? "secondary" : "primary"} loading={busy === "book"} disabled={busy !== null || full || taken !== null || !plan} onClick={mayCheckIn ? () => void submit(false) : undefined}>{t("book")}</Button>
      </div>
    </form>
  );
}
