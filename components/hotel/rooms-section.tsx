"use client";

import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FilterField } from "@/components/common/filters-bar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { hGet, hPost, hPut, HOUSEKEEPING, OCCUPANCY, todayDay, type Room, type RoomType } from "@/lib/hotel/hotel-api";
import type { HotelBranch, HotelCan } from "@/lib/hotel/hotel-sections";
import { RoomCover } from "./pictures/room-cover";

// POS-146: the uploader comes only when a room's or a type's form opens.
const RoomPicturesField = dynamic(() => import("./pictures/room-pictures-field").then((module) => module.RoomPicturesField), { ssr: false });

/**
 * BT H1 Hotel (D-781): room types (occupancy, extra beds, beds, amenities, AC, images; the rooms of each at the branch) and
 * the branch's rooms (number, floor, building, type, what differs from the type) with their status: occupancy and
 * housekeeping (the desk), out of order with a reason and the nights it is out (set-up).
 */

interface TypeDraft {
  id: string | null;
  name: string;
  code: string;
  baseAdults: string;
  maxAdults: string;
  maxChildren: string;
  maxExtraBeds: string;
  beds: string;
  bedCount: string;
  amenities: string;
  ac: boolean;
  imageUrls: string[];
  description: string;
}

interface RoomDraft {
  id: string | null;
  roomTypeId: string;
  number: string;
  floor: string;
  building: string;
  amenities: string;
  note: string;
  /** The room's own pictures; its type's show after them. */
  imageUrls: string[];
}

const whole = (value: string, fallback: number) => (value.trim() === "" ? fallback : Number(value.replace(/\D/g, "")));
const words = (value: string) => value.split(",").map((word) => word.trim()).filter(Boolean);

