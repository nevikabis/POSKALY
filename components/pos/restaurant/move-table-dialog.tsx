"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { RestaurantFloor } from "@/lib/pos/restaurant/tables-model";
import { cn } from "@/lib/utils";

/** Dialogs are sheets on a phone: pinned to the bottom edge, with a handle. */
export const PHONE_SHEET = "max-sm:top-auto max-sm:bottom-0 max-sm:max-w-full max-sm:translate-y-0 max-sm:rounded-b-none";

/**
 * W5-T1 (Posmic `move-tab-dialog.tsx`'s transfer, cut to v1.1): an order moved to a free table. The free tables by floor as a
 * grid, one chosen and then confirmed; no merge (v1.1 does not offer it from the till) and no move off the tables.
 */
export function MoveTableDialog({
  open,
  label,
  floors,
  busy,
  onCancel,
  onMove,
}: {
  open: boolean;
  /** The order as the till names it ("T2"). */
  label: string;
  /** Each floor with its free tables only; floors with none are left out. */
  floors: readonly RestaurantFloor[];
  busy: boolean;
  onCancel: () => void;
  onMove: (tableId: string) => void;
}) {
  const t = useTranslations("restaurant.till.order.move");
  const [chosen, setChosen] = useState<string | null>(null);

  useEffect(() => {
    if (open) setChosen(null);
  }, [open]);

  if (!open) return null;
  return (
    <Dialog open onOpenChange={(next) => (!next && !busy ? onCancel() : undefined)}>
      <DialogContent className={cn("max-h-[90dvh] gap-4 overflow-y-auto sm:max-w-[520px]", PHONE_SHEET)} data-move-table="">
        <span aria-hidden className="mx-auto -mt-2 h-1 w-10 rounded-full bg-border-strong sm:hidden" />
        <DialogHeader>
          <DialogTitle>{t("title", { label })}</DialogTitle>
          <DialogDescription>{floors.length > 0 ? t("description") : t("noneFree")}</DialogDescription>
        </DialogHeader>
        {floors.map((floor) => (
          <section key={floor.id} className="space-y-2" aria-label={floor.name}>
            {floors.length > 1 ? <h3 className="text-small font-semibold text-ink-2">{floor.name}</h3> : null}
            <div className="grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-2" role="radiogroup" aria-label={floor.name}>
              {floor.tables.map((table) => (
                <Button
                  key={table.id}
                  type="button"
                  role="radio"
                  aria-checked={chosen === table.id}
                  variant="secondary"
                  size="lg"
                  disabled={busy}
                  onClick={() => setChosen(table.id)}
                  className={cn("h-14 flex-col gap-0 whitespace-normal px-2", chosen === table.id && "border-2 border-action-ink bg-action-soft")}
                  data-move-to={table.name}
                >
                  <span className="max-w-full truncate text-body font-semibold" title={table.name}>
                    {table.name}
                  </span>
                  <span className="text-caption text-ink-2">{t("seats", { count: table.seats })}</span>
                </Button>
              ))}
            </div>
          </section>
        ))}
        <DialogFooter className="gap-2">
          <Button type="button" variant="secondary" size="lg" onClick={onCancel} disabled={busy}>
            {t("cancel")}
          </Button>
          <Button type="button" variant="strong" size="lg" disabled={!chosen} loading={busy} onClick={() => chosen && onMove(chosen)} data-confirm-move="">
            {t("confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
