"use client";

import { Check } from "@/components/icons/i/check";
import { ScrollText } from "@/components/icons/i/scroll-text";
import { StickyNote } from "@/components/icons/i/sticky-note";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { KitchenTicket } from "@/lib/restaurant/restaurant-view";
import { cn } from "@/lib/utils";
import { MenuMarks } from "../menu-marks";
import { TICKET_TYPE } from "./ticket-type";
import type { Density } from "./use-board-prefs";

type Line = KitchenTicket["lines"][number];

/** CG3 W4-T7 (G5.10): a line's standing prep instructions as sent (the ticket line carries them once the contract does, a wiring line). */
function prepOf(line: object): string | null {
  const prep = (line as { prepInstructions?: string | null }).prepInstructions;
  return typeof prep === "string" && prep.trim() ? prep.trim() : null;
}

/**
 * POS-032: one item of a ticket. How many, the name over its options, the standing prep instruction, the line's note and
 * the allergens, and at the end a mark that is empty while the item is to make and filled once it is done. Where the board
 * lets a cook tap it (RST11, RG-09), the whole row is the button: a tap marks it done, another tap takes the mark back. A
 * cancelled item is struck through and says "Cancelled"; it is not a button. POS-143: a name and one line of options share
 * the row's 44 px; a note stands on a grey ground in bold, an allergen alone is in colour.
 */
export function TicketLine({
  line,
  seatLabel,
  move,
  busy,
  density,
  onTap,
}: {
  line: Line;
  /** The seat chip's words, "Seat 2". */
  seatLabel: string | null;
  /** What a tap does (`itemMoveOf`): mark it ready, take the mark back, or nothing. */
  move: "ready" | "new" | null;
  busy: boolean;
  density: Density;
  onTap?: (move: "ready" | "new") => void;
}) {
  const t = useTranslations("restaurant.kitchen");
  const cancelled = line.status === "void";
  const done = line.status === "ready";
  const prep = prepOf(line);
  const options = line.modifiers.join(", ");
  const tappable = Boolean(move && onTap);
  const quiet = done || cancelled;
  const type = TICKET_TYPE[density];
  // A name alone stands in the middle of its row; with more under it, the row starts at the top.
  const alone = !options && !prep && !line.note && !line.allergens?.length && !line.dietary?.length;

  const body = (
    <>
      <span
        className={cn(
          "shrink-0 text-start font-bold tabular-nums",
          type.qty,
          quiet ? "text-ink-3" : "text-foreground",
        )}
        data-kitchen-line-qty=""
      >
        {Number(line.qty)}
      </span>
      <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
        <span className={cn("max-w-full break-words font-semibold", type.item, quiet ? "text-ink-3" : "text-foreground", cancelled && "line-through")}>
          {line.name}
          {/* CG-17 (D-463): the seat the tab's item is for. */}
          {line.seat && seatLabel ? (
            <span className="ms-2 inline-block rounded-tile border border-border px-1.5 align-middle text-small font-medium text-ink-3 no-underline" data-kitchen-line-seat={line.seat}>
              {seatLabel}
            </span>
          ) : null}
          {cancelled ? <span className="ms-2 inline-block align-middle text-small font-medium text-kds-rush-ink no-underline">{t("cancelled")}</span> : null}
        </span>
        {options ? <span className={cn("-mt-0.5 max-w-full break-words font-medium", type.modifier, quiet ? "text-ink-3" : "text-ink-2")}>{options}</span> : null}
        {/* CG3 W4-T7 (G5.10, OPS-T9): the dish's standing prep instructions, then the line note, bold on a grey ground: each with its icon. */}
        {prep ? (
          <span className={cn("flex max-w-full items-start gap-1.5 text-ink-2", type.modifier)} data-kitchen-line-prep="">
            <ScrollText className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span className="break-words">{prep}</span>
          </span>
        ) : null}
        {line.note ? (
          <span className={cn("flex max-w-full items-start gap-1.5 rounded-tile bg-muted px-1.5 py-0.5 font-semibold text-foreground", type.note)} data-kitchen-line-note="">
            <StickyNote className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span className="break-words">{line.note}</span>
          </span>
        ) : null}
        <MenuMarks allergens={line.allergens} dietary={line.dietary} size="lg" />
      </span>
      {tappable || done ? (
        <span
          className={cn("flex shrink-0 items-center justify-center rounded-full transition-colors duration-200 ease-out motion-reduce:transition-none", type.mark, !alone && "mt-0.5", done ? "bg-ink-fill text-ink-fill-foreground" : "border-2 border-input")}
          aria-hidden
          data-kitchen-line-mark={done ? "done" : "todo"}
        >
          {done ? <Check className="size-3/5" /> : null}
        </span>
      ) : null}
    </>
  );

  const row = cn("flex w-full rounded-control px-1 text-start", alone ? "items-center" : "items-start", type.row);
  return (
    <li data-kitchen-line={line.name} data-item-status={line.status}>
      {tappable && move && onTap ? (
        <Button
          type="button"
          variant={null}
          size={null}
          className={cn(row, "h-auto justify-start whitespace-normal font-normal hover:bg-subtle disabled:opacity-60")}
          disabled={busy}
          aria-pressed={done}
          aria-label={t(move === "ready" ? "item.markReady" : "item.markNew", { name: line.name })}
          onClick={() => onTap(move)}
          data-kitchen-item={line.name}
        >
          {body}
        </Button>
      ) : (
        <div className={row}>{body}</div>
      )}
    </li>
  );
}
