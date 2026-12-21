"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { addDays, hGet, hPost, num, requestKey, type Availability, type Deposit, type DeskTender, type IssuedKey, type Reservation, type Room, type Stay, type StayTimeQuote } from "@/lib/hotel/hotel-api";
import { useDeskTenders } from "@/lib/hotel/use-desk-tenders";
import type { HotelCan } from "@/lib/hotel/hotel-sections";
import { GuestPapers } from "./papers/guest-papers";
import { DeskDrawerLine, useDeskDrawer } from "./desk-drawer";
import { statusVariant } from "./reservations-section";
import { MinibarCountDialog } from "./minibar-count-dialog";

/** Focuses a part the dialog was opened for, which brings it into view (the dialog then keeps that focus). */
const focusOnMount = (node: HTMLElement | null) => node?.focus();

/**
 * BT H2 Hotel (D-784): one stay at the front desk. Before the arrival: what is missing (a room to assign, a guest to register:
 * the booking opens for both), the early check-in's charge now, check-in (the charge by the policy or waived, a dirty room
 * accepted) and the deposit. In the house: the keys, a room move, the deposit (refund, keep for damages), the nights posted, the
 * stay ended today, the check-out prepared (the last nights and a late check-out's charge), then checked out once its folios
 * are settled. Every change sends the version it read.
 *
 * HC lane C (D-812): a room move is asked to be confirmed, with its reason (HC-15); after a move the new key is the room's
 * key and the old ones show as replaced (L-04).
 */
