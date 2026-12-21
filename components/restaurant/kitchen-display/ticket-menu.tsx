"use client";

import { useState } from "react";
import { Ban } from "@/components/icons/i/ban";
import { Ellipsis } from "@/components/icons/i/ellipsis";
import { Flame } from "@/components/icons/i/flame";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { mayRefire, mayRush } from "@/lib/restaurant/kitchen-board";
import type { KitchenTicket } from "@/lib/restaurant/restaurant-view";

type Line = KitchenTicket["lines"][number];

/** The items of a ticket that may be marked sold out: a sold item the till knows, not a cancelled one, on a ticket to make. */
export function soldOutChoices(ticket: Pick<KitchenTicket, "kind" | "lines">): Line[] {
  return ticket.kind === "void" ? [] : ticket.lines.filter((line) => line.productId && line.status !== "void");
}

/**
 * POS-032: the few things a cook rarely does to a ticket, behind one "More" button so the card has one main action: rush
 * it or put it back in its turn (CG-10, D-460), make its items again (re-fire), and, on a person's board (a paired screen
 * has none, D-411), mark one of its items sold out (CG-08), which asks which item and then confirms. Nothing is drawn when
 * the ticket allows none of them.
 */
export function TicketMenu({
  ticket,
  rushed,
  triggerClassName = "size-11",
  onRush,
  onRefire,
  onSoldOut,
}: {
  ticket: KitchenTicket;
  rushed: boolean;
  /** The "More" button's size, by the card's density. */
  triggerClassName?: string;
  onRush?: (ticket: KitchenTicket, priority: "normal" | "rush") => void;
  onRefire?: (ticket: KitchenTicket) => void;
  onSoldOut?: (ticket: KitchenTicket, line: Line) => void;
}) {
  const t = useTranslations("restaurant.kitchen");
  const tr = useTranslations("restaurant.refire");
  const [choosing, setChoosing] = useState(false);
  const rush = Boolean(onRush && mayRush(ticket));
  const refire = Boolean(onRefire && mayRefire(ticket));
  const choices = onSoldOut ? soldOutChoices(ticket) : [];
  if (!rush && !refire && choices.length === 0) return null;
  const item = "h-12 gap-3 text-title-3";
  return (
    <>
      {/* Not modal: a dialog opened from an item would leave the page's pointer events locked. Not disabled while a move is under way: a rush is not held up by it. */}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="quiet" size="icon-lg" className={triggerClassName} aria-label={t("moreFor", { number: ticket.number })} title={t("moreFor", { number: ticket.number })} data-kitchen-more="">
            <Ellipsis className="size-5" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56">
          {rush && onRush ? (
            <DropdownMenuItem className={item} onSelect={() => onRush(ticket, rushed ? "normal" : "rush")} data-kitchen-toggle-rush={rushed ? "on" : "off"}>
              <Flame aria-hidden />
              {rushed ? tr("unrush") : tr("rush")}
            </DropdownMenuItem>
          ) : null}
          {refire && onRefire ? (
            <DropdownMenuItem className={item} onSelect={() => onRefire(ticket)} data-kitchen-refire-open="">
              <RotateCcw aria-hidden />
              {t("menu.refire")}
            </DropdownMenuItem>
          ) : null}
          {choices.length > 0 ? (
            <DropdownMenuItem className={item} onSelect={() => setChoosing(true)} data-kitchen-sold-out-open="">
              <Ban aria-hidden />
              {t("menu.soldOut")}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {onSoldOut ? (
        <Dialog open={choosing} onOpenChange={setChoosing}>
          <DialogContent className="sm:max-w-md" data-kitchen-sold-out-dialog="">
            <DialogHeader>
              <DialogTitle>{t("menu.soldOutTitle")}</DialogTitle>
              <DialogDescription>{t("menu.soldOutHint", { number: ticket.number })}</DialogDescription>
            </DialogHeader>
            <ul className="flex flex-col gap-2">
              {choices.map((line) => (
                <li key={line.id}>
                  <Button
                    type="button"
                    variant="secondary"
                    className="h-12 w-full justify-start whitespace-normal text-start text-title-3"
                    onClick={() => {
                      setChoosing(false);
                      onSoldOut(ticket, line);
                    }}
                    data-kitchen-sold-out={line.name}
                  >
                    <Ban aria-hidden />
                    {line.name}
                  </Button>
                </li>
              ))}
            </ul>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
