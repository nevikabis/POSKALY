"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { describeApiError } from "@/lib/api/client";
import { onDisplay, recallOf, type BoardMove } from "@/lib/restaurant/kitchen-board";
import type { KitchenTicket } from "@/lib/restaurant/restaurant-view";
import { readRecall } from "./kitchen-client";

/**
 * RST7 (D-337): the kitchen display's recall list: the tickets served lately (this business day and the one before),
 * the last served first, a station's alone on a station's board. "Bring back" puts an order's ticket at the pass
 * (ready) and a void ticket back to new, for every screen.
 */
export function RecallDialog({
  open,
  onOpenChange,
  branchId,
  stationId,
  shown,
  timeZone,
  busy,
  onRecall,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  branchId: string;
  stationId: string | null;
  /** RST9 (D-375): the stations the display shows; a printer-only station's tickets are left out. */
  shown?: ReadonlySet<string> | null;
  timeZone: string;
  busy: ReadonlySet<string>;
  /** Moves the ticket; resolves true when it moved (it then leaves this list). */
  onRecall: (ticket: KitchenTicket, move: BoardMove) => Promise<boolean>;
}) {
  const t = useTranslations("restaurant.kitchen.recall");
  const tKitchen = useTranslations("restaurant.kitchen");
  const locale = useLocale();
  const [state, setState] = useState<{ tickets: KitchenTicket[] } | { failed: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    readRecall(branchId, stationId).then(
      (tickets) => live && setState({ tickets: shown ? onDisplay(tickets, shown) : tickets }),
      (error: unknown) => live && setState({ failed: describeApiError(error, tKitchen("unreachable")) }),
    );
    return () => {
      live = false;
      setState(null);
    };
  }, [open, branchId, stationId, shown, tKitchen]);

  const timeOf = (instant: string | null) => {
    if (!instant) return "";
    try {
      return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(instant));
    } catch {
      return new Date(instant).toLocaleTimeString();
    }
  };

  const recall = async (ticket: KitchenTicket) => {
    const move = recallOf(ticket);
    if (!move) return;
    if (await onRecall(ticket, move)) setState((current) => (current && "tickets" in current ? { tickets: current.tickets.filter((each) => each.id !== ticket.id) } : current));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-kitchen-recall="">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        {state === null ? (
          <p className="py-6 text-center text-small text-ink-3" aria-busy="true">
            {t("loading")}
          </p>
        ) : "failed" in state ? (
          <p role="alert" className="rounded-control border border-status-danger-line bg-status-danger-soft p-3 text-small text-status-danger-ink">
            {state.failed}
          </p>
        ) : state.tickets.length === 0 ? (
          <p className="py-6 text-center text-small text-ink-3">{t("empty")}</p>
        ) : (
          <ul className="divide-y">
            {state.tickets.map((ticket) => (
              <li key={ticket.id} className="flex items-center gap-3 py-3" data-kitchen-recall-ticket={ticket.number}>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 font-medium">
                    <span className="tabular-nums">#{ticket.number}</span>
                    <span className="truncate">{ticket.label}</span>
                    {ticket.kind === "void" ? <Badge variant="destructive">{t("void")}</Badge> : null}
                  </p>
                  <p className="truncate text-small text-ink-3">{ticket.lines.map((line) => `${Number(line.qty)} × ${line.name}`).join(", ")}</p>
                  <p className="text-caption text-ink-3">{t("servedAt", { time: timeOf(ticket.servedAt) })}</p>
                </div>
                <Button type="button" variant="secondary" disabled={busy.has(ticket.id)} onClick={() => void recall(ticket)}>
                  {t("bringBack")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