export function StayDialog({ id, can, startAt, onClose, onChanged, onOpenBooking, onOpenFolio }: { id: string; can: HotelCan; /** D-820: opened at its check-out (the room map). */ startAt?: "checkOut"; onClose: () => void; onChanged: () => void; onOpenBooking: (id: string) => void; onOpenFolio: (id: string) => void }) {
  const t = useTranslations("hotel.stay");
  // B3: the deposit offers the shop's switched-on ways to pay, in its currency.
  const tenders = useDeskTenders();
  const [stay, setStay] = useState<Stay | null>(null);
  const [rooms, setRooms] = useState<Room[]>([]);
  // BT hotel test fixes (D-796): the rooms free on every night left of the stay; a move offers only those.
  const [freeIds, setFreeIds] = useState<Set<string> | null>(null);
  const [earlyCharge, setEarlyCharge] = useState<"policy" | "waive">("policy");
  const [lateCharge, setLateCharge] = useState<"policy" | "waive">("policy");
  const [acceptDirty, setAcceptDirty] = useState(false);
  const [deposit, setDeposit] = useState<{ amount: string; method: DeskTender; reference: string; key: string }>(() => ({ amount: "", method: "cash", reference: "", key: requestKey("hdep") }));
  // HC lane B (D-811, HC-03): a deposit taken or given back goes into the drawer open at this device (or, without one, a reason).
  const drawer = useDeskDrawer();
  const [keep, setKeep] = useState<{ id: string; amount: string; reason: string } | null>(null);
  const [issued, setIssued] = useState<IssuedKey[]>([]);
  // Hotel port T2 (B13): `dirty`: the new room is not cleaned yet, so the move asks for `acceptDirty` as check-in does.
  const [move, setMove] = useState<{ lineId: string; roomId: string; number: string; reason: string; dirty: boolean; acceptDirty: boolean } | null>(null);
  // L-04: the key a move issued, per room of the booking (the older keys of that room are replaced).
  const [movedKeys, setMovedKeys] = useState<Record<string, string>>({});
  const tm = useTranslations("hotel.stayMove");
  const [busy, setBusy] = useState(false);
  // HC lane D (D-813, HC-14): the minibar count at Prepare check-out.
  const [minibarOpen, setMinibarOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const read = await hGet<Stay>(`/stays/${id}`);
      setStay(read);
      if (can.frontDesk && read.reservation.status === "in_house") {
        setRooms((await hGet<{ rooms: Room[] }>("/rooms", { locationId: read.reservation.locationId })).rooms);
        if (read.today < read.reservation.departure) {
          const free = await hGet<Availability>("/availability", { locationId: read.reservation.locationId, arrival: read.today, departure: read.reservation.departure, adults: 1, children: 0 }).catch(() => null);
          setFreeIds(free ? new Set(free.types.flatMap((type) => type.freeRooms.map((room) => room.id))) : null);
        } else setFreeIds(null);
      }
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
      onClose();
    }
  }, [id, can.frontDesk, onClose, t]);
  useEffect(() => void load(), [load]);

  const run = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await work();
      if (done) toast.success(done);
      onChanged();
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  if (!stay) return null;
  const booking = stay.reservation;
  const version = booking.version;
  const active = booking.rooms.filter((line) => line.status === "active");
  const unassigned = active.filter((line) => !line.roomAssigned).length;
  const unregistered = active.filter((line) => !line.guest).length;
  const quotes = (list: StayTimeQuote[] | null) => (list ?? []).filter((quote) => num(quote.charge.amount) > 0);

  return (
    <Dialog open onOpenChange={(value) => (value ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto" data-testid="hotel-stay">
        <DialogHeader>
          <DialogTitle>{t("title", { number: booking.number })}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 text-small">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={statusVariant(booking.status)}>{t(`statuses.${booking.status}`)}</Badge>
            <span className="font-medium">{booking.booker.name}</span>
            <span className="text-ink-3">{t("dates", { arrival: booking.arrival, departure: booking.departure, nights: booking.nights })}</span>
            <Button size="sm" variant="ghost" onClick={() => onOpenBooking(booking.id)}>{t("openBooking")}</Button>
          </div>

          <ul className="divide-y divide-border rounded-card border border-border bg-card shadow-card">
            {active.map((line) => {
              const keys = stay.keys.find((entry) => entry.lineId === line.id);
              return (
                <li key={line.id} className="space-y-1 px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <span className="font-medium">{line.room ? t("room", { number: line.room.number }) : t("notAssigned")}</span> · {line.roomType.name}
                      {line.guest ? ` · ${line.guest.fullName}` : <span className="text-ink-3"> · {t("noGuest")}</span>}
                    </span>
                    {keys && keys.keys.length ? (
                      movedKeys[line.id] ? (
                        <span className="text-ink-3">
                          {tm("currentKey", { code: movedKeys[line.id] })}
                          {keys.keys.some((key) => key.code !== movedKeys[line.id]) ? ` · ${tm("replaced", { codes: keys.keys.filter((key) => key.code !== movedKeys[line.id]).map((key) => key.code).join(", ") })}` : ""}
                        </span>
                      ) : (
                        <span className="text-ink-3">{t("keys", { codes: keys.keys.map((key) => key.code).join(", ") })}</span>
                      )
                    ) : movedKeys[line.id] ? <span className="text-ink-3">{tm("currentKey", { code: movedKeys[line.id] })}</span> : null}
                  </div>
                  {booking.status === "in_house" && can.frontDesk ? (
                    <NativeSelect
                      className="w-64"
                      aria-label={t("move")}
                      value=""
                      disabled={busy}
                      onChange={(event) => {
                        const roomId = event.target.value;
                        // HC-15: a move is confirmed, with its reason, before anything changes.
                        const picked = rooms.find((room) => room.id === roomId);
                        if (roomId) setMove({ lineId: line.id, roomId, number: picked?.number ?? "", reason: "", dirty: picked?.housekeeping === "dirty", acceptDirty: false });
                      }}
                    >
                      <option value="">{t("move")}</option>
                      {rooms.filter((room) => room.id !== line.room?.id && room.occupancy === "vacant" && !room.outOfOrderToday && (!freeIds || freeIds.has(room.id))).map((room) => (
                        <option key={room.id} value={room.id}>{room.number} · {room.roomType.name}</option>
                      ))}
                    </NativeSelect>
                  ) : null}
                  {move && move.lineId === line.id ? (
                    <div className="space-y-2 rounded-control border border-status-warning-line p-2" role="alertdialog" data-testid="hotel-stay-move-confirm">
                      <p className="font-medium">{tm("confirm", { from: line.room?.number ?? "", to: move.number })}</p>
                      <Input aria-label={tm("reason")} placeholder={tm("reason")} value={move.reason} onChange={(event) => setMove({ ...move, reason: event.target.value })} />
                      {move.dirty ? (
                        <label className="flex items-center gap-1" data-testid="hotel-stay-move-dirty">
                          <input type="checkbox" checked={move.acceptDirty} onChange={(event) => setMove({ ...move, acceptDirty: event.target.checked })} />
                          {t("acceptDirty")}
                        </label>
                      ) : null}
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          disabled={busy || !move.reason.trim() || (move.dirty && !move.acceptDirty)}
                          onClick={() =>
                            void run(async () => {
                              const answer = await hPost<{ stay: Stay; key: IssuedKey | null }>(`/stays/${booking.id}/rooms/${line.id}/move`, { roomId: move.roomId, version, reason: move.reason.trim(), ...(move.dirty ? { acceptDirty: move.acceptDirty } : {}) });
                              const issuedKey = answer.key;
                              if (issuedKey) setMovedKeys((before) => ({ ...before, [line.id]: issuedKey.code }));
                              // Hotel port T2 (B12): "Keys issued" names the moved room's new key, not the card it replaced.
                              const oldCodes = new Set((keys?.keys ?? []).map((entry) => entry.code));
                              setIssued((before) => (before.some((entry) => oldCodes.has(entry.code)) ? [...before.filter((entry) => !oldCodes.has(entry.code)), ...(issuedKey ? [issuedKey] : [])] : before));
                              setMove(null);
                            }, t("moved"))
                          }
                        >
                          {tm("move")}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setMove(null)}>{tm("keep")}</Button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>

          {booking.status === "confirmed" ? (
            <div className="space-y-2 border-t pt-3">
              <h3 className="font-semibold">{t("checkInTitle")}</h3>
              {unassigned ? <p><Badge variant="warning">{t("assignFirst", { count: unassigned })}</Badge></p> : null}
              {unregistered ? <p><Badge variant="warning">{t("registerFirst", { count: unregistered })}</Badge></p> : null}
              {/* D-871 (POS-167, hotel port T4): each room's guest's documents, attached at check-in. */}
              {can.guestIds || can.reserve || can.frontDesk || can.setup
                ? active.map((line) => (line.guest ? <div key={line.id} className="space-y-1 rounded-md border p-2"><p className="text-small text-ink-3">{line.room ? t("room", { number: line.room.number }) : t("notAssigned")} · {line.guest.fullName}</p><GuestPapers guestId={line.guest.id} optional={false} /></div> : null))
                : null}
              {quotes(stay.early).map((quote) => (
                <p key={quote.lineId} className="text-ink-3">{t("earlyQuote", { room: quote.roomNumber ?? "", minutes: quote.charge.minutes, percent: quote.charge.percent, amount: quote.charge.amount })}</p>
              ))}
              {can.frontDesk ? (
                <div className="flex flex-wrap items-center gap-2">
                  {quotes(stay.early).length && can.rateOverride ? (
                    <NativeSelect className="w-48" aria-label={t("earlyCharge")} value={earlyCharge} onChange={(event) => setEarlyCharge(event.target.value as "policy" | "waive")}>
                      <option value="policy">{t("chargePolicy")}</option>
                      <option value="waive">{t("chargeWaive")}</option>
                    </NativeSelect>
                  ) : null}
                  <label className="flex items-center gap-1">
                    <input type="checkbox" checked={acceptDirty} onChange={(event) => setAcceptDirty(event.target.checked)} />
                    {t("acceptDirty")}
                  </label>
                  <Button
                    size="sm"
                    disabled={busy || unassigned > 0}
                    onClick={() =>
                      void run(async () => {
                        const answer = await hPost<{ stay: Stay; keys: IssuedKey[] }>(`/stays/${booking.id}/check-in`, { version, earlyCharge, acceptDirty });
                        setIssued(answer.keys);
                      }, t("checkedIn"))
                    }
                  >
                    {t("checkIn")}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
          {issued.length ? <p className="font-medium">{t("keysIssued", { codes: issued.map((key) => key.code).join(", ") })}</p> : null}

          <div className="space-y-2 border-t pt-3">
            <h3 className="font-semibold">{t("depositsTitle", { held: stay.depositHeld })}</h3>
            {can.deposits ? <DeskDrawerLine state={drawer} /> : null}
            <ul className="space-y-1">
              {stay.deposits.map((entry: Deposit) => (
                <li key={entry.id} className="flex flex-wrap items-center gap-2">
                  <span>{t("depositLine", { amount: entry.amount, method: entry.method, held: entry.heldAmount })}</span>
                  <Badge variant={entry.status === "held" ? "info" : "neutral"}>{t(`depositStatuses.${entry.status}`)}</Badge>
                  {entry.status === "held" && can.deposits ? (
                    <>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => hPost<Deposit>(`/deposits/${entry.id}/refund`, { ...drawer.body() }), t("refunded"))}>{t("refund")}</Button>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setKeep({ id: entry.id, amount: "", reason: "" })}>{t("keep")}</Button>
                    </>
                  ) : null}
                </li>
              ))}
              {stay.deposits.length === 0 ? <li className="text-ink-3">{t("noDeposits")}</li> : null}
            </ul>
            {keep ? (
              <div className="flex flex-wrap items-center gap-2">
                <Input className="w-32" inputMode="decimal" aria-label={t("keepAmount")} placeholder={t("keepAmount")} value={keep.amount} onChange={(event) => setKeep({ ...keep, amount: event.target.value })} />
                <Input className="w-64" aria-label={t("keepReason")} placeholder={t("keepReason")} value={keep.reason} onChange={(event) => setKeep({ ...keep, reason: event.target.value })} />
                <Button size="sm" disabled={busy || !(num(keep.amount) > 0) || !keep.reason.trim()} onClick={() => void run(async () => { await hPost<Deposit>(`/deposits/${keep.id}/keep`, { amount: keep.amount, reason: keep.reason.trim() }); setKeep(null); }, t("kept"))}>{t("keepConfirm")}</Button>
              </div>
            ) : null}
            {can.deposits && (booking.status === "confirmed" || booking.status === "in_house") ? (
              <div className="flex flex-wrap items-center gap-2">
                <Input className="w-32" inputMode="decimal" aria-label={t("depositAmount")} placeholder={t("depositAmount")} value={deposit.amount} onChange={(event) => setDeposit({ ...deposit, amount: event.target.value })} />
                <NativeSelect className="w-36" aria-label={t("depositMethod")} value={deposit.method} onChange={(event) => setDeposit({ ...deposit, method: event.target.value as DeskTender })}>
                  {tenders.map((method) => <option key={method} value={method}>{t(`tenders.${method}`)}</option>)}
                </NativeSelect>
                <Input className="w-40" aria-label={t("reference")} placeholder={t("reference")} value={deposit.reference} onChange={(event) => setDeposit({ ...deposit, reference: event.target.value })} />
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy || !(num(deposit.amount) > 0)}
                  onClick={() =>
                    void run(async () => {
                      await hPost<Deposit>("/deposits", { reservationId: booking.id, amount: deposit.amount, method: deposit.method, reference: deposit.reference.trim() || null, requestKey: deposit.key, ...drawer.body() });
                      setDeposit({ amount: "", method: deposit.method, reference: "", key: requestKey("hdep") });
                    }, t("depositTaken"))
                  }
                >
                  {t("takeDeposit")}
                </Button>
              </div>
            ) : null}
          </div>

          <div className="space-y-2 border-t pt-3">
            <h3 className="font-semibold">{t("foliosTitle")}</h3>
            <ul className="divide-y divide-border rounded-card border border-border bg-card shadow-card">
              {stay.folios.map((folio) => (
                <li key={folio.id}>
                  <button type="button" className="flex w-full items-center justify-between gap-2 px-3 py-2 text-start hover:bg-subtle" onClick={() => onOpenFolio(folio.id)}>
                    <span>
                      <span className="font-medium">{folio.number}</span> · {t(`folioKinds.${folio.kind}`)} · {folio.payer.name}
                    </span>
                    <span className="flex items-center gap-2">
                      <span>{t("balance", { amount: folio.balance })}</span>
                      <Badge variant={folio.status === "closed" ? "neutral" : folio.status === "billed" ? "warning" : "info"}>{t(`folioStatuses.${folio.status}`)}</Badge>
                    </span>
                  </button>
                </li>
              ))}
              {stay.folios.length === 0 ? <li className="px-3 py-2 text-ink-3">{t("noFolios")}</li> : null}
            </ul>
          </div>

          {booking.status === "in_house" && can.frontDesk ? (
            <div className="space-y-2 border-t pt-3">
              <h3 className="font-semibold outline-none" tabIndex={startAt === "checkOut" ? -1 : undefined} ref={startAt === "checkOut" ? focusOnMount : undefined}>{t("checkOutTitle")}</h3>
              {quotes(stay.late).map((quote) => (
                <p key={quote.lineId} className="text-ink-3">{t("lateQuote", { room: quote.roomNumber ?? "", minutes: quote.charge.minutes, percent: quote.charge.percent, amount: quote.charge.amount })}</p>
              ))}
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(async () => { const answer = await hPost<{ posted: number }>(`/stays/${booking.id}/post-nights`, {}); toast.success(t("nightsPosted", { count: answer.posted })); })}>{t("postNights")}</Button>
                {/* BT hotel test fixes (D-796): on the arrival day a longer stay ends after its first night, and a one-night stay may leave now. */}
                {stay.today < booking.departure && (stay.today > booking.arrival || booking.nights > 1) ? (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => hPost<Reservation>(`/reservations/${booking.id}/amend`, { departure: stay.today > booking.arrival ? stay.today : addDays(booking.arrival, 1), version }), t("endedToday"))}>{t("endToday")}</Button>
                ) : null}
                {stay.today === booking.departure || (stay.today === booking.arrival && booking.nights === 1) ? (
                  <>
                    {quotes(stay.late).length && can.rateOverride ? (
                      <NativeSelect className="w-48" aria-label={t("lateCharge")} value={lateCharge} onChange={(event) => setLateCharge(event.target.value as "policy" | "waive")}>
                        <option value="policy">{t("chargePolicy")}</option>
                        <option value="waive">{t("chargeWaive")}</option>
                      </NativeSelect>
                    ) : null}
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(() => hPost<Stay>(`/stays/${booking.id}/prepare-check-out`, { version, lateCharge }), t("prepared"))}>{t("prepare")}</Button>
                    {can.folio ? <Button size="sm" variant="ghost" disabled={busy} data-testid="hotel-stay-minibar" onClick={() => setMinibarOpen(true)}>{t("minibar")}</Button> : null}
                    <Button size="sm" disabled={busy} onClick={() => void run(() => hPost<Stay>(`/stays/${booking.id}/check-out`, { version }), t("checkedOut"))}>{t("checkOut")}</Button>
                  </>
                ) : null}
                {/* POS-148 (posmic 22f7090b5): past the departure with every bill paid and closed, the desk only forgot the check-out: no night is added. */}
                {stay.today > booking.departure && stay.folios.length > 0 && stay.folios.every((folio) => folio.status === "closed") ? (
                  <Button size="sm" disabled={busy} data-testid="hotel-stay-check-out-paid-up" onClick={() => void run(() => hPost<Stay>(`/stays/${booking.id}/check-out`, { version }), t("checkedOut"))}>{t("checkOut")}</Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
        {minibarOpen ? <MinibarCountDialog reservationId={booking.id} onClose={() => setMinibarOpen(false)} onChanged={() => { onChanged(); void load(); }} /> : null}
      </DialogContent>
    </Dialog>
  );
}
