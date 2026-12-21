"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { PHONE_SHEET } from "./move-table-dialog";

/**
 * W5-T1 review: an order another till owns, offered to this one. A write here was refused for it (409 TAB_OWNED_ELSEWHERE):
 * the order is named with the till that holds it, and one button takes it over (`POST /api/restaurant/tabs/:id/take-over`),
 * after which only this till writes to it. Who may take an order over is the server's rule; its refusal is said as it says it.
 */
export function TakeOverDialog({
  open,
  label,
  ownerName,
  busy,
  onTakeOver,
  onClose,
}: {
  open: boolean;
  /** The order as the till names it ("T2"). */
  label: string;
  /** The till that owns it, by its register's name; null when this till does not know it. */
  ownerName: string | null;
  busy: boolean;
  onTakeOver: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("restaurant.till.order.owned");
  return (
    <Dialog open={open} onOpenChange={(next) => (!next && !busy ? onClose() : undefined)}>
      <DialogContent className={cn("gap-4 sm:max-w-[400px]", PHONE_SHEET)} data-take-over="">
        <span aria-hidden className="mx-auto -mt-2 h-1 w-10 rounded-full bg-border-strong sm:hidden" />
        <DialogHeader>
          <DialogTitle>{t("title", { label })}</DialogTitle>
          <DialogDescription>{ownerName ? t("description", { register: ownerName }) : t("descriptionUnnamed")}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button type="button" variant="secondary" size="lg" disabled={busy} onClick={onClose}>
            {t("notNow")}
          </Button>
          <Button type="button" variant="strong" size="lg" loading={busy} onClick={onTakeOver} data-confirm-take-over="">
            {t("takeOver")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
