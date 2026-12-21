"use client";

import { useState } from "react";
import { Flame } from "@/components/icons/i/flame";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { REFIRE_REASONS, type RefireReason } from "@/lib/restaurant/menu-availability";


export interface RefireChoice {
  /** The items chosen, each with how many (the whole when the dialog does not ask). */
  items: Array<{ id: string; qty: number }>;
  reason: RefireReason;
  note: string | null;
  rush: boolean;
}

/**
 * CG-10 (D-460): make items already sent again (a re-fire), from the kitchen display's ticket or the till's sent line:
 * which items (all by default), how many when `askQty` (the till's line), why, a note, and whether it is a rush. The
 * server writes a new `refire` ticket with the reason; the bill and the stock do not change. The caller mounts it only
 * while open, keyed by what it re-fires.
 */
export function RefireDialog({
  open,
  title,
  items,
  askQty = false,
  defaultRush = false,
  busy,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  items: ReadonlyArray<{ id: string; name: string; qty: number }>;
  askQty?: boolean;
  defaultRush?: boolean;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (choice: RefireChoice) => void;
}) {
  const t = useTranslations("restaurant.refire");
  const tc = useTranslations("common");
  // Mounted afresh for each re-fire (the caller keys it), so its choices start from the items given.
  const [chosen, setChosen] = useState<Record<string, number>>(() => Object.fromEntries(items.map((item) => [item.id, item.qty])));
  const [reason, setReason] = useState<RefireReason>("wrong");
  const [note, setNote] = useState("");
  const [rush, setRush] = useState(defaultRush);

  const picked = items.filter((item) => (chosen[item.id] ?? 0) > 0);
  const valid = picked.length > 0 && picked.every((item) => chosen[item.id]! <= item.qty) && (reason !== "other" || note.trim().length > 0);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onCancel()}>
      <DialogContent className="sm:max-w-md" data-refire-dialog="">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <ul className="space-y-1.5">
          {items.map((item) => (
            <li key={item.id} className="flex items-center gap-2 text-small">
              <Checkbox
                id={`refire-${item.id}`}
                checked={(chosen[item.id] ?? 0) > 0}
                onCheckedChange={(checked) => setChosen((current) => ({ ...current, [item.id]: checked ? item.qty : 0 }))}
                aria-label={item.name}
              />
              <label htmlFor={`refire-${item.id}`} className="min-w-0 flex-1 truncate">
                {item.name}
              </label>
              {askQty && item.qty > 1 ? (
                <Input
                  type="number"
                  inputMode="decimal"
                  min={1}
                  max={item.qty}
                  className="h-8 w-20"
                  value={chosen[item.id] ?? 0}
                  onChange={(event) => setChosen((current) => ({ ...current, [item.id]: Math.max(0, Math.min(item.qty, Number(event.target.value) || 0)) }))}
                  aria-label={t("qty", { name: item.name })}
                />
              ) : (
                <span className="tabular-nums text-ink-3">× {item.qty}</span>
              )}
            </li>
          ))}
        </ul>
        <div className="space-y-1.5">
          <Label htmlFor="refire-reason">{t("reason")}</Label>
          <NativeSelect id="refire-reason" value={reason} onChange={(event) => setReason(event.target.value as RefireReason)} data-refire-reason="">
            {REFIRE_REASONS.map((key) => (
              <option key={key} value={key}>
                {t(`reasons.${key}`)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="refire-note" required={reason === "other"}>{t("note")}</Label>
          <Input id="refire-note" value={note} maxLength={200} onChange={(event) => setNote(event.target.value)} placeholder={t("notePlaceholder")} />
        </div>
        <label className="flex items-center gap-2 text-small">
          <Checkbox checked={rush} onCheckedChange={setRush} aria-label={t("rush")} />
          <Flame className="size-4 text-status-danger-ink" aria-hidden />
          {t("rush")}
        </label>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={busy} onClick={onCancel}>
            {tc("cancel")}
          </Button>
          <Button
            type="button"
            disabled={busy || !valid}
            onClick={() => onConfirm({ items: picked.map((item) => ({ id: item.id, qty: chosen[item.id]! })), reason, note: note.trim() || null, rush })}
            data-refire-confirm=""
          >
            <RotateCcw className="size-4" />
            {t("confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
