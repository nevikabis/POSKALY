"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { hGet, hPost, num, type Room } from "@/lib/hotel/hotel-api";
import type { HotelCan } from "@/lib/hotel/hotel-sections";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { dayRatesForRoom, type DayRatePlan, type DayUse } from "./front-office-view";

/**
 * BT Wave 3 Lane H6 (D-790): the front desk's night audit runs and day-use stays (front-desk-section.tsx shows both under its
 * board).
 *
 * - **Night audit**: the latest runs (the scheduled one at the hotel's audit hour, and the desk's), each with the night it
 *   closed, the stays and nights posted, the no-shows marked and what failed; "Run night audit" closes the night the clock
 *   closes now (`hotel.front_desk` or `hotel.folio`).
 * - **Day use**: the branch's day-use stays for the day; a new one for a room at a rate plan's day rate (`hotel.reserve`);
 *   check-in and check-out (`hotel.front_desk`), cancel with a reason (`hotel.reserve`). A day use's folio opens from the
 *   Folios page like any.
 */

// HC lane D (D-813): the night audit's panel moved to its own file (catch-up, retry, review).
export { NightAuditPanel } from "./night-audit-panel";

export function DayUsePanel({ branchId, day, can, onChanged }: { branchId: string; day: string; can: HotelCan; onChanged: () => void }) {
  const t = useTranslations("hotel.frontOffice.dayUse");
  const [rows, setRows] = useState<DayUse[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [plans, setPlans] = useState<DayRatePlan[]>([]);
  const [draft, setDraft] = useState<{ roomId: string; ratePlanId: string; bookerName: string; bookerPhone: string } | null>(null);
  const [cancelling, setCancelling] = useState<{ id: string; reason: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // HC lane C (D-812, HC-16): a day use takes a room not cleaned yet like a stay does (the desk says so), and shows the room's state.
  const [acceptDirty, setAcceptDirty] = useState<Record<string, boolean>>({});
  const td = useTranslations("hotel.dayUseRoom");
  const money = useCurrencyFormatter();

  const load = useCallback(async () => {
    if (!branchId) return;
    try {
      setRows((await hGet<{ dayUses: DayUse[] }>("/day-uses", { locationId: branchId, day })).dayUses);
      setRooms((await hGet<{ rooms: Room[] }>("/rooms", { locationId: branchId }).catch(() => ({ rooms: [] as Room[] }))).rooms.filter((entry) => entry.status === "active"));
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [branchId, day, t]);
  useEffect(() => void load(), [load]);

  const startNew = async () => {
    try {
      const [roomList, planList] = await Promise.all([hGet<{ rooms: Room[] }>("/rooms", { locationId: branchId }), hGet<{ plans: DayRatePlan[] }>("/day-rates")]);
      setRooms(roomList.rooms.filter((room) => room.status === "active"));
      setPlans(planList.plans);
      setDraft({ roomId: "", ratePlanId: "", bookerName: "", bookerPhone: "" });
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  };

  const act = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await work();
      toast.success(done);
      onChanged();
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  const room = rooms.find((entry) => entry.id === draft?.roomId);
  const roomPlans = room ? dayRatesForRoom(plans, room.roomType.id) : [];
  const roomState = (entry: Room | undefined) =>
    entry ? [entry.outOfOrderToday ? td("outOfOrder") : null, entry.occupancy === "occupied" ? td("occupied") : null, td(`housekeeping.${entry.housekeeping}`)].filter(Boolean).join(", ") : "";

  return (
    <div className="space-y-2" data-testid="hotel-day-uses">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{t("title", { count: rows.length })}</h3>
        {can.reserve && !draft ? (
          <Button size="sm" variant="secondary" disabled={!branchId} onClick={() => void startNew()}>
            {t("new")}
          </Button>
        ) : null}
      </div>
      {draft ? (
        <div className="flex flex-wrap items-center gap-2 rounded-control border border-border p-2">
          <NativeSelect className="w-40" aria-label={t("room")} value={draft.roomId} onChange={(event) => setDraft({ ...draft, roomId: event.target.value, ratePlanId: "" })}>
            <option value="">{t("room")}</option>
            {rooms.map((entry) => (
              <option key={entry.id} value={entry.id} disabled={entry.outOfOrderToday}>
                {entry.number} · {entry.roomType.name} · {roomState(entry)}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect className="w-52" aria-label={t("plan")} value={draft.ratePlanId} onChange={(event) => setDraft({ ...draft, ratePlanId: event.target.value })}>
            <option value="">{roomPlans.length ? t("plan") : t("noDayRate")}</option>
            {roomPlans.map((plan) => (
              <option key={plan.ratePlanId} value={plan.ratePlanId}>
                {plan.name} · {money(num(plan.dayRate))}
              </option>
            ))}
          </NativeSelect>
          {room ? <span className="text-caption text-ink-3" data-testid="hotel-day-use-room-state">{roomState(room)}</span> : null}
          <Input className="w-48" aria-label={t("booker")} placeholder={t("booker")} value={draft.bookerName} onChange={(event) => setDraft({ ...draft, bookerName: event.target.value })} />
          <Input className="w-36" aria-label={t("phone")} placeholder={t("phone")} value={draft.bookerPhone} onChange={(event) => setDraft({ ...draft, bookerPhone: event.target.value })} />
          <Button
            size="sm"
            disabled={busy || !draft.roomId || !draft.ratePlanId || !draft.bookerName.trim()}
            onClick={() =>
              void act(async () => {
                await hPost("/day-uses", { locationId: branchId, roomId: draft.roomId, day, ratePlanId: draft.ratePlanId, bookerName: draft.bookerName.trim(), bookerPhone: draft.bookerPhone.trim() || null });
                setDraft(null);
              }, t("booked"))
            }
          >
            {t("book")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
            {t("cancelNew")}
          </Button>
        </div>
      ) : null}
      <ul className="divide-y divide-border rounded-card border border-border text-small bg-card shadow-card">
        {rows.map((row) => (
          <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <span>
              <span className="font-medium">{t("roomLine", { room: row.roomNumber, number: row.number })}</span> · {row.bookerName} · {money(num(row.dayRate))}
              {row.status === "confirmed" && rooms.find((entry) => entry.id === row.roomId) ? <span className="block text-caption text-ink-3">{roomState(rooms.find((entry) => entry.id === row.roomId))}</span> : null}
            </span>
            <span className="flex flex-wrap items-center gap-2">
              <Badge variant={row.status === "in_house" ? "success" : row.status === "confirmed" ? "info" : "neutral"}>{t(`statuses.${row.status}`)}</Badge>
              {can.frontDesk && row.status === "confirmed" && rooms.find((entry) => entry.id === row.roomId)?.housekeeping === "dirty" ? (
                <label className="flex items-center gap-1">
                  <input type="checkbox" checked={Boolean(acceptDirty[row.id])} onChange={(event) => setAcceptDirty({ ...acceptDirty, [row.id]: event.target.checked })} />
                  {td("acceptDirty")}
                </label>
              ) : null}
              {can.frontDesk && row.status === "confirmed" ? (
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act(() => hPost(`/day-uses/${row.id}/check-in`, { version: row.version, acceptDirty: Boolean(acceptDirty[row.id]) }), t("checkedIn"))}>
                  {t("checkIn")}
                </Button>
              ) : null}
              {can.frontDesk && row.status === "in_house" ? (
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act(() => hPost(`/day-uses/${row.id}/check-out`, { version: row.version }), t("checkedOut"))}>
                  {t("checkOut")}
                </Button>
              ) : null}
              {can.reserve && row.status === "confirmed" ? (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setCancelling({ id: row.id, reason: "" })}>
                  {t("cancel")}
                </Button>
              ) : null}
            </span>
            {cancelling?.id === row.id ? (
              <span className="flex w-full flex-wrap items-center gap-2">
                <Input className="w-72" aria-label={t("cancelReason")} placeholder={t("cancelReason")} value={cancelling.reason} onChange={(event) => setCancelling({ ...cancelling, reason: event.target.value })} />
                <Button
                  size="sm"
                  disabled={busy || !cancelling.reason.trim()}
                  onClick={() =>
                    void act(async () => {
                      await hPost(`/day-uses/${row.id}/cancel`, { reason: cancelling.reason.trim(), version: row.version });
                      setCancelling(null);
                    }, t("cancelled"))
                  }
                >
                  {t("cancelConfirm")}
                </Button>
              </span>
            ) : null}
          </li>
        ))}
        {rows.length === 0 ? <li><EmptyState kind="empty" variant="inline" title={t("none")} /></li> : null}
      </ul>
    </div>
  );
}
