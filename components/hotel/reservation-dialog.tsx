"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { ApiClientError, describeApiError } from "@/lib/api/client";
import { hGet, hPost, hPut, num, requestKey, todayDay, type Deposit, type Guest, type Reservation, type Room } from "@/lib/hotel/hotel-api";
import { useDeskTenders } from "@/lib/hotel/use-desk-tenders";
import { moneyTyped, takesAgent, type BookingSlipData, type StayPolicy, type StaySettlement } from "@/lib/hotel/hotel-booking-api";
import type { HotelCan } from "@/lib/hotel/hotel-sections";
import { GuestPapers } from "./papers/guest-papers";
import { printSlip, slipHtml } from "./booking-slip";
import { DeskDrawerLine, useDeskDrawer } from "./desk-drawer";
import { statusVariant } from "./reservations-section";
import { SettlementPanel } from "./settlement-panel";

/**
 * BT H1 Hotel (D-781): one booking: its rooms (type, plan, people, the room or "not assigned", each night's posted rate),
 * the staying guests, and what the desk does with it: assign a room, change the dates, confirm a hold, cancel with a
 * reason, mark a no-show, take a room out of a group, add a staying guest. Every change sends the version it read.
 *
 * HC lane C (D-812): the agent it came through, set or changed (HC-06); an advance taken on a confirmed booking only (HC-11,
 * Q15: a hold lapses by itself); cancel and no-show each asked to be confirmed, with the fee the booking's policy asks and the
 * advance held (HC-15), No-show shown from the arrival day only; after either, what is left to give back or to collect
 * (SettlementPanel); the confirmation slip printed or saved as PDF (HC-36).
 */

interface AgentOption {
  id: string;
  name: string;
  status: string;
}

/** The fee the booking's policy asks now (pure; the browser's clock stands in for the shop's, the server decides). */
export function policyFeeEstimate(policy: StayPolicy, booking: Pick<Reservation, "arrival" | "rooms">, kind: "cancel" | "no_show", now: Date = new Date()): number {
  const arrivalAt = new Date(`${booking.arrival}T${policy.checkInTime || "14:00"}:00`);
  const hoursBefore = (arrivalAt.getTime() - now.getTime()) / 3_600_000;
  if (kind === "cancel" && hoursBefore >= policy.freeCancelHours) return 0;
  const percent = kind === "cancel" ? policy.cancelFeePercent : policy.noShowFeePercent;
  const nights = kind === "cancel" ? policy.cancelFeeNights : policy.noShowFeeNights;
  const byNight = new Map<string, number>();
  for (const line of booking.rooms.filter((entry) => entry.status === "active")) for (const night of line.nights) byNight.set(night.night, (byNight.get(night.night) ?? 0) + num(night.amount));
  const base = [...byNight.keys()].sort().slice(0, Math.max(1, nights)).reduce((sum, night) => sum + (byNight.get(night) ?? 0), 0);
  return Math.round(((base * percent) / 100) * 100) / 100;
}

