"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Minus } from "@/components/icons/i/minus";
import { Plus } from "@/components/icons/i/plus";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { OpenTabTarget } from "@/lib/pos/restaurant/table-actions";

/**
 * RST6 (D-335): opening a tab: at a table (how many sit, when Settings → Restaurant asks), or at no table, eaten
 * in or taken away (a name the floor and the kitchen call it by, and the guests when eaten in).
 */
export function OpenTabDialog({
  target,
  askGuests,
  busy,
  onCancel,
  onOpen,
}: {
  target: OpenTabTarget | null;
  askGuests: boolean;
  busy: boolean;
  onCancel: () => void;
  onOpen: (details: { guests: number | null; label: string | null }) => void;
}) {
  const t = useTranslations("restaurant.till.open");
  const tc = useTranslations("common");
  const [guests, setGuests] = useState(2);
  const [label, setLabel] = useState("");

  useEffect(() => {
    if (!target) return;
    setGuests(target.kind === "table" ? Math.min(2, target.seats) : 1);
    setLabel("");
  }, [target]);

  if (!target) return null;
  const withGuests = askGuests && target.kind !== "pickup";
  const title = target.kind === "table" ? t("tableTitle", { name: target.tableName }) : target.kind === "pickup" ? t("pickupTitle") : t("dineInTitle");

  return (
    <Dialog open onOpenChange={(open) => (!open && !busy ? onCancel() : undefined)}>
      <DialogContent className="sm:max-w-sm" data-open-tab={target.kind}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{target.kind === "table" ? t("tableDescription") : t("walkInDescription")}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            onOpen({ guests: withGuests ? guests : null, label: target.kind === "table" ? null : label.trim() || null });
          }}
        >
          {target.kind !== "table" ? (
            <div className="space-y-1.5">
              <Label htmlFor="tab-label">{t("label")}</Label>
              <Input id="tab-label" value={label} maxLength={60} placeholder={t("labelPlaceholder")} onChange={(event) => setLabel(event.target.value)} autoComplete="off" autoFocus />
            </div>
          ) : null}
          {withGuests ? (
            <div className="space-y-1.5">
              <Label>{t("guests")}</Label>
              <div className="flex items-center gap-3">
                <Button type="button" size="icon" variant="outline" aria-label={t("fewer")} onClick={() => setGuests((value) => Math.max(1, value - 1))} disabled={busy || guests <= 1}>
                  <Minus className="size-4" />
                </Button>
                <span className="min-w-10 text-center text-2xl font-semibold tabular-nums" aria-live="polite" data-guests="">
                  {guests}
                </span>
                <Button type="button" size="icon" variant="outline" aria-label={t("more")} onClick={() => setGuests((value) => Math.min(500, value + 1))} disabled={busy}>
                  <Plus className="size-4" />
                </Button>
              </div>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
              {tc("cancel")}
            </Button>
            <Button variant="strong" type="submit" disabled={busy} data-confirm-open="">
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              {t("open")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
