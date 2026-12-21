"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { Wrench } from "@/components/icons/i/wrench";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { hGet, hPost, type Room } from "@/lib/hotel/hotel-api";
import { cn } from "@/lib/utils";
import type { OpsCan, RoomAsset, RoomBlock } from "./ops-view";
import { TakeDownButton } from "./take-down";

/**
 * BT Wave 2 Lane H3 (D-785): rooms out of order: every window of the branch's rooms now (by hand, or from a maintenance ticket
 * on one of the room's assets, with its technician), the refused ones with the bookings holding the nights (move them, then
 * try again), and those ended in the last 30 days; a room's equipment (its fixed assets with their warranty, down now, open
 * tickets), linked and unlinked by whoever sets the hotel up. The technician and the cost are the ticket's (Inventory →
 * Maintenance).
 */
export function OutOfOrderSection({ branchId, can }: { branchId: string; can: OpsCan }) {
  const t = useFallbackTranslator(useTranslations());
  const [blocks, setBlocks] = useState<RoomBlock[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [roomId, setRoomId] = useState("");
  const [assets, setAssets] = useState<RoomAsset[]>([]);
  const [choices, setChoices] = useState<Array<{ id: string; name: string; number: string }>>([]);
  const [assetId, setAssetId] = useState("");

  const load = useCallback(async () => {
    try {
      setBlocks((await hGet<{ blocks: RoomBlock[] }>("/out-of-order", { locationId: branchId || undefined })).blocks);
      if (branchId) setRooms((await hGet<{ rooms: Room[] }>("/rooms", { locationId: branchId })).rooms);
    } catch (error) {
      toast.error(describeApiError(error, t("hotelOps.loadFailed", "It could not be loaded")));
    }
  }, [branchId, t]);
  useEffect(() => void load(), [load]);

  const loadAssets = useCallback(async () => {
    if (!roomId) return setAssets([]);
    try {
      setAssets((await hGet<{ assets: RoomAsset[] }>(`/rooms/${roomId}/assets`)).assets);
    } catch (error) {
      toast.error(describeApiError(error, t("hotelOps.loadFailed", "It could not be loaded")));
    }
  }, [roomId, t]);
  useEffect(() => void loadAssets(), [loadAssets]);
  useEffect(() => {
    if (!can.setup || !branchId) return;
    native(api.GET("/api/asset-maintenance/assets", { params: { query: { locationId: branchId } } } as never))
      .then((answer) => setChoices(((answer as { assets: Array<{ id: string; name: string; number: string }> }).assets ?? []).map((row) => ({ id: row.id, name: row.name, number: row.number }))))
      .catch(() => setChoices([]));
  }, [can.setup, branchId]);

  const run = async (work: () => Promise<unknown>, done?: () => void) => {
    try {
      await work();
      done?.();
      await Promise.all([load(), loadAssets()]);
    } catch (error) {
      toast.error(describeApiError(error, t("hotelOps.saveFailed", "It could not be saved")));
    }
  };

  const columns: RecordColumn[] = [
    { key: "room", head: t("hotelOps.outOfOrder.heads.room", "Room"), width: "9rem" },
    { key: "window", head: t("hotelOps.outOfOrder.heads.window", "Nights out"), width: "minmax(0,16rem)" },
    { key: "reason", head: t("hotelOps.outOfOrder.heads.reason", "Reason"), width: "minmax(0,1fr)" },
    { key: "status", width: "8rem" },
    { key: "actions", width: "9rem" },
  ];
  const tone = (block: RoomBlock) => (block.status === "active" ? "danger" : block.status === "refused" ? "warning" : "neutral");

  return (
    <section className="space-y-6" data-testid="out-of-order">
      {blocks.length === 0 ? (
        <EmptyState kind="empty" icon={<Wrench />} title={t("hotelOps.outOfOrder.none", "Every room is in service.")} description={t("hotelOps.outOfOrder.noneText", "A room taken out by hand or by a maintenance ticket shows here, with the nights it is out.")} />
      ) : (
        <RecordList columns={columns}>
          <RecordRows>
            {blocks.map((block) => {
              const window = `${block.fromDay ?? t("hotelOps.outOfOrder.now", "now")} → ${block.untilDay ?? t("hotelOps.outOfOrder.untilBack", "until set back")}`;
              return (
                <li key={block.id}>
                  <div className={cn(RECORD_ROW, "hover:bg-card")}>
                    <RecordLead>
                      <span className="block truncate text-body font-semibold text-ink">{t("hotelOps.outOfOrder.room", "Room {number}", { number: block.roomNumber })}</span>
                      <RecordFold className="text-caption">{window}{block.reason ? ` · ${block.reason}` : ""}</RecordFold>
                    </RecordLead>
                    <RecordCell className="text-ink-2">{window}</RecordCell>
                    <RecordCell className="flex-wrap gap-x-2 text-ink-2">
                      {block.reason ? <span>{block.reason}</span> : null}
                      {block.assetName ? <span className="text-ink-3">· {block.assetName}</span> : null}
                      {block.ticketNumber ? <Link className="hover:underline" href="/inventory/maintenance">{block.ticketNumber}</Link> : null}
                      {block.technician ? <span className="text-ink-3">· {block.technician}</span> : null}
                      {block.refusal ? <span className="text-status-danger-ink">{block.refusal}</span> : null}
                    </RecordCell>
                    <RecordCell><Badge variant={tone(block)}>{t(`hotelOps.outOfOrder.statuses.${block.status}`, block.status)}</Badge></RecordCell>
                    <RecordEnd>
                      {can.setup && block.status === "refused" && block.downtimeOpen ? (
                        <Button variant="secondary" onClick={() => void run(() => hPost(`/out-of-order/${block.id}/retry`, {}))}>{t("hotelOps.outOfOrder.retry", "Try again")}</Button>
                      ) : null}
                    </RecordEnd>
                  </div>
                </li>
              );
            })}
          </RecordRows>
        </RecordList>
      )}

      <div className="space-y-3" data-testid="room-assets">
        <h2 className="text-body font-semibold text-ink">{t("hotelOps.outOfOrder.equipment", "A room's equipment")}</h2>
        <p className="text-small text-ink-3">{t("hotelOps.outOfOrder.equipmentHelp", "When a maintenance ticket takes one of these down, the room goes out of order for those nights (not over nights already booked).")}</p>
        <NativeSelect className="w-48" aria-label={t("hotelOps.outOfOrder.pickRoom", "Room")} value={roomId} onChange={(event) => setRoomId(event.target.value)}>
          <option value="">{t("hotelOps.outOfOrder.pickRoom", "Room")}</option>
          {rooms.map((room) => <option key={room.id} value={room.id}>{room.number}</option>)}
        </NativeSelect>
        {roomId ? (
          <>
            {assets.length === 0 ? <EmptyState kind="empty" variant="inline" title={t("hotelOps.outOfOrder.noAssets", "No equipment linked.")} /> : null}
            {assets.length ? (
              <ul className="divide-y divide-border rounded-card border border-border bg-card shadow-card">
                {assets.map((asset) => (
                  <li key={asset.linkId} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-small">
                    <span className="flex flex-wrap items-center gap-2">
                      <Link className="hover:underline" href={`/inventory/maintenance/${asset.assetId}`}>{asset.assetName}</Link>
                      <span className="text-ink-3">{asset.assetNumber}</span>
                      <Badge variant={asset.downNow ? "danger" : "success"}>{asset.downNow ? t("hotelOps.outOfOrder.down", "Down") : t("hotelOps.outOfOrder.inUse", "In use")}</Badge>
                      {asset.openTickets ? <span>{t("hotelOps.outOfOrder.openTickets", "{count} open tickets", { count: asset.openTickets })}</span> : null}
                      {asset.warranty ? (
                        <span className="text-ink-3">
                          {asset.warranty.state === "covered"
                            ? t("hotelOps.outOfOrder.warrantyCovered", "Under warranty: {provider} to {day}", { provider: asset.warranty.provider, day: asset.warranty.endsOn })
                            : asset.warranty.state === "expired"
                              ? t("hotelOps.outOfOrder.warrantyExpired", "Warranty ended {day} ({provider})", { provider: asset.warranty.provider, day: asset.warranty.endsOn })
                              : t("hotelOps.outOfOrder.warrantyNotStarted", "Warranty from {provider} not started yet", { provider: asset.warranty.provider })}
                        </span>
                      ) : null}
                    </span>
                    {/* BT H6 (D-790): take the equipment down from here (a ticket with a downtime). */}
                    {can.maintenance && !asset.downNow ? <TakeDownButton asset={asset} roomNumber={rooms.find((room) => room.id === roomId)?.number ?? ""} onDone={() => void Promise.all([load(), loadAssets()])} /> : null}
                    {can.setup ? <Button size="sm" variant="ghost" onClick={() => void run(() => hPost(`/rooms/${roomId}/assets/${asset.assetId}/unlink`, {}))}>{t("hotelOps.outOfOrder.unlink", "Remove")}</Button> : null}
                  </li>
                ))}
              </ul>
            ) : null}
            {can.setup ? (
              <div className="flex flex-wrap gap-2">
                <NativeSelect className="w-72" aria-label={t("hotelOps.outOfOrder.asset", "Equipment")} value={assetId} onChange={(event) => setAssetId(event.target.value)}>
                  <option value="">{t("hotelOps.outOfOrder.asset", "Equipment")}</option>
                  {choices.map((choice) => <option key={choice.id} value={choice.id}>{`${choice.name} (${choice.number})`}</option>)}
                </NativeSelect>
                <Button size="sm" disabled={!assetId} onClick={() => void run(() => hPost(`/rooms/${roomId}/assets`, { assetId }), () => setAssetId(""))}>{t("hotelOps.outOfOrder.link", "Add to the room")}</Button>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}