export function RoomsSection({ branchId, branches, can }: { branchId: string; branches: HotelBranch[]; can: HotelCan }) {
  const t = useTranslations("hotel.rooms");
  const tp = useTranslations("roomPictures");
  // POS-146: a form is not saved while its pictures are still going up.
  const [uploading, setUploading] = useState(false);
  const [types, setTypes] = useState<RoomType[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [typeDraft, setTypeDraft] = useState<TypeDraft | null>(null);
  const [roomDraft, setRoomDraft] = useState<RoomDraft | null>(null);
  const [outOfOrder, setOutOfOrder] = useState<{ roomId: string; reason: string; from: string; until: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setTypes((await hGet<{ roomTypes: RoomType[] }>("/room-types", { locationId: branchId || undefined })).roomTypes);
      if (branchId) setRooms((await hGet<{ rooms: Room[] }>("/rooms", { locationId: branchId })).rooms);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [branchId, t]);
  useEffect(() => void load(), [load]);

  const run = async (work: () => Promise<unknown>, done?: () => void) => {
    try {
      await work();
      done?.();
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  const saveType = (draft: TypeDraft) => {
    const body = {
      name: draft.name.trim(),
      code: draft.code.trim() || null,
      description: draft.description.trim() || null,
      baseAdults: whole(draft.baseAdults, 2),
      maxAdults: whole(draft.maxAdults, 2),
      maxChildren: whole(draft.maxChildren, 1),
      maxExtraBeds: whole(draft.maxExtraBeds, 0),
      beds: draft.beds.trim() || null,
      bedCount: whole(draft.bedCount, 1),
      amenities: words(draft.amenities),
      ac: draft.ac,
      imageUrls: draft.imageUrls,
    };
    void run(() => (draft.id ? hPut(`/room-types/${draft.id}`, body) : hPost("/room-types", body)), () => setTypeDraft(null));
  };

  const saveRoom = (draft: RoomDraft) => {
    const body = { locationId: branchId, roomTypeId: draft.roomTypeId, number: draft.number.trim(), floor: draft.floor.trim() || null, building: draft.building.trim() || null, amenities: words(draft.amenities), note: draft.note.trim() || null, imageUrls: draft.imageUrls };
    void run(() => (draft.id ? hPut(`/rooms/${draft.id}`, body) : hPost("/rooms", body)), () => setRoomDraft(null));
  };

  const branchName = (id: string) => branches.find((branch) => branch.id === id)?.name ?? "";

  return (
    <div className="grid gap-6 lg:grid-cols-2" data-testid="hotel-rooms">
      <section className="space-y-3">
        <div className="flex min-h-9 items-center justify-between">
          <h2 className="text-body font-semibold">{t("types")}</h2>
          {can.setup && !typeDraft ? <Button size="sm" onClick={() => setTypeDraft({ id: null, name: "", code: "", baseAdults: "2", maxAdults: "2", maxChildren: "1", maxExtraBeds: "0", beds: "", bedCount: "1", amenities: "", ac: true, imageUrls: [], description: "" })}>{t("addType")}</Button> : null}
        </div>
        {typeDraft ? (
          <div className="grid gap-2 rounded-card border border-border p-3 text-small sm:grid-cols-2 bg-card shadow-card" data-testid="hotel-type-form">
            <Input aria-label={t("typeName")} placeholder={t("typeName")} value={typeDraft.name} onChange={(event) => setTypeDraft({ ...typeDraft, name: event.target.value })} />
            <Input aria-label={t("code")} placeholder={t("code")} value={typeDraft.code} onChange={(event) => setTypeDraft({ ...typeDraft, code: event.target.value })} />
            {(["baseAdults", "maxAdults", "maxChildren", "maxExtraBeds", "bedCount"] as const).map((key) => (
              <label key={key} className="flex items-center justify-between gap-2">
                <span className="text-ink-3">{t(key)}</span>
                <Input className="w-20" inputMode="numeric" value={typeDraft[key]} onChange={(event) => setTypeDraft({ ...typeDraft, [key]: event.target.value.replace(/\D/g, "") })} />
              </label>
            ))}
            <Input aria-label={t("beds")} placeholder={t("beds")} value={typeDraft.beds} onChange={(event) => setTypeDraft({ ...typeDraft, beds: event.target.value })} />
            <Input className="sm:col-span-2" aria-label={t("amenities")} placeholder={t("amenities")} value={typeDraft.amenities} onChange={(event) => setTypeDraft({ ...typeDraft, amenities: event.target.value })} />
            <div className="space-y-2 sm:col-span-2">
              <p className="font-medium">{tp("title")}</p>
              <RoomPicturesField value={typeDraft.imageUrls} hint={tp("typeHint")} onBusy={setUploading} onChange={(imageUrls) => setTypeDraft((draft) => (draft && draft.id === typeDraft.id ? { ...draft, imageUrls } : draft))} />
            </div>
            <Input className="sm:col-span-2" aria-label={t("descriptionField")} placeholder={t("descriptionField")} value={typeDraft.description} onChange={(event) => setTypeDraft({ ...typeDraft, description: event.target.value })} />
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={typeDraft.ac} onChange={(event) => setTypeDraft({ ...typeDraft, ac: event.target.checked })} />
              {t("ac")}
            </label>
            <div className="flex gap-2 sm:col-span-2">
              <Button size="sm" disabled={!typeDraft.name.trim() || uploading} onClick={() => saveType(typeDraft)}>{uploading ? tp("uploading") : t("save")}</Button>
              <Button size="sm" variant="ghost" onClick={() => { setTypeDraft(null); setUploading(false); }}>{t("cancel")}</Button>
            </div>
          </div>
        ) : null}
        <ul className="divide-y divide-border rounded-card border border-border text-small bg-card shadow-card">
          {types.map((type) => (
            <li key={type.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <RoomCover pictures={type.imageUrls} name={type.name} size="small" />
              <span className="min-w-0 flex-1">
                <span className="font-medium">{type.name}</span>{type.code ? <span className="text-ink-3"> · {type.code}</span> : null}
                <span className="block text-ink-3">
                  {t("occupancy", { adults: type.maxAdults, children: type.maxChildren })}
                  {type.maxExtraBeds ? ` · ${t("extraBeds", { count: type.maxExtraBeds })}` : ""}
                  {type.beds ? ` · ${type.beds}` : ""} · {type.ac ? t("ac") : t("nonAc")} · {t("inventory", { count: type.roomCount })}
                </span>
                {type.amenities.length ? <span className="block text-ink-3">{type.amenities.join(", ")}</span> : null}
              </span>
              {can.setup ? (
                <span className="flex gap-1">
                  <Button size="sm" variant="secondary" onClick={() => setTypeDraft({ id: type.id, name: type.name, code: type.code ?? "", baseAdults: String(type.baseAdults), maxAdults: String(type.maxAdults), maxChildren: String(type.maxChildren), maxExtraBeds: String(type.maxExtraBeds), beds: type.beds ?? "", bedCount: String(type.bedCount), amenities: type.amenities.join(", "), ac: type.ac, imageUrls: type.imageUrls, description: type.description ?? "" })}>{t("edit")}</Button>
                  <Button size="sm" variant="ghost" onClick={() => void run(() => hPost(`/room-types/${type.id}/status`, { status: "archived" }))}>{t("archive")}</Button>
                </span>
              ) : null}
            </li>
          ))}
          {types.length === 0 ? <li><EmptyState kind="empty" variant="inline" title={t("noTypes")} description={t("noTypesText")} /></li> : null}
        </ul>
      </section>

      <section className="space-y-3">
        <div className="flex min-h-9 items-center justify-between">
          <h2 className="text-body font-semibold">{t("roomsAt", { branch: branchName(branchId) })}</h2>
          {can.setup && branchId && types.length && !roomDraft ? <Button size="sm" onClick={() => setRoomDraft({ id: null, roomTypeId: types[0]!.id, number: "", floor: "", building: "", amenities: "", note: "", imageUrls: [] })}>{t("addRoom")}</Button> : null}
        </div>
        {roomDraft ? (
          <div className="grid gap-2 rounded-card border border-border p-3 text-small sm:grid-cols-2 bg-card shadow-card" data-testid="hotel-room-form">
            <Input aria-label={t("number")} placeholder={t("number")} value={roomDraft.number} onChange={(event) => setRoomDraft({ ...roomDraft, number: event.target.value })} />
            <NativeSelect aria-label={t("type")} value={roomDraft.roomTypeId} onChange={(event) => setRoomDraft({ ...roomDraft, roomTypeId: event.target.value })}>
              {types.map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}
            </NativeSelect>
            <Input aria-label={t("floor")} placeholder={t("floor")} value={roomDraft.floor} onChange={(event) => setRoomDraft({ ...roomDraft, floor: event.target.value })} />
            <Input aria-label={t("building")} placeholder={t("building")} value={roomDraft.building} onChange={(event) => setRoomDraft({ ...roomDraft, building: event.target.value })} />
            <Input className="sm:col-span-2" aria-label={t("extraAmenities")} placeholder={t("extraAmenities")} value={roomDraft.amenities} onChange={(event) => setRoomDraft({ ...roomDraft, amenities: event.target.value })} />
            <Input className="sm:col-span-2" aria-label={t("note")} placeholder={t("note")} value={roomDraft.note} onChange={(event) => setRoomDraft({ ...roomDraft, note: event.target.value })} />
            <div className="space-y-2 sm:col-span-2">
              <p className="font-medium">{tp("title")}</p>
              <RoomPicturesField value={roomDraft.imageUrls} hint={tp("roomHint")} onBusy={setUploading} onChange={(imageUrls) => setRoomDraft((draft) => (draft && draft.id === roomDraft.id ? { ...draft, imageUrls } : draft))} />
            </div>
            <div className="flex gap-2 sm:col-span-2">
              <Button size="sm" disabled={!roomDraft.number.trim() || uploading} onClick={() => saveRoom(roomDraft)}>{uploading ? tp("uploading") : t("save")}</Button>
              <Button size="sm" variant="ghost" onClick={() => { setRoomDraft(null); setUploading(false); }}>{t("cancel")}</Button>
            </div>
          </div>
        ) : null}
        <ul className="divide-y divide-border rounded-card border border-border text-small bg-card shadow-card">
          {rooms.map((room) => (
            <li key={room.id} className="space-y-1 px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <RoomCover pictures={room.imageUrls} name={room.number} size="small" />
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{room.number}</span> · {room.roomType.name}
                  <span className="block text-ink-3">{[room.floor ? t("floorOf", { floor: room.floor }) : null, room.building, room.beds].filter(Boolean).join(" · ")}</span>
                </span>
                <span className="flex flex-wrap items-center gap-1">
                  {room.outOfOrderToday ? <Badge variant="danger">{t("outOfOrder")}</Badge> : null}
                  {can.reserve || can.setup ? (
                    <>
                      <NativeSelect className="h-8 w-28" aria-label={t("occupancyState")} value={room.occupancy} onChange={(event) => void run(() => hPost(`/rooms/${room.id}/state`, { occupancy: event.target.value }))}>
                        {OCCUPANCY.map((value) => <option key={value} value={value}>{t(`occupancyStates.${value}`)}</option>)}
                      </NativeSelect>
                      <NativeSelect className="h-8 w-28" aria-label={t("housekeeping")} value={room.housekeeping} onChange={(event) => void run(() => hPost(`/rooms/${room.id}/state`, { housekeeping: event.target.value }))}>
                        {HOUSEKEEPING.map((value) => <option key={value} value={value}>{t(`housekeepingStates.${value}`)}</option>)}
                      </NativeSelect>
                    </>
                  ) : (
                    <Badge variant="neutral">{t(`housekeepingStates.${room.housekeeping}`)}</Badge>
                  )}
                </span>
              </div>
              {room.outOfOrder ? <p className="text-ink-3">{t("outOfOrderLine", { reason: room.outOfOrderReason ?? "", from: room.outOfOrderFrom ?? "—", until: room.outOfOrderUntil ?? "—" })}</p> : null}
              {can.setup ? (
                <div className="flex flex-wrap gap-1">
                  <Button size="sm" variant="ghost" onClick={() => setRoomDraft({ id: room.id, roomTypeId: room.roomType.id, number: room.number, floor: room.floor ?? "", building: room.building ?? "", amenities: room.own.amenities.join(", "), note: room.note ?? "", imageUrls: room.own.imageUrls })}>{t("edit")}</Button>
                  {room.outOfOrder ? (
                    <Button size="sm" variant="ghost" onClick={() => void run(() => hPost(`/rooms/${room.id}/state`, { outOfOrder: false }))}>{t("backInOrder")}</Button>
                  ) : (
                    <Button size="sm" variant="ghost" onClick={() => setOutOfOrder({ roomId: room.id, reason: "", from: todayDay(), until: "" })}>{t("putOutOfOrder")}</Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => void run(() => hPost(`/rooms/${room.id}/status`, { status: "archived" }))}>{t("archive")}</Button>
                </div>
              ) : null}
              {outOfOrder?.roomId === room.id ? (
                <div className="flex flex-wrap items-end gap-2">
                  <Input className="w-56" aria-label={t("reason")} placeholder={t("reason")} value={outOfOrder.reason} onChange={(event) => setOutOfOrder({ ...outOfOrder, reason: event.target.value })} />
                  <FilterField id={`room-out-from-${room.id}`} label={t("from")}>
                    <DateField id={`room-out-from-${room.id}`} className="w-44" value={outOfOrder.from} onChange={(value) => setOutOfOrder({ ...outOfOrder, from: value })} />
                  </FilterField>
                  <FilterField id={`room-out-until-${room.id}`} label={t("until")}>
                    <DateField id={`room-out-until-${room.id}`} clearable className="w-44" value={outOfOrder.until} onChange={(value) => setOutOfOrder({ ...outOfOrder, until: value })} />
                  </FilterField>
                  <Button size="sm" disabled={!outOfOrder.reason.trim()} onClick={() => void run(() => hPost(`/rooms/${room.id}/state`, { outOfOrder: true, outOfOrderReason: outOfOrder.reason.trim(), outOfOrderFrom: outOfOrder.from || null, outOfOrderUntil: outOfOrder.until || null }), () => setOutOfOrder(null))}>{t("save")}</Button>
                  <Button size="sm" variant="ghost" onClick={() => setOutOfOrder(null)}>{t("cancel")}</Button>
                </div>
              ) : null}
            </li>
          ))}
          {rooms.length === 0 ? <li><EmptyState kind="empty" variant="inline" title={t("noRooms")} description={types.length === 0 ? t("noRoomsNeedType") : t("noRoomsText")} /></li> : null}
        </ul>
      </section>
    </div>
  );
}
