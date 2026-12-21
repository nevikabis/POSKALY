"use client";

import { useCallback, useEffect, useState } from "react";
import { SignaturePad, type SignatureValue } from "@/components/patterns/signature-pad";
import { handBackSignature } from "./hand-back";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { PagePrimary } from "@/components/common/section-page";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { Package } from "@/components/icons/i/package";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { hGet, hPost, type Room } from "@/lib/hotel/hotel-api";
import { cn } from "@/lib/utils";
import { LOST_CATEGORIES, type LostItem, type LostStatus, type OpsCan } from "./ops-view";
import { useAppSettings } from "@/providers/app-settings-provider";

interface FoundDraft {
  roomId: string;
  place: string;
  description: string;
  category: (typeof LOST_CATEGORIES)[number];
  foundByName: string;
  storageSpot: string;
  photoKey: string;
}

interface ReturnDraft {
  item: LostItem;
  returnedTo: string;
  phone: string;
  signerName: string;
  typed: boolean;
  /** BT H6 (D-790): the receiver's signature drawn on the screen (a PNG the API keeps), else the typed name stands for it. */
  drawn: SignatureValue | null;
}

const STATUSES: LostStatus[] = ["stored", "returned", "disposed", "donated"];

/**
 * BT Wave 2 Lane H3 (D-785): lost and found: the branch's items newest first (a page at a time), what is due to go; record an
 * item found (a room or a place, what it is, who found it, where it is kept, a photo's stored key), move it to another shelf,
 * hand it back to its owner who signs (the typed name on this screen; a drawn signature through the API), dispose of or
 * donate it once its keep days are over.
 */
