"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { hGet, hPost, num, requestKey } from "@/lib/hotel/hotel-api";
import type { MinibarCount, MinibarSheet } from "./minibar-view";

/**
 * HC lane D (D-813, HC-14, Q16): the minibar count at Prepare check-out (the stay dialog opens it). Each room of the stay with
 * its room type's minibar and free supply items, the quantities starting from what the stay-over counts found; the staff
 * corrects them and confirms a room: its minibar charged to the guest's folio and everything used out of stock, once (a
 * room confirmed already shows its count; confirming again charges nothing). A charge found after check-out goes on a
 * supplemental invoice, not here.
 */
export function MinibarCountDialog({ reservationId, onClose, onChanged }: { reservationId: string; onClose: () => void; onChanged: () => void }) {
  const t = useTranslations("hotelDaily.minibar");
  const [sheet, setSheet] = useState<MinibarSheet | null>(null);
  const [counts, setCounts] = useState<Record<string, Record<string, string>>>({});
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const read = await hGet<MinibarSheet>(`/stays/${reservationId}/minibar`);
      setSheet(read);
      setCounts(Object.fromEntries(read.rooms.map((room) => [room.roomId, Object.fromEntries(room.items.map((item) => [item.id, String(item.prefill)]))])));
      setKeys((known) => Object.fromEntries(read.rooms.map((room) => [room.roomId, known[room.roomId] ?? requestKey("hmini")])));
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
      onClose();
    }
  }, [reservationId, onClose, t]);
  useEffect(() => void load(), [load]);

  const confirm = async (roomId: string) => {
    const typed = counts[roomId] ?? {};
    const lines = Object.entries(typed).map(([itemId, value]) => ({ itemId, quantity: Math.max(0, Math.trunc(Number(value.replace(/\D/g, "") || 0))) }));
    setBusy(roomId);
    try {
      const count = await hPost<MinibarCount>(`/stays/${reservationId}/minibar`, { roomId, lines, requestKey: keys[roomId] });
      toast.success(count.status === "posted" ? t("charged", { amount: num(count.total).toFixed(2) }) : t("posting"));
      onChanged();
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(null);
    }
  };

  const confirmed = (count: MinibarCount) => (
    <div className="space-y-1" data-testid="hotel-minibar-confirmed">
      <p className="flex items-center gap-2">
        <Badge variant={count.status === "posted" ? "success" : "info"}>{t(`statuses.${count.status}`)}</Badge>
        <span className="text-ink-3">{count.tag}</span>
      </p>
      <ul className="text-small">
        {count.lines.map((line) => (
          <li key={line.itemId}>
            {line.name} × {num(line.quantity)} {line.kind === "supply" ? `· ${t("free")}` : `· ${num(line.amount).toFixed(2)}`}
          </li>
        ))}
        {count.lines.length === 0 ? <li className="py-2 text-ink-3">{t("nothingUsed")}</li> : null}
      </ul>
      <p className="font-medium">{t("total", { amount: num(count.total).toFixed(2) })}</p>
    </div>
  );

  return (
    <Dialog open onOpenChange={(value) => (value ? undefined : onClose())}>
      <DialogContent className="max-w-2xl" data-testid="hotel-minibar-dialog">
        <DialogHeader>
          <DialogTitle>{t("title", { number: sheet?.number ?? "" })}</DialogTitle>
        </DialogHeader>
        {!sheet ? null : sheet.rooms.length === 0 ? (
          <p className="text-ink-3">{t("noRooms")}</p>
        ) : (
          <div className="space-y-4 text-small">
            <p className="text-ink-3">{t("help")}</p>
            {sheet.rooms.map((room) => (
              <section key={room.roomId} className="space-y-2 rounded-card border border-border p-3 bg-card shadow-card" data-testid={`hotel-minibar-room-${room.roomNumber}`}>
                <h3 className="font-semibold">{t("room", { number: room.roomNumber, type: room.roomType })}</h3>
                {room.checkOut ? (
                  confirmed(room.checkOut)
                ) : room.items.length === 0 ? (
                  <p className="text-ink-3">{t("noItems")}</p>
                ) : (
                  <>
                    <ul className="divide-y divide-border">
                      {room.items.map((item) => (
                        <li key={item.id} className="flex items-center justify-between gap-3 py-1">
                          <span>
                            {item.name}
                            <span className="text-ink-3"> · {item.kind === "supply" ? t("free") : num(item.unitPrice).toFixed(2)} · {t("par", { count: num(item.parLevel) })}</span>
                          </span>
                          <Input
                            className="w-20"
                            inputMode="numeric"
                            aria-label={t("used", { name: item.name })}
                            value={counts[room.roomId]?.[item.id] ?? "0"}
                            onChange={(event) => setCounts((all) => ({ ...all, [room.roomId]: { ...(all[room.roomId] ?? {}), [item.id]: event.target.value.replace(/\D/g, "") } }))}
                          />
                        </li>
                      ))}
                    </ul>
                    {room.stayOvers.length ? <p className="text-ink-3">{t("fromStayOvers", { count: room.stayOvers.length })}</p> : null}
                    <Button size="sm" disabled={busy !== null} onClick={() => void confirm(room.roomId)}>
                      {t("confirm")}
                    </Button>
                  </>
                )}
              </section>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
