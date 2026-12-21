"use client";

import { useOpenByAddress } from "@/hooks/use-open-by-address";
import { useCallback, useMemo, useState } from "react";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { Pencil } from "@/components/icons/i/pencil";
import { Phone } from "@/components/icons/i/phone";
import { Ellipsis } from "@/components/icons/i/ellipsis";
import { Plus } from "@/components/icons/i/plus";
import { Users } from "@/components/icons/i/users";
import { useFormatter, useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { PageShell } from "@/components/common/page-shell";
import { StatusBadge } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { IconButton } from "@/components/ui/icon-button";
import { DateField } from "@/components/ui/date-field";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { businessDay, dayStart } from "@/lib/dates/business-time";
import { BOOKINGS_PAGE, bookingRange, bookingsByDay, mayMarkNoShow, timeOfDay, type Booking } from "@/lib/restaurant/booking-view";
import type { ReservationsReads } from "@/lib/restaurant/restaurant-reads";
import type { BranchChoice } from "@/lib/restaurant/restaurant-view";
import { cn } from "@/lib/utils";
import { BookingDialog } from "./booking-dialog";
import { BookingDepositDialog } from "./booking-deposit-dialog";
import { WaitlistPanel } from "./waitlist-panel";
import { depositActions } from "@/lib/restaurant/booking-deposit";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { NoBranch, ReadRefused, RestaurantPageHeader } from "./restaurant-page-header";

/**
 * RST16 (D-372): Restaurant → Reservations (`/restaurant/reservations`, `restaurant.tables`): a branch's table bookings
 * for a day (`?date=`), or today and the week after. Each is booked, changed, cancelled or marked a no-show (15
 * minutes after its time) here; the till seats it (its tab opens at the table). No SMS, no self-booking (DEC-10).
 *
 * CG-18 (D-463): a deposit is taken for a booking (its customer's advance), shown on the row with where it stands, and
 * paid back here when it is owed. CG-16 (D-463): the branch's waitlist sits beside the bookings.
 */
export function ReservationsContent({
  branches,
  branch,
  day,
  timeZone,
  reads,
}: {
  branches: readonly BranchChoice[];
  branch: BranchChoice | null;
  /** The day shown; null for today and the week after. */
  day: string | null;
  timeZone: string;
  reads: ReservationsReads | null;
}) {
  const t = useTranslations("restaurant.reservations");
  const tf = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const router = useRouter();
  const pathname = usePathname();
  const [bookings, setBookings] = useState<Booking[]>(reads?.bookings.ok ? reads.bookings.data.items : []);
  const [more, setMore] = useState<string | null>(reads?.bookings.ok ? reads.bookings.data.nextCursor : null);
  const [dialog, setDialog] = useState<{ booking: Booking | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Cancelling and a no-show affect a guest: each waits for a yes.
  const [confirming, setConfirming] = useState<{ booking: Booking; action: "cancel" | "no-show" } | null>(null);
  const [deposit, setDeposit] = useState<{ booking: Booking; mode: "take" | "refund" } | null>(null);
  const fp = useCurrencyFormatter();
  // CG-16 (D-463): the waitlist seats walk-ins at tables: table service's, on the plan's switch (D-376).
  const waitlistOn = true;
  const [now] = useState(() => Date.now());
  const tables = useMemo(() => (reads?.plan.ok ? reads.plan.data.floors.flatMap((floor) => floor.tables).filter((table) => table.isActive) : []), [reads]);
  const groups = useMemo(() => bookingsByDay(bookings, timeZone), [bookings, timeZone]);
  const today = businessDay(new Date(now), timeZone);

  const range = useCallback(() => bookingRange(day, new Date(), timeZone), [day, timeZone]);

  const reload = useCallback(async () => {
    if (!branch) return;
    const { from, to } = range();
    try {
      const page = await native(api.GET("/api/restaurant/bookings", { params: { query: { locationId: branch.id, from: from.toISOString(), to: to.toISOString(), limit: BOOKINGS_PAGE } } }));
      setBookings(page.items);
      setMore(page.nextCursor);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [branch, range, t]);

  const loadMore = async () => {
    if (!branch || !more) return;
    const { from, to } = range();
    try {
      const page = await native(api.GET("/api/restaurant/bookings", { params: { query: { locationId: branch.id, from: from.toISOString(), to: to.toISOString(), limit: BOOKINGS_PAGE, cursor: more } } }));
      setBookings((current) => [...current, ...page.items]);
      setMore(page.nextCursor);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  };

  const goTo = (next: string | null) => {
    const query = new URLSearchParams();
    if (branch && branches.length > 1) query.set("branch", branch.id);
    if (next) query.set("date", next);
    const search = query.toString();
    router.push(search ? `${pathname}?${search}` : pathname);
  };

  const act = async (booking: Booking, action: "cancel" | "no-show") => {
    if (busy) return;
    setBusy(booking.id);
    try {
      if (action === "cancel") await native(api.POST("/api/restaurant/bookings/{id}/cancel", { params: { path: { id: booking.id } }, body: {} }));
      else await native(api.POST("/api/restaurant/bookings/{id}/no-show", { params: { path: { id: booking.id } } }));
      toast.success(action === "cancel" ? t("cancelled", { name: booking.name }) : t("markedNoShow", { name: booking.name }));
    } catch (error) {
      toast.error(describeApiError(error, t("actionFailed")));
    } finally {
      setBusy(null);
      void reload();
    }
  };

  // rst-t5: seat from the back office (the tab opens at the booked table; a manager at no till, as Restaurant → Tables).
  const seat = async (booking: Booking) => {
    if (busy) return;
    setBusy(booking.id);
    try {
      await native(api.POST("/api/restaurant/bookings/{id}/seat", { params: { path: { id: booking.id } }, body: {} }));
      toast.success(t("seatedDone", { name: booking.name }));
    } catch (error) {
      toast.error(describeApiError(error, t("actionFailed")));
    } finally {
      setBusy(null);
      void reload();
    }
  };

  useOpenByAddress(() => setDialog({ booking: null }), Boolean(branch && reads?.bookings.ok));
  const header = (
    <RestaurantPageHeader
      title={t("title")}
      description={t("description")}
      branches={branches}
      branch={branch}
      primary={
        branch && reads?.bookings.ok ? (
          <Button type="button" onClick={() => setDialog({ booking: null })} data-add-booking="">
            <Plus className="size-4" />
            {t("add")}
          </Button>
        ) : null
      }
    />
  );

  if (!branch) {
    return (
      <PageShell>
        {header}
        <NoBranch />
      </PageShell>
    );
  }

  const dayTitle = (each: string) =>
    each === today ? t("today") : format.dateTime(dayStart(each, timeZone), { weekday: "long", day: "numeric", month: "long", timeZone });

  return (
    <PageShell data-reservations={branch.id}>
      {header}
      {reads && !reads.bookings.ok ? <ReadRefused message={reads.bookings.message} /> : null}
      {reads && !reads.plan.ok ? <ReadRefused message={reads.plan.message} /> : null}

      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor="reservations-day" className="text-caption text-ink-3">
            {t("day")}
          </Label>
          <div data-reservations-day="">
            <DateField id="reservations-day" className="w-64 max-w-full" value={day ?? ""} placeholder={t("upcoming")} onChange={(value) => goTo(value || null)} />
          </div>
        </div>
        {day ? (
          <Button type="button" variant="secondary" onClick={() => goTo(null)}>
            {t("upcoming")}
          </Button>
        ) : (
          <p className="pb-2 text-small text-ink-2">{t("upcomingHint")}</p>
        )}
      </div>

      <div className={cn("grid gap-6", waitlistOn ? "xl:grid-cols-[minmax(0,1fr)_24rem]" : null)}>
        <div className="min-w-0 space-y-6">
          {reads?.bookings.ok && bookings.length === 0 ? (
            <Card>
              <EmptyState kind="empty" icon={<CalendarClock />} title={day ? t("emptyDay") : t("empty")} />
            </Card>
          ) : null}

          {groups.map((group) => (
            <section key={group.day} className="space-y-2" data-booking-day={group.day}>
              <h2 className="text-small font-medium text-ink-2">{dayTitle(group.day)}</h2>
              <ul className="divide-y divide-border rounded-card border border-border bg-card shadow-card">
                {group.bookings.map((booking) => {
                  const open = booking.status === "booked";
                  return (
                    <li key={booking.id} className={cn("flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3", open ? null : "opacity-75")} data-booking={booking.name}>
                      <span className="w-32 shrink-0 whitespace-nowrap font-medium tabular-nums text-ink">
                        {timeOfDay(booking.startsAt, timeZone)}–{timeOfDay(booking.endsAt, timeZone)}
                      </span>
                      <span className="min-w-0 flex-1 basis-48">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-medium text-ink">{booking.name}</span>
                          <StatusBadge domain="reservation" state={booking.status} />
                        </span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-3 text-caption text-ink-3">
                          <span className="inline-flex items-center gap-1">
                            <Users className="size-3" />
                            {t("party", { count: booking.partySize })}
                          </span>
                          <span>{booking.tableName ?? t("noTable")}</span>
                          {booking.phone ? (
                            <span className="inline-flex items-center gap-1">
                              <Phone className="size-3" />
                              {booking.phone}
                            </span>
                          ) : null}
                          {booking.note ? <span className="truncate">{booking.note}</span> : null}
                          {booking.deposit ? (
                            <span className="inline-flex items-center gap-1" data-booking-deposit={booking.deposit.status}>
                              <HandCoins className="size-3" />
                              {t("depositBadge", { amount: fp(Number(booking.deposit.amount)), status: t(`depositStatuses.${booking.deposit.status}`) })}
                            </span>
                          ) : null}
                        </span>
                      </span>
                      {depositActions(booking).take || depositActions(booking).refund ? (
                        <span className="flex shrink-0 gap-1">
                          {depositActions(booking).take ? (
                            <Button type="button" size="sm" variant="outline" onClick={() => setDeposit({ booking, mode: "take" })} disabled={busy !== null} data-take-deposit={booking.name}>
                              {t("takeDeposit")}
                            </Button>
                          ) : null}
                          {depositActions(booking).refund ? (
                            <Button type="button" size="sm" variant="outline" onClick={() => setDeposit({ booking, mode: "refund" })} disabled={busy !== null} data-refund-deposit={booking.name}>
                              {t("refundDeposit")}
                            </Button>
                          ) : null}
                        </span>
                      ) : null}
                      {open ? (
                        <span className="flex shrink-0 flex-wrap gap-1">
                          <Button type="button" size="sm" onClick={() => void seat(booking)} disabled={busy !== null} data-seat-booking={booking.name}>
                            {t("seat")}
                          </Button>
                          <IconButton label={t("edit", { name: booking.name })} onClick={() => setDialog({ booking })} disabled={busy !== null}>
                            <Pencil />
                          </IconButton>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <IconButton label={tf("common.moreActions", "More actions")} disabled={busy !== null}>
                                <Ellipsis />
                              </IconButton>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              {mayMarkNoShow(booking, Date.now()) ? <DropdownMenuItem onSelect={() => setConfirming({ booking, action: "no-show" })} data-no-show-booking={booking.name}>{t("noShow")}</DropdownMenuItem> : null}
                              <DropdownMenuItem variant="destructive" onSelect={() => setConfirming({ booking, action: "cancel" })} data-cancel-booking={booking.name}>
                                {t("cancel")}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}

          {more ? (
            <div className="flex justify-center">
              <Button type="button" variant="secondary" onClick={() => void loadMore()}>
                {t("more")}
              </Button>
            </div>
          ) : null}
        </div>
        {waitlistOn ? <WaitlistPanel locationId={branch.id} className="h-fit xl:sticky xl:top-4" /> : null}
      </div>

      <BookingDialog
        open={dialog !== null}
        onOpenChange={(open) => !open && setDialog(null)}
        locationId={branch.id}
        booking={dialog?.booking ?? null}
        day={day ?? today}
        timeZone={timeZone}
        tables={tables}
        bookings={bookings}
        onSaved={(saved) => {
          toast.success(t("saved", { name: saved.name }));
          void reload();
        }}
      />
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
        onConfirm={() => {
          if (!confirming) return;
          const { booking, action } = confirming;
          setConfirming(null);
          void act(booking, action);
        }}
        type={confirming?.action === "cancel" ? "danger" : "warning"}
        title={confirming ? t(confirming.action === "cancel" ? "confirmCancel.title" : "confirmNoShow.title", { name: confirming.booking.name }) : ""}
        description={confirming ? t(confirming.action === "cancel" ? "confirmCancel.body" : "confirmNoShow.body") : ""}
        confirmText={confirming?.action === "cancel" ? t("cancel") : t("noShow")}
        cancelText={t("goBack")}
      />
      <BookingDepositDialog
        booking={deposit?.booking ?? null}
        mode={deposit?.mode ?? "take"}
        onClose={() => setDeposit(null)}
        onSaved={(saved) => {
          toast.success(deposit?.mode === "refund" ? t("depositRefunded", { name: saved.name }) : t("depositTaken", { name: saved.name }));
          setDeposit(null);
          void reload();
        }}
      />
    </PageShell>
  );
}
