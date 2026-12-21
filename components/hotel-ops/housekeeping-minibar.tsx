"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { ProductPicker, type PickedProduct } from "@/components/jobs/job-pickers";
import { describeApiError } from "@/lib/api/client";
import { hGet, hPost, num } from "@/lib/hotel/hotel-api";
import type { MinibarCount, MinibarItem } from "@/components/hotel/minibar-view";
import type { Task } from "./ops-view";

/**
 * HC lane D (D-813, HC-14): the housekeeping page's minibar.
 *
 * - `StayOverMinibar`: at a stay-over cleaning the housekeeper counts what was used of the room type's items; the count shows on
 *   the task and starts the desk's check-out sheet, the free supplies go out of stock, nothing is charged (the minibar is charged
 *   at Prepare check-out). Once per task.
 * - `MinibarManager` (`hotel.setup`): a room type's minibar items (products in the "Minibar" category, stock-tracked, with the
 *   guest's price or the product's) and free room supplies (soap, water: internal use, never charged).
 */

interface RoomTypeLite {
  id: string;
  name: string;
}

export function StayOverMinibar({ task, onSaved }: { task: Task; onSaved: () => void }) {
  const t = useTranslations("hotelDaily.housekeeping");
  const [count, setCount] = useState<MinibarCount | null | undefined>(undefined);
  const [items, setItems] = useState<MinibarItem[]>([]);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const detail = await hGet<{ minibar: MinibarCount | null }>(`/housekeeping/tasks/${task.id}`);
      setCount(detail.minibar);
      if (!detail.minibar) setItems((await hGet<{ items: MinibarItem[] }>(`/housekeeping/tasks/${task.id}/minibar`)).items);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [task.id, t]);
  useEffect(() => void load(), [load]);

  const save = async () => {
    setBusy(true);
    try {
      const lines = items.map((item) => ({ itemId: item.id, quantity: Math.max(0, Math.trunc(Number(typed[item.id] || 0))) }));
      setCount(await hPost<MinibarCount>(`/housekeeping/tasks/${task.id}/minibar`, { lines }));
      toast.success(t("counted"));
      onSaved();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  if (count === undefined) return null;
  if (count) {
    return (
      <div className="space-y-1" data-testid="housekeeping-minibar-count">
        <p className="flex items-center gap-2 text-body font-semibold">
          {t("countTitle")} <Badge variant="info">{count.tag}</Badge>
        </p>
        <p className="text-ink-3">{count.lines.length ? count.lines.map((line) => `${line.name} × ${num(line.quantity)}`).join(" · ") : t("nothingUsed")}</p>
      </div>
    );
  }
  if (!items.length) return null;
  return (
    <div className="w-full space-y-2 text-small" data-testid="housekeeping-minibar-entry">
      <p className="font-semibold">{t("countTitle")}</p>
      <p className="text-ink-3">{t("countHelp")}</p>
      <ul className="flex flex-wrap gap-3">
        {items.map((item) => (
          <li key={item.id} className="flex items-center gap-1">
            <span>
              {item.name}
              {item.kind === "supply" ? <span className="text-ink-3"> ({t("free")})</span> : null}
            </span>
            <Input className="w-16" inputMode="numeric" aria-label={t("used", { name: item.name })} value={typed[item.id] ?? ""} placeholder="0" onChange={(event) => setTyped({ ...typed, [item.id]: event.target.value.replace(/\D/g, "") })} />
          </li>
        ))}
      </ul>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void save()}>
        {t("saveCount")}
      </Button>
    </div>
  );
}

export function MinibarManager() {
  const t = useTranslations("hotelDaily.housekeeping");
  const [types, setTypes] = useState<RoomTypeLite[]>([]);
  const [typeId, setTypeId] = useState("");
  const [items, setItems] = useState<MinibarItem[]>([]);
  const [picked, setPicked] = useState<PickedProduct | null>(null);
  const [kind, setKind] = useState<"minibar" | "supply">("minibar");
  const [price, setPrice] = useState("");
  const [par, setPar] = useState("1");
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
      setItems((await hGet<{ items: MinibarItem[] }>(`/room-types/${typeId}/minibar`)).items);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [typeId, t]);
  useEffect(() => void load(), [load]);

  const act = async (work: () => Promise<{ items: MinibarItem[] }>) => {
    setBusy(true);
    try {
      setItems((await work()).items);
      setPicked(null);
      setPrice("");
      setPar("1");
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  const add = () =>
    picked &&
    act(() =>
      hPost(`/room-types/${typeId}/minibar`, {
        productId: picked.id,
        kind,
        parLevel: Math.max(1, Math.trunc(Number(par || 1))),
        ...(kind === "minibar" && price.trim() ? { unitPrice: price.trim() } : {}),
        sortOrder: items.length,
      }),
    );

  if (!types.length) return null;
  return (
    <section className="space-y-2 rounded-card border border-border p-3 bg-card shadow-card" data-testid="housekeeping-minibar-items">
      <h2 className="text-small font-semibold">{t("manageTitle")}</h2>
      <p className="text-caption text-ink-3">{t("manageHelp")}</p>
      <NativeSelect className="w-56" aria-label={t("roomType")} value={typeId} onChange={(event) => setTypeId(event.target.value)}>
        {types.map((type) => (
          <option key={type.id} value={type.id}>
            {type.name}
          </option>
        ))}
      </NativeSelect>
      <div className="flex flex-wrap items-start gap-2">
        <div className="w-72">{picked ? <p className="py-2 text-small font-medium">{picked.name}</p> : <ProductPicker placeholder={t("product")} onPick={setPicked} />}</div>
        <NativeSelect className="w-44" aria-label={t("kind")} value={kind} onChange={(event) => setKind(event.target.value as "minibar" | "supply")}>
          <option value="minibar">{t("kinds.minibar")}</option>
          <option value="supply">{t("kinds.supply")}</option>
        </NativeSelect>
        {kind === "minibar" ? <Input className="w-28" inputMode="decimal" aria-label={t("price")} placeholder={picked ? picked.price.toFixed(2) : t("price")} value={price} onChange={(event) => setPrice(event.target.value.replace(/[^\d.]/g, ""))} /> : null}
        <Input className="w-20" inputMode="numeric" aria-label={t("par")} placeholder={t("par")} value={par} onChange={(event) => setPar(event.target.value.replace(/\D/g, ""))} />
        <Button size="sm" variant="secondary" disabled={busy || !picked || !typeId} onClick={() => void add()}>
          {t("add")}
        </Button>
        {picked ? (
          <Button size="sm" variant="ghost" onClick={() => setPicked(null)}>
            {t("change")}
          </Button>
        ) : null}
      </div>
      <ul className="divide-y divide-border rounded-card border border-border text-small bg-card shadow-card">
        {items.map((item) => (
          <li key={item.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
            <span>
              {item.name} <span className="text-ink-3">· {item.kind === "supply" ? t("kinds.supply") : num(item.unitPrice).toFixed(2)} · {t("parOf", { count: num(item.parLevel) })}</span>
            </span>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(() => hPost(`/minibar-items/${item.id}/archive`, {}))}>
              {t("remove")}
            </Button>
          </li>
        ))}
        {items.length === 0 ? <li className="px-3 py-3 text-ink-3">{t("empty")}</li> : null}
      </ul>
    </section>
  );
}
