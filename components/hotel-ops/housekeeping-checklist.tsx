"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { hGet, hPost } from "@/lib/hotel/hotel-api";
import { ticksOf, type ChecklistItem, type CheckDraft } from "./checklist-view";

/**
 * BT Wave 3 Lane H6 (D-790): room checklists on the housekeeping board.
 *
 * - **At finish** (`FinishChecks`): the room type's items, each ticked or not with a note for what is missing; sent with the
 *   finish (`checks`), the server writes one row per item and lists the missing ones in the step's note.
 * - **The lists** (`ChecklistManager`, a housekeeping supervisor or hotel set-up): a room type's items, added and taken off.
 */

export function FinishChecks({ taskId, onChange }: { taskId: string; onChange: (checks: Array<{ itemId: string; ticked: boolean; note: string | null }>) => void }) {
  const t = useFallbackTranslator(useTranslations());
  const [items, setItems] = useState<ChecklistItem[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, CheckDraft>>({});
  useEffect(() => {
    let live = true;
    void hGet<{ checklist: { items: ChecklistItem[] } }>(`/housekeeping/tasks/${taskId}`)
      .then((task) => {
        if (!live) return;
        setItems(task.checklist.items);
        setDrafts(Object.fromEntries(task.checklist.items.map((item) => [item.id, { ticked: false, note: "" }])));
      })
      .catch(() => live && setItems([]));
    return () => {
      live = false;
    };
  }, [taskId]);
  useEffect(() => {
    if (items) onChange(ticksOf(items, drafts));
  }, [items, drafts, onChange]);
  if (!items?.length) return null;
  return (
    <ul className="divide-y divide-border rounded-card border border-border bg-card shadow-card" data-testid="housekeeping-checklist" aria-label={t("hotelOps.checklist.title", "Checklist")}>
      {items.map((item) => {
        const draft = drafts[item.id] ?? { ticked: false, note: "" };
        return (
          <li key={item.id} className="flex flex-wrap items-center gap-2 text-small">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={draft.ticked} onChange={(event) => setDrafts({ ...drafts, [item.id]: { ...draft, ticked: event.target.checked } })} />
              {item.label}
            </label>
            {!draft.ticked ? (
              <Input className="h-8 w-56" aria-label={t("hotelOps.checklist.missingNote", "What is missing")} placeholder={t("hotelOps.checklist.missingNote", "What is missing")} value={draft.note} onChange={(event) => setDrafts({ ...drafts, [item.id]: { ...draft, note: event.target.value } })} />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

interface RoomTypeLite {
  id: string;
  name: string;
}

export function ChecklistManager() {
  const t = useFallbackTranslator(useTranslations());
  const [types, setTypes] = useState<RoomTypeLite[]>([]);
  const [typeId, setTypeId] = useState("");
  const [items, setItems] = useState<ChecklistItem[]>([]);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void hGet<{ roomTypes: RoomTypeLite[] }>("/room-types")
      .then((answer) => {
        setTypes(answer.roomTypes);
        setTypeId((current) => current || answer.roomTypes[0]?.id || "");
      })
      .catch(() => setTypes([]));
  }, []);
  const load = useCallback(async () => {
    if (!typeId) return setItems([]);
    try {
      setItems((await hGet<{ checklist: ChecklistItem[] }>(`/room-types/${typeId}/checklist`)).checklist);
    } catch (error) {
      toast.error(describeApiError(error, t("hotelOps.loadFailed", "Could not load")));
    }
  }, [typeId, t]);
  useEffect(() => void load(), [load]);

  const act = async (work: () => Promise<{ checklist: ChecklistItem[] }>) => {
    setBusy(true);
    try {
      setItems((await work()).checklist);
      setLabel("");
    } catch (error) {
      toast.error(describeApiError(error, t("hotelOps.saveFailed", "Could not save")));
    } finally {
      setBusy(false);
    }
  };

  if (!types.length) return null;
  return (
    <section className="space-y-2 rounded-card border border-border p-3 bg-card shadow-card" data-testid="housekeeping-checklists">
      <h2 className="text-small font-semibold">{t("hotelOps.checklist.manageTitle", "Room checklists")}</h2>
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect className="w-56" aria-label={t("hotelOps.checklist.roomType", "Room type")} value={typeId} onChange={(event) => setTypeId(event.target.value)}>
          {types.map((type) => (
            <option key={type.id} value={type.id}>
              {type.name}
            </option>
          ))}
        </NativeSelect>
        <Input className="w-64" aria-label={t("hotelOps.checklist.item", "Item to check")} placeholder={t("hotelOps.checklist.item", "Item to check")} value={label} onChange={(event) => setLabel(event.target.value)} maxLength={120} />
        <Button size="sm" variant="secondary" disabled={busy || !label.trim() || !typeId} onClick={() => void act(() => hPost(`/room-types/${typeId}/checklist`, { label: label.trim(), sortOrder: items.length }))}>
          {t("hotelOps.checklist.add", "Add")}
        </Button>
      </div>
      <ul className="divide-y divide-border rounded-card border border-border text-small bg-card shadow-card">
        {items.map((item) => (
          <li key={item.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
            <span>{item.label}</span>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(() => hPost(`/checklist-items/${item.id}/archive`, {}))}>
              {t("hotelOps.checklist.remove", "Take off")}
            </Button>
          </li>
        ))}
        {items.length === 0 ? <li className="px-3 py-3 text-ink-3">{t("hotelOps.checklist.empty", "No item yet: a cleaning of this room type is finished without a checklist.")}</li> : null}
      </ul>
    </section>
  );
}