export function ReservationDialog({ id, branchId, can, onClose, onChanged }: { id: string; branchId: string; can: HotelCan; onClose: () => void; onChanged: () => void }) {
  const t = useTranslations("hotel.booking");
  const tc = useTranslations("hotel.bookingDesk");
  // POS-096 (D-822): an advance taken, and one given back by a cancellation, go through the drawer open at this device.
  const drawer = useDeskDrawer();
  // B3: the shop's switched-on ways to pay, in its currency (posmic POS-096 `useDeskTenders`).
  const tenders = useDeskTenders();
  const [booking, setBooking] = useState<Reservation | null>(null);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [dates, setDates] = useState<{ arrival: string; departure: string } | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [guestQuery, setGuestQuery] = useState("");
  // D-871 (POS-167, hotel port T4): the staying guest whose documents are shown; asked for only when Documents is pressed.
  const [papersOf, setPapersOf] = useState<string | null>(null);
  const tp = useTranslations("hotelPapers");
  const seesPapers = can.guestIds || can.reserve || can.frontDesk || can.setup;
  const [guestHits, setGuestHits] = useState<Guest[]>([]);
  // Hotel port T2 (B15): the guest list waiting for the desk's yes: a guest added stays in another booking on these nights.
  const [overlap, setOverlap] = useState<{ guests: Array<{ guestId: string; reservationRoomId: string | null; kind: "adult" | "child"; isPrimary: boolean }>; message: string } | null>(null);
  const tob = useTranslations("hotelPort.booking");
  // BT hotel test fixes (D-796): the room a staying guest is added to, and the advance a cancellation gives back (less a fee).
  const [guestRoom, setGuestRoom] = useState("");
  const [advance, setAdvance] = useState(0);
  const [cancelFee, setCancelFee] = useState("");
  const [confirming, setConfirming] = useState<null | "cancel" | "noShow">(null);
  const [slip, setSlip] = useState<BookingSlipData | null>(null);
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [settlement, setSettlement] = useState<StaySettlement | null>(null);
  const [advanceForm, setAdvanceForm] = useState<{ amount: string; method: string; reference: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const read = await hGet<Reservation>(`/reservations/${id}`);
      setBooking(read);
      setDates({ arrival: read.arrival, departure: read.departure });
      if (can.reserve) setRooms((await hGet<{ rooms: Room[] }>("/rooms", { locationId: read.locationId || branchId })).rooms);
      const deposits = await hGet<{ deposits: Deposit[] }>("/deposits", { reservationId: id }).catch(() => ({ deposits: [] as Deposit[] }));
      setAdvance(deposits.deposits.filter((entry) => entry.status === "held").reduce((sum, entry) => sum + num(entry.heldAmount), 0));
      setSlip(await hGet<BookingSlipData>(`/reservations/${id}/slip`).catch(() => null));
      if (read.status === "cancelled" || read.status === "no_show") setSettlement((await hGet<{ settlement: StaySettlement | null }>(`/reservations/${id}/settlement`).catch(() => ({ settlement: null }))).settlement);
      else setSettlement(null);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
      onClose();
    }
  }, [id, branchId, can.reserve, onClose, t]);
  useEffect(() => void load(), [load]);

  useEffect(() => {
    if (!can.reserve) return;
    hGet<{ agents: AgentOption[] }>("/agents", {})
      .then((answer) => setAgents(answer.agents.filter((agent) => agent.status === "active")))
      .catch(() => setAgents([]));
  }, [can.reserve]);

  useEffect(() => {
    if (guestQuery.trim().length < 2) {
      setGuestHits([]);
      return;
    }
    const timer = setTimeout(() => {
      hGet<{ guests: Guest[] }>("/guests", { q: guestQuery.trim() })
        .then((answer) => setGuestHits(answer.guests.slice(0, 8)))
        .catch(() => setGuestHits([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [guestQuery]);

  const run = async (work: () => Promise<Reservation>) => {
    setBusy(true);
    try {
      const next = await work();
      setBooking(next);
      setDates({ arrival: next.arrival, departure: next.departure });
      onChanged();
      return next;
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const open = booking && (booking.status === "hold" || booking.status === "confirmed");
  const version = booking?.version;
  const activeRooms = booking?.rooms.filter((line) => line.status === "active") ?? [];
  // A new staying guest goes to the room picked, else the first room with no guest yet; the room's first guest is its primary.
  const targetRoom = activeRooms.find((line) => line.id === guestRoom) ?? activeRooms.find((line) => !line.guest) ?? activeRooms[0];
  const policy = slip?.policy ?? null;
  const policyText = (value: StayPolicy) =>
    tc("policyText", { hours: value.freeCancelHours, cancelPercent: value.cancelFeePercent, cancelNights: value.cancelFeeNights, noShowPercent: value.noShowFeePercent, noShowNights: value.noShowFeeNights });
  // HC-15: No-show only from the arrival day.
  const arrived = booking ? todayDay() >= booking.arrival : false;
  const agentName = booking?.agentId ? (agents.find((agent) => agent.id === booking.agentId)?.name ?? slip?.agentName ?? "") : null;

  const afterClosing = async (next: Reservation | null) => {
    if (!next) return;
    setConfirming(null);
    setCancelReason("");
    setCancelFee("");
    setAdvance(0);
    await load();
  };

  const cancel = async () => {
    if (!booking) return;
    const typed = moneyTyped(cancelFee);
    if (!typed.ok) {
      toast.error(tc(`fee.${typed.problem}`));
      return;
    }
    await afterClosing(await run(() => hPost<Reservation>(`/reservations/${booking.id}/cancel`, { reason: cancelReason.trim(), version, ...drawer.body(), ...(typed.amount !== null && can.folio ? { fee: cancelFee.trim() } : {}) })));
  };

  const takeAdvance = async () => {
    if (!booking || !advanceForm) return;
    const typed = moneyTyped(advanceForm.amount);
    if (!typed.ok || !typed.amount) {
      toast.error(tc("advanceAmount"));
      return;
    }
    setBusy(true);
    try {
      await hPost<Deposit>("/deposits", { reservationId: booking.id, amount: advanceForm.amount.trim(), method: advanceForm.method, reference: advanceForm.reference.trim() || null, requestKey: advanceForm.key, ...drawer.body() });
      toast.success(tc("advanceTaken", { amount: advanceForm.amount.trim() }));
      setAdvanceForm(null);
      onChanged();
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  const print = () => {
    if (!slip || !booking) return;
    const words = {
      title: tc("slip.title"),
      booking: tc("slip.booking"),
      status: tc("slip.status"),
      booker: tc("slip.booker"),
      phone: tc("slip.phone"),
      stay: tc("slip.stay"),
      room: tc("slip.room"),
      notAssigned: t("notAssigned"),
      plan: tc("slip.plan"),
      people: tc("slip.people"),
      night: tc("slip.night"),
      amount: tc("slip.amount"),
      total: tc("slip.total"),
      advance: tc("slip.advance"),
      balance: tc("slip.balance"),
      agent: tc("slip.agent"),
      guests: tc("slip.guests"),
      requests: tc("slip.requests"),
      policy: tc("slip.policy"),
      printed: tc("slip.printed"),
      footer: tc("slip.footer"),
    };
    const stay = t("stay", { arrival: slip.reservation.arrival, departure: slip.reservation.departure, nights: slip.reservation.nights, adults: slip.reservation.adults, children: slip.reservation.children });
    if (!printSlip(slipHtml(slip, words, policyText(slip.policy), stay, t(`statuses.${slip.reservation.status}`)))) toast.error(tc("slip.blocked"));
  };

  return (
    <Dialog open onOpenChange={(value) => (value ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto" data-testid="hotel-booking">
        <DialogHeader>
          <DialogTitle>{booking ? t("title", { number: booking.number }) : t("loading")}</DialogTitle>
        </DialogHeader>
        {booking ? (
          <div className="space-y-4 text-small">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={statusVariant(booking.status, booking.holdExpired)}>{booking.holdExpired ? t("holdExpired") : t(`statuses.${booking.status}`)}</Badge>
              <span className="font-medium">{booking.booker.name}</span>
              {booking.booker.phone ? <span className="text-ink-3">{booking.booker.phone}</span> : null}
              {booking.groupName ? <span className="text-ink-3">· {booking.groupName}</span> : null}
              <span className="text-ink-3">· {t(`sources.${booking.source}`)}{booking.sourceRef ? ` ${booking.sourceRef}` : ""}</span>
              {agentName ? <Badge variant="info">{tc("agentIs", { name: agentName })}</Badge> : null}
              {slip ? <Button size="sm" variant="ghost" className="ms-auto" onClick={print} data-testid="hotel-booking-print">{tc("print")}</Button> : null}
            </div>
            <p>{t("stay", { arrival: booking.arrival, departure: booking.departure, nights: booking.nights, adults: booking.adults, children: booking.children })} · <span className="font-semibold">{t("total", { amount: booking.roomTotal })}</span></p>
            {booking.holdUntil && booking.status === "hold" ? <p className="text-ink-3">{t("holdUntil", { at: new Date(booking.holdUntil).toLocaleString() })}</p> : null}
            {booking.specialRequests ? <p className="text-ink-3">{t("requests")}: {booking.specialRequests}</p> : null}
            {booking.cancelReason ? <p className="text-ink-3">{t("cancelReason")}: {booking.cancelReason}</p> : null}
            {advance > 0 ? <Badge variant="warning">{t("advanceHeld", { amount: advance })}</Badge> : null}

            <ul className="divide-y divide-border rounded-card border border-border bg-card shadow-card">
              {activeRooms.map((line) => (
                <li key={line.id} className="space-y-2 px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <span className="font-medium">{line.roomType.name}</span> · {line.room ? t("room", { number: line.room.number }) : t("notAssigned")}
                      <span className="block text-ink-3">
                        {line.ratePlan ? `${line.ratePlan.name} · ` : t("typedRate") + " · "}
                        {t(`meals.${line.mealPlan}`)} · {t("people", { adults: line.adults, children: line.children })}
                        {line.extraBeds ? ` · ${t("extraBeds", { count: line.extraBeds })}` : ""}
                        {line.guest ? ` · ${line.guest.fullName}` : ""}
                      </span>
                    </span>
                    <span className="font-medium">{line.lineTotal}</span>
                  </div>
                  {open && can.reserve ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <NativeSelect
                        className="w-56"
                        aria-label={t("assign")}
                        value=""
                        onChange={(event) => {
                          const roomId = event.target.value;
                          if (roomId) void run(() => hPost<Reservation>(`/reservations/${booking.id}/rooms/${line.id}/assign`, { roomId, version }));
                        }}
                      >
                        <option value="">{t("assign")}</option>
                        {rooms.map((room) => <option key={room.id} value={room.id}>{room.number} · {room.roomType.name}{room.roomType.id !== line.roomType.id ? ` (${t("otherType")})` : ""}</option>)}
                      </NativeSelect>
                      {activeRooms.length > 1 ? <Button size="sm" variant="ghost" onClick={() => void run(() => hPost<Reservation>(`/reservations/${booking.id}/rooms/${line.id}/cancel`, { version }))}>{t("cancelRoom")}</Button> : null}
                    </div>
                  ) : null}
                  <details>
                    <summary className="cursor-pointer text-ink-3">{t("nights", { count: line.nights.length })}</summary>
                    <table className="mt-1 w-full">
                      <tbody>
                        {line.nights.map((night) => (
                          <tr key={night.id} className="border-t">
                            <td className="py-0.5">{night.night}</td>
                            <td className="py-0.5 text-ink-3">{night.room.number}</td>
                            <td className="py-0.5 text-ink-3">{t(`priceSources.${night.priceSource}`)}</td>
                            <td className="py-0.5 text-end">{night.rate}</td>
                            <td className="py-0.5 text-end font-medium">{night.amount}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                </li>
              ))}
            </ul>

            {/* HC-06: the agent, company or OTA it came through, set or changed until check-out. */}
            {can.reserve && (open || booking.status === "in_house") && (takesAgent(booking.source) || booking.agentId) ? (
              <label className="block" data-testid="hotel-booking-agent-change">
                <span className="block text-ink-3">{tc("agent")}</span>
                <NativeSelect
                  className="w-72"
                  aria-label={tc("agent")}
                  value={booking.agentId ?? ""}
                  disabled={busy}
                  onChange={(event) => void run(() => hPut<Reservation>(`/reservations/${booking.id}/agent`, { agentId: event.target.value || null, version }))}
                >
                  <option value="">{tc("noAgent")}</option>
                  {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                </NativeSelect>
              </label>
            ) : null}

            <div className="space-y-2">
              <h3 className="font-semibold">{t("guests")}</h3>
              <ul className="space-y-1">
                {booking.guests.map((guest) => (
                  <li key={guest.id} className="flex flex-wrap items-center gap-2">
                    <span>{guest.fullName}</span>
                    {guest.isPrimary ? <Badge variant="info">{t("primary")}</Badge> : null}
                    {guest.vip ? <Badge variant="violet">{t("vip")}</Badge> : null}
                    <span className="text-ink-3">{t(`kinds.${guest.kind}`)}</span>
                    {seesPapers ? <Button size="sm" variant="ghost" aria-expanded={papersOf === guest.guestId} onClick={() => setPapersOf(papersOf === guest.guestId ? null : guest.guestId)}>{tp("title")}</Button> : null}
                    {papersOf === guest.guestId ? <GuestPapers guestId={guest.guestId} optional={false} className="basis-full" /> : null}
                  </li>
                ))}
                {booking.guests.length === 0 ? <li className="text-ink-3">{t("noGuests")}</li> : null}
              </ul>
              {open && can.reserve ? (
                <div className="space-y-1">
                  {/* BT hotel test fixes (D-796): a group booking picks the room a staying guest goes to. */}
                  {activeRooms.length > 1 ? (
                    <NativeSelect className="w-64" aria-label={t("guestRoom")} value={targetRoom?.id ?? ""} onChange={(event) => setGuestRoom(event.target.value)}>
                      {activeRooms.map((line) => <option key={line.id} value={line.id}>{line.room ? t("room", { number: line.room.number }) : line.roomType.name}{line.guest ? ` · ${line.guest.fullName}` : ""}</option>)}
                    </NativeSelect>
                  ) : null}
                  <Input aria-label={t("addGuest")} placeholder={t("addGuest")} value={guestQuery} onChange={(event) => setGuestQuery(event.target.value)} />
                  {guestHits.map((guest) => (
                    <button
                      key={guest.id}
                      type="button"
                      className="block w-full rounded-control px-2 py-1 text-start hover:bg-subtle"
                      onClick={() => {
                        const next = [
                          ...booking.guests.map((entry) => ({ guestId: entry.guestId, reservationRoomId: entry.reservationRoomId, kind: entry.kind, isPrimary: entry.isPrimary })),
                          ...(booking.guests.some((entry) => entry.guestId === guest.id) ? [] : [{ guestId: guest.id, reservationRoomId: targetRoom?.id ?? null, kind: "adult" as const, isPrimary: !booking.guests.some((entry) => entry.isPrimary && entry.reservationRoomId === targetRoom?.id) }]),
                        ];
                        setGuestQuery("");
                        void run(async () => {
                          try {
                            return await hPut<Reservation>(`/reservations/${booking.id}/guests`, { guests: next, version });
                          } catch (error) {
                            const said = error instanceof ApiClientError ? error.errors?.acceptOverlap?.[0] : undefined;
                            if (!said) throw error;
                            setOverlap({ guests: next, message: said });
                            return booking;
                          }
                        });
                      }}
                    >
                      {guest.fullName}
                      {guest.phone ? <span className="text-ink-3"> · {guest.phone}</span> : null}
                    </button>
                  ))}
                  {overlap ? (
                    <div className="space-y-2 rounded-md border border-status-warning-line p-2" role="alertdialog" data-testid="hotel-booking-guest-overlap">
                      <p className="font-medium">{overlap.message}</p>
                      <p className="text-ink-3">{tob("overlapAsk")}</p>
                      <div className="flex gap-2">
                        <Button size="sm" disabled={busy} onClick={() => void run(async () => { const answer = await hPut<Reservation>(`/reservations/${booking.id}/guests`, { guests: overlap.guests, version, acceptOverlap: true }); setOverlap(null); return answer; })}>{tob("overlapAdd")}</Button>
                        <Button size="sm" variant="ghost" onClick={() => setOverlap(null)}>{tob("overlapKeep")}</Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>

            {open && can.reserve && dates ? (
              <div className="flex flex-wrap items-end gap-2 border-t pt-3">
                <div className="space-y-1.5">
                  <Label htmlFor="reservation-arrival">{t("arrival")}</Label>
                  <DateField id="reservation-arrival" className="w-44" value={dates.arrival} onChange={(value) => setDates({ ...dates, arrival: value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="reservation-departure">{t("departure")}</Label>
                  <DateField id="reservation-departure" className="w-44" value={dates.departure} onChange={(value) => setDates({ ...dates, departure: value })} />
                </div>
                <Button size="sm" variant="secondary" disabled={dates.arrival === booking.arrival && dates.departure === booking.departure} onClick={() => void run(() => hPost<Reservation>(`/reservations/${booking.id}/amend`, { ...dates, version }))}>{t("amend")}</Button>
              </div>
            ) : null}

            {/* HC-11 (Q15): an advance on a confirmed booking only; a hold lapses by itself. */}
            {open && can.deposits ? (
              booking.status === "confirmed" ? (
                advanceForm ? (
                  <div className="flex flex-wrap items-center gap-2 border-t pt-3" data-testid="hotel-booking-advance">
                    <div className="w-full"><DeskDrawerLine state={drawer} /></div>
                    <Input className="w-32" inputMode="decimal" aria-label={tc("advanceAmountLabel")} placeholder={tc("advanceAmountLabel")} value={advanceForm.amount} onChange={(event) => setAdvanceForm({ ...advanceForm, amount: event.target.value })} />
                    <NativeSelect className="w-36" aria-label={tc("advanceMethod")} value={advanceForm.method} onChange={(event) => setAdvanceForm({ ...advanceForm, method: event.target.value })}>
                      {tenders.map((tender) => <option key={tender} value={tender}>{tc(`methods.${tender}`)}</option>)}
                    </NativeSelect>
                    <Input className="w-44" aria-label={tc("advanceReference")} placeholder={tc("advanceReference")} value={advanceForm.reference} onChange={(event) => setAdvanceForm({ ...advanceForm, reference: event.target.value })} />
                    <Button size="sm" disabled={busy} onClick={() => void takeAdvance()}>{tc("advanceSave")}</Button>
                    <Button size="sm" variant="ghost" onClick={() => setAdvanceForm(null)}>{tc("close")}</Button>
                  </div>
                ) : (
                  <Button size="sm" variant="secondary" onClick={() => setAdvanceForm({ amount: "", method: "cash", reference: "", key: requestKey("hb_adv") })}>{tc("takeAdvance")}</Button>
                )
              ) : (
                <p className="text-ink-3">{tc("advanceNeedsConfirmed")}</p>
              )
            ) : null}

            {open && can.reserve ? (
              <div className="space-y-2 border-t pt-3">
                <div className="flex flex-wrap gap-2">
                  {booking.status === "hold" ? <Button size="sm" disabled={busy} onClick={() => void run(() => hPost<Reservation>(`/reservations/${booking.id}/confirm`, { version }))}>{t("confirm")}</Button> : null}
                  {arrived ? <Button size="sm" variant="secondary" onClick={() => setConfirming("noShow")}>{t("noShow")}</Button> : null}
                  <Button size="sm" variant="ghost" onClick={() => setConfirming("cancel")}>{t("cancel")}</Button>
                </div>
                {confirming ? (
                  <div className="space-y-2 rounded-card border border-status-warning-line p-3 bg-card shadow-card" role="alertdialog" data-testid="hotel-booking-confirm">
                    <p className="font-medium">{confirming === "cancel" ? tc("confirmCancel", { number: booking.number }) : tc("confirmNoShow", { number: booking.number })}</p>
                    {policy ? (
                      <p>{tc("policyFee", { fee: policyFeeEstimate(policy, booking, confirming === "cancel" ? "cancel" : "no_show").toFixed(2), advance: advance.toFixed(2) })}</p>
                    ) : null}
                    {policy ? <p className="text-ink-3">{policyText(policy)}</p> : null}
                    {advance > 0 ? <DeskDrawerLine state={drawer} /> : null}
                    {confirming === "cancel" ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Input className="w-64" aria-label={t("cancelReason")} placeholder={t("cancelReason")} value={cancelReason} onChange={(event) => setCancelReason(event.target.value)} />
                        {can.folio ? <Input className="w-48" inputMode="decimal" aria-label={tc("feeOwn")} placeholder={tc("feeOwn")} value={cancelFee} onChange={(event) => setCancelFee(event.target.value)} /> : null}
                      </div>
                    ) : null}
                    <div className="flex gap-2">
                      {confirming === "cancel" ? (
                        <Button size="sm" variant="destructive" disabled={busy || !cancelReason.trim()} onClick={() => void cancel()}>{t("cancelConfirm")}</Button>
                      ) : (
                        <Button size="sm" variant="destructive" disabled={busy} onClick={() => void run(() => hPost<Reservation>(`/reservations/${booking.id}/no-show`, { version, ...drawer.body() })).then(afterClosing)}>{tc("noShowConfirm")}</Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>{tc("keep")}</Button>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            {settlement ? <SettlementPanel settlement={settlement} canAct={can.folio} onChanged={setSettlement} /> : null}

            <details>
              <summary className="cursor-pointer text-ink-3">{t("history")}</summary>
              <ul className="mt-1 space-y-0.5 text-ink-3">
                {booking.events.map((event, index) => <li key={`${event.at}-${index}`}>{new Date(event.at).toLocaleString()} · {t(`events.${event.kind}`)}</li>)}
              </ul>
            </details>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