export function LostFoundSection({ branchId, can }: { branchId: string; can: OpsCan }) {
  const t = useFallbackTranslator(useTranslations());
  // Hotel port T6 (B16, posmic D-821): the day an item was found in the shop's timezone, not UTC's.
  const timeZone = resolveTimeZone(useAppSettings().timezone);
  const [items, setItems] = useState<LostItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [status, setStatus] = useState<LostStatus | "">("stored");
  const [dueToGo, setDueToGo] = useState(false);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<FoundDraft | null>(null);
  const [giving, setGiving] = useState<ReturnDraft | null>(null);

  const load = useCallback(
    async (cursor?: string | null) => {
      try {
        const page = await hGet<{ items: LostItem[]; nextCursor: string | null }>("/lost-found", { locationId: branchId || undefined, status: status || undefined, dueToGo: dueToGo ? "true" : undefined, q: q.trim() || undefined, cursor: cursor ?? undefined, limit: 50 });
        setItems((before) => (cursor ? [...before, ...page.items] : page.items));
        setNext(page.nextCursor);
      } catch (error) {
        toast.error(describeApiError(error, t("hotelOps.loadFailed", "It could not be loaded")));
      }
    },
    [branchId, status, dueToGo, q, t],
  );
  useEffect(() => void load(), [load]);
  useEffect(() => {
    if (!branchId) return;
    hGet<{ rooms: Room[] }>("/rooms", { locationId: branchId })
      .then((answer) => setRooms(answer.rooms))
      .catch(() => setRooms([]));
  }, [branchId]);

  const run = async (work: () => Promise<unknown>, done?: () => void) => {
    try {
      await work();
      done?.();
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("hotelOps.saveFailed", "It could not be saved")));
    }
  };

  const record = (draft: FoundDraft) =>
    run(
      () =>
        hPost("/lost-found", {
          locationId: branchId,
          roomId: draft.roomId || null,
          place: draft.place.trim() || null,
          description: draft.description.trim(),
          category: draft.category,
          foundByName: draft.foundByName.trim() || null,
          storageSpot: draft.storageSpot.trim() || null,
          photoKey: draft.photoKey.trim() || null,
          requestKey: `lf-${branchId}-${draft.description.trim().slice(0, 20)}-${Math.floor(performance.now())}`,
        }),
      () => setFound(null),
    );

  const giveBack = (draft: ReturnDraft) =>
    run(() => hPost(`/lost-found/${draft.item.id}/return`, { returnedTo: draft.returnedTo.trim(), phone: draft.phone.trim() || null, signature: handBackSignature(draft) }), () => setGiving(null));

  const filtered = Boolean(q.trim() || dueToGo || status !== "stored");
  const clear = () => {
    setQ("");
    setDueToGo(false);
    setStatus("stored");
  };
  const columns: RecordColumn[] = [
    { key: "item", head: t("hotelOps.lostFound.heads.item", "Item"), width: "minmax(0,1.4fr)" },
    { key: "place", head: t("hotelOps.lostFound.heads.place", "Found"), width: "minmax(0,12rem)" },
    { key: "kept", head: t("hotelOps.lostFound.heads.kept", "Kept"), width: "minmax(0,14rem)" },
    { key: "status", width: "8rem" },
    ...(can.lostFound ? [{ key: "actions", width: "15rem" }] : []),
  ];
  const closeFound = () => setFound(null);

  return (
    <section className="space-y-4" data-testid="lost-found">
      <PagePrimary>
        {can.lostFound && branchId ? <Button onClick={() => setFound({ roomId: "", place: "", description: "", category: "other", foundByName: "", storageSpot: "", photoKey: "" })}>{t("hotelOps.lostFound.record", "Item found")}</Button> : null}
      </PagePrimary>
      <FiltersBar onClear={filtered ? clear : undefined}>
        <SearchField label={t("hotelOps.lostFound.search", "Search")} value={q} onChange={setQ} />
        <NativeSelect aria-label={t("hotelOps.lostFound.status", "Status")} value={status} onChange={(event) => setStatus(event.target.value as LostStatus | "")}>
          <option value="">{t("hotelOps.lostFound.any", "Every item")}</option>
          {STATUSES.map((value) => <option key={value} value={value}>{t(`hotelOps.lostFound.statuses.${value}`, value)}</option>)}
        </NativeSelect>
        <label className="flex items-center gap-2 text-small text-ink-2">
          <Checkbox checked={dueToGo} onCheckedChange={setDueToGo} />
          {t("hotelOps.lostFound.dueToGo", "Keep days over")}
        </label>
      </FiltersBar>

      {found ? (
        <FormDialog
          size="lg"
          title={t("hotelOps.lostFound.record", "Item found")}
          onClose={closeFound}
          testId="lost-found-form"
          foot={
            <>
              <Button variant="secondary" onClick={closeFound}>{t("hotelOps.cancel", "Cancel")}</Button>
              <Button disabled={!found.description.trim() || (!found.roomId && !found.place.trim())} onClick={() => void record(found)}>{t("hotelOps.save", "Save")}</Button>
            </>
          }
        >
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="lf-room" label={t("hotelOps.lostFound.room", "Room")}>
                <NativeSelect id="lf-room" value={found.roomId} onChange={(event) => setFound({ ...found, roomId: event.target.value })}>
                  <option value="">{t("hotelOps.lostFound.noRoom", "Not in a room")}</option>
                  {rooms.map((room) => <option key={room.id} value={room.id}>{room.number}</option>)}
                </NativeSelect>
              </FormField>
              <FormField id="lf-place" label={t("hotelOps.lostFound.place", "Place (lobby, pool…)")}>
                <Input id="lf-place" value={found.place} onChange={(event) => setFound({ ...found, place: event.target.value })} />
              </FormField>
              <FormField id="lf-category" label={t("hotelOps.lostFound.category", "Kind")}>
                <NativeSelect id="lf-category" value={found.category} onChange={(event) => setFound({ ...found, category: event.target.value as FoundDraft["category"] })}>
                  {LOST_CATEGORIES.map((value) => <option key={value} value={value}>{t(`hotelOps.lostFound.categories.${value}`, value)}</option>)}
                </NativeSelect>
              </FormField>
              <FormField id="lf-what" label={t("hotelOps.lostFound.what", "What it is")}>
                <Input id="lf-what" value={found.description} onChange={(event) => setFound({ ...found, description: event.target.value })} />
              </FormField>
              <FormField id="lf-found-by" label={t("hotelOps.lostFound.foundBy", "Found by")}>
                <Input id="lf-found-by" value={found.foundByName} onChange={(event) => setFound({ ...found, foundByName: event.target.value })} />
              </FormField>
              <FormField id="lf-storage" label={t("hotelOps.lostFound.storage", "Kept at")}>
                <Input id="lf-storage" value={found.storageSpot} onChange={(event) => setFound({ ...found, storageSpot: event.target.value })} />
              </FormField>
              <FormField id="lf-photo" label={t("hotelOps.lostFound.photo", "Photo (stored file)")}>
                <Input id="lf-photo" value={found.photoKey} onChange={(event) => setFound({ ...found, photoKey: event.target.value })} />
              </FormField>
            </div>
          </FormSection>
        </FormDialog>
      ) : null}

      {giving ? (
        <FormDialog
          size="lg"
          title={t("hotelOps.lostFound.giveBack", "Hand back")}
          description={giving.item.number}
          onClose={() => setGiving(null)}
          testId="lost-found-return"
          foot={
            <>
              <Button variant="secondary" onClick={() => setGiving(null)}>{t("hotelOps.cancel", "Cancel")}</Button>
              <Button disabled={!giving.returnedTo.trim()} onClick={() => void giveBack(giving)}>{t("hotelOps.lostFound.giveBack", "Hand back")}</Button>
            </>
          }
        >
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="lf-returned-to" label={t("hotelOps.lostFound.returnedTo", "Handed to")}>
                <Input id="lf-returned-to" value={giving.returnedTo} onChange={(event) => setGiving({ ...giving, returnedTo: event.target.value })} />
              </FormField>
              <FormField id="lf-phone" label={t("hotelOps.lostFound.phone", "Phone")}>
                <Input id="lf-phone" value={giving.phone} onChange={(event) => setGiving({ ...giving, phone: event.target.value })} />
              </FormField>
              <FormField id="lf-signer" label={t("hotelOps.lostFound.signature", "Signs as (typed name)")} className="sm:col-span-2">
                <Input id="lf-signer" value={giving.signerName} onChange={(event) => setGiving({ ...giving, signerName: event.target.value })} />
              </FormField>
            </div>
            <SignaturePad label={t("hotelOps.lostFound.drawSignature", "Receiver signs here")} value={giving.drawn} onChange={(drawn) => setGiving({ ...giving, drawn })} />
          </FormSection>
        </FormDialog>
      ) : null}

      {items.length === 0 ? (
        filtered ? (
          <EmptyState kind="filtered" icon={<Package />} title={t("hotelOps.lostFound.noMatch", "No item matches these filters")} />
        ) : (
          <EmptyState kind="empty" icon={<Package />} title={t("hotelOps.lostFound.none", "Nothing here.")} description={t("hotelOps.lostFound.noneText", "Items found in rooms and around the hotel are kept here until they are handed back.")} />
        )
      ) : (
        <RecordList columns={columns}>
          <RecordRows>
            {items.map((item) => {
              const where = item.roomNumber ? t("hotelOps.lostFound.inRoom", "room {number}", { number: item.roomNumber }) : item.place;
              const kept = [item.storageSpot, item.holderName, item.returnedTo].filter(Boolean).join(" · ");
              const left = item.status === "stored" ? (item.daysToKeep > 0 ? t("hotelOps.lostFound.keepFor", "kept {days} more days", { days: item.daysToKeep }) : t("hotelOps.lostFound.mayGo", "may go now")) : null;
              return (
                <li key={item.id}>
                  <div className={cn(RECORD_ROW, "hover:bg-card")}>
                    <RecordLead>
                      <span className="block truncate"><span className="text-body font-semibold text-ink">{item.description}</span> <span className="text-ink-3">{item.number}</span></span>
                      <RecordFold className="text-caption">{[where, businessDay(new Date(item.foundAt), timeZone), kept, left].filter(Boolean).join(" · ")}</RecordFold>
                    </RecordLead>
                    <RecordCell className="text-ink-2">{[where, businessDay(new Date(item.foundAt), timeZone)].filter(Boolean).join(" · ")}</RecordCell>
                    <RecordCell className="text-ink-2">{[kept, left].filter(Boolean).join(" · ")}</RecordCell>
                    <RecordCell><Badge variant={item.status === "stored" ? "info" : "neutral"}>{t(`hotelOps.lostFound.statuses.${item.status}`, item.status)}</Badge></RecordCell>
                    {can.lostFound ? (
                      <RecordEnd>
                        <span className="flex flex-wrap justify-end gap-1">
                          {item.can.move ? (
                            <Button variant="ghost" onClick={() => { const spot = window.prompt(t("hotelOps.lostFound.moveTo", "Where is it kept now?"), item.storageSpot ?? ""); if (spot !== null) void run(() => hPost(`/lost-found/${item.id}/move`, { storageSpot: spot || null })); }}>
                              {t("hotelOps.lostFound.move", "Move")}
                            </Button>
                          ) : null}
                          {item.can.giveBack ? <Button variant="secondary" onClick={() => setGiving({ item, returnedTo: "", phone: "", signerName: "", typed: true, drawn: null })}>{t("hotelOps.lostFound.giveBack", "Hand back")}</Button> : null}
                          {item.can.letGo ? (
                            <>
                              <Button variant="ghost" onClick={() => void run(() => hPost(`/lost-found/${item.id}/let-go`, { outcome: "donated" }))}>{t("hotelOps.lostFound.donate", "Donated")}</Button>
                              <Button variant="ghost" onClick={() => void run(() => hPost(`/lost-found/${item.id}/let-go`, { outcome: "disposed" }))}>{t("hotelOps.lostFound.dispose", "Disposed of")}</Button>
                            </>
                          ) : null}
                        </span>
                      </RecordEnd>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </RecordRows>
        </RecordList>
      )}
      {next ? <Button variant="secondary" onClick={() => void load(next)}>{t("hotelOps.more", "More")}</Button> : null}
    </section>
  );
}
