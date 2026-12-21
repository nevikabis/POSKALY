"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DateField } from "@/components/ui/date-field";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import {
  BOOKING_DURATIONS,
  BOOKING_FORM_LIMITS,
  bookingProblems,
  createBookingBody,
  draftOfBooking,
  liveOverlapOf,
  overlapOf,
  updateBookingBody,
  type BookingDraft,
  type BookingOverlap,
} from "@/lib/restaurant/booking-draft";
import { timeOfDay, type Booking } from "@/lib/restaurant/booking-view";
import type { RestaurantTable } from "@/lib/restaurant/restaurant-view";

/**
 * RST16 (D-372): booking a table, or changing a booking still expected: who (a name, a phone), how many, the day and
 * time (the business's), how long, the table (or none yet) and a note. A table booked for part of that time is
 * refused with who holds it; the person may keep both ("Keep both", `allowOverlap`).
 *
 * D-817 (the 7 Dec restaurant QA, R7): the page's bookings (`bookings`) warn while the form is filled in that the table is
 * held then, and Book first asks to keep both; the server's 409 stays the last word.
 */
export function BookingDialog({
  open,
  onOpenChange,
  locationId,
  booking,
  day,
  timeZone,
  tables,
  bookings = [],
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  locationId: string;
  /** The booking to change; null to make one. */
  booking: Booking | null;
  /** The day a new booking starts on. */
  day: string;
  timeZone: string;
  tables: readonly RestaurantTable[];
  /** The bookings the page holds (the live clash warning). */
  bookings?: readonly Booking[];
  onSaved: (booking: Booking) => void;
}) {
  const t = useTranslations("restaurant.reservations.dialog");
  const tc = useTranslations("common");
  const [draft, setDraft] = useState<BookingDraft>(() => draftOfBooking(booking, day, timeZone));
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [overlap, setOverlap] = useState<BookingOverlap | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(draftOfBooking(booking, day, timeZone));
    setBusy(false);
    setTried(false);
    setProblem(null);
    setOverlap(null);
  }, [open, booking, day, timeZone]);

  const problems = useMemo(() => bookingProblems(draft, timeZone), [draft, timeZone]);
  const liveClash = useMemo(
    () => liveOverlapOf(draft, timeZone, bookings.map((each) => ({ id: each.id, name: each.name, tableId: each.tableId ?? null, startsAt: each.startsAt, durationMinutes: each.durationMinutes, status: each.status })), booking?.id ?? null),
    [draft, timeZone, bookings, booking?.id],
  );
  const valid = Object.keys(problems).length === 0;
  const shown = (field: keyof typeof problems) => (tried && problems[field] ? t(`problems.${problems[field]!}`, { max: field === "phone" ? BOOKING_FORM_LIMITS.phone : BOOKING_FORM_LIMITS.name }) : null);
  const set = (change: Partial<BookingDraft>) => {
    setOverlap(null);
    setDraft((current) => ({ ...current, ...change }));
  };

  async function submit(allowOverlap = false) {
    setTried(true);
    if (busy || !valid) return;
    // R7: a clash the page already sees is asked about before anything is sent.
    if (!allowOverlap && liveClash) {
      setOverlap(liveClash);
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const saved = booking
        ? await native(api.PATCH("/api/restaurant/bookings/{id}", { params: { path: { id: booking.id } }, body: updateBookingBody(draft, timeZone, allowOverlap) }))
        : await native(api.POST("/api/restaurant/bookings", { body: createBookingBody(draft, locationId, timeZone, allowOverlap) }));
      onOpenChange(false);
      onSaved(saved);
    } catch (error) {
      setBusy(false);
      const clash = overlapOf(error);
      if (clash) setOverlap(clash);
      else setProblem(describeApiError(error, t("failed")));
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-booking-dialog={booking ? "edit" : "add"}>
        <DialogHeader>
          <DialogTitle>{booking ? t("editTitle", { name: booking.name }) : t("addTitle")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="booking-name" required>{t("name")}</Label>
              <Input id="booking-name" value={draft.name} maxLength={BOOKING_FORM_LIMITS.name} placeholder={t("namePlaceholder")} onChange={(event) => set({ name: event.target.value })} disabled={busy} autoComplete="off" aria-invalid={Boolean(shown("name"))} />
              <FieldProblem text={shown("name")} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="booking-phone">{t("phone")}</Label>
              <Input id="booking-phone" type="tel" value={draft.phone} maxLength={BOOKING_FORM_LIMITS.phone} onChange={(event) => set({ phone: event.target.value })} disabled={busy} autoComplete="off" aria-invalid={Boolean(shown("phone"))} />
              <FieldProblem text={shown("phone")} />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="booking-day" required>{t("day")}</Label>
              <DateField id="booking-day" value={draft.day} onChange={(day) => set({ day })} disabled={busy} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="booking-time" required>{t("time")}</Label>
              <Input id="booking-time" type="time" step={300} value={draft.time} onChange={(event) => set({ time: event.target.value })} disabled={busy} aria-invalid={Boolean(shown("time"))} />
              <FieldProblem text={shown("time")} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="booking-party">{t("partySize")}</Label>
              <Input
                id="booking-party"
                type="number"
                inputMode="numeric"
                min={BOOKING_FORM_LIMITS.partySize.min}
                max={BOOKING_FORM_LIMITS.partySize.max}
                value={Number.isFinite(draft.partySize) ? String(draft.partySize) : ""}
                onChange={(event) => set({ partySize: event.target.value === "" ? Number.NaN : Number(event.target.value) })}
                disabled={busy}
                aria-invalid={Boolean(shown("partySize"))}
              />
              <FieldProblem text={shown("partySize")} />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="booking-table">{t("table")}</Label>
              <NativeSelect id="booking-table" value={draft.tableId} onChange={(event) => set({ tableId: event.target.value })} disabled={busy}>
                <option value="">{t("noTable")}</option>
                {tables.map((table) => (
                  <option key={table.id} value={table.id}>
                    {t("tableOption", { name: table.name, seats: table.seats })}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="booking-duration">{t("duration")}</Label>
              <NativeSelect id="booking-duration" value={String(draft.durationMinutes)} onChange={(event) => set({ durationMinutes: Number(event.target.value) })} disabled={busy}>
                {[...new Set([...BOOKING_DURATIONS, draft.durationMinutes])]
                  .sort((a, b) => a - b)
                  .map((minutes) => (
                    <option key={minutes} value={minutes}>
                      {t("minutes", { minutes })}
                    </option>
                  ))}
              </NativeSelect>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="booking-note">{t("note")}</Label>
            <Textarea id="booking-note" rows={2} value={draft.note} maxLength={BOOKING_FORM_LIMITS.note} placeholder={t("notePlaceholder")} onChange={(event) => set({ note: event.target.value })} disabled={busy} />
          </div>

          {liveClash && !overlap ? (
            <p role="status" className="rounded-control border border-status-warning-line bg-status-warning-soft p-3 text-small" data-booking-clash="">
              {t("overlap", { name: liveClash.name, time: timeOfDay(liveClash.startsAt, timeZone) })}
            </p>
          ) : null}
          {overlap ? (
            <div role="alert" className="space-y-2 rounded-control border border-status-warning-line bg-status-warning-soft p-3 text-small" data-booking-overlap="">
              <p>{t("overlap", { name: overlap.name, time: timeOfDay(overlap.startsAt, timeZone) })}</p>
              <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void submit(true)} data-keep-both="">
                {t("keepBoth")}
              </Button>
            </div>
          ) : null}
          {problem ? (
            <p role="alert" className="text-small text-status-danger-ink">
              {problem}
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
              {tc("cancel")}
            </Button>
            <Button type="submit" disabled={busy} data-save-booking="">
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              {booking ? t("save") : t("book")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function FieldProblem({ text }: { text: string | null }) {
  return text ? <p className="text-caption text-status-danger-ink">{text}</p> : null;
}
