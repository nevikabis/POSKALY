"use client";

import { useState } from "react";
import { CircleSlash } from "@/components/icons/i/circle-slash";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { Undo2 } from "@/components/icons/i/undo-2";
import { isUnprinted } from "@/lib/restaurant/restaurant-values";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { backOf, collapseLines, forwardOf, isPlainLine, itemMoveOf, type BoardMove, type WaitContext } from "@/lib/restaurant/kitchen-board";
import type { KitchenStation, KitchenTicket } from "@/lib/restaurant/restaurant-view";
import { cn } from "@/lib/utils";
import { byCourse, courseWord } from "@/lib/pos/restaurant/courses";
import { TicketHead } from "./ticket-head";
import { useTicketAge } from "./ticket-age";
import { TicketLine } from "./ticket-line";
import { TicketMenu } from "./ticket-menu";
import { TICKET_TYPE } from "./ticket-type";
import type { Density } from "./use-board-prefs";

/** CG-47 (D-500): a tab's course held back at this ticket's station, shown greyed until it is fired. */
export interface HeldCourseView {
  tabId: string;
  stationId: string;
  course: number;
  courseName: string | null;
  items: Array<{ name: string; qty: string; modifiers: string[]; note: string | null; seat: number | null }>;
}

/**
 * RST7 (D-337): one ticket on the kitchen display. POS-143: a plain card in three parts: the table and the wait over one
 * quiet line of facts (`TicketHead`), the items under their courses, and one main action with one step back before it and
 * the rare things (rush, re-fire, sold out) behind "More". The column says the ticket's state; colour is kept for what
 * needs a cook's eye (late or nearly, rush, re-fire, void, an allergen). A void ticket says to stop making
 * its items and is only acknowledged.
 *
 * RST11 (RG-09, D-374): an item is tapped done and tapped again back to new, on a ticket still on the board; the ticket
 * follows its items on the server. CG-07 to CG-10 (D-460): each item shows its allergens and dietary flags; a rush ticket
 * is flagged; a re-fire says so with its reason. CG-36 (D-467): a ticket overdue while in the kitchen's hands says
 * "Overdue" (and chimes once, in the board). CG-KP (D-473): a ticket of a station that also prints, still unprinted a
 * minute after it was fired, says "Not printed". CG-47 (D-500): with the accept step on, a new ticket is accepted first
 * (its time shown), then started; a tab's items stand under their courses, and the courses still held back at this station
 * show greyed under it until the floor fires them.
 */
export function TicketCard({
  ticket,
  now,
  waits,
  station,
  busy,
  density = "compact",
  onMove,
  onItem,
  onRush,
  onRefire,
  onSoldOut,
  accept = false,
  heldCourses = [],
}: {
  ticket: KitchenTicket;
  /** CG-47 (D-500): the kitchen accepts a ticket before starting it. */
  accept?: boolean;
  /** CG-47 (D-500): the tab's courses held back at this station. */
  heldCourses?: readonly HeldCourseView[];
  now: number;
  /** The branch's "Late after" limits and today's business day, which the age is read against. */
  waits: WaitContext;
  /** Given on the every-station board: which station it is for. */
  station: Pick<KitchenStation, "name" | "kind"> | null;
  busy: boolean;
  /** How big the card is: the screen's own choice. */
  density?: Density;
  onMove: (ticket: KitchenTicket, move: BoardMove) => void;
  /** RST11 (RG-09): an item tapped: ready, or back to new. */
  onItem?: (ticket: KitchenTicket, itemId: string, status: "ready" | "new") => void;
  /** CG-10 (D-460): rush the ticket, or put it back in its turn. */
  onRush?: (ticket: KitchenTicket, priority: "normal" | "rush") => void;
  /** CG-10 (D-460): make its items again. */
  onRefire?: (ticket: KitchenTicket) => void;
  /** CG-08 (D-460): mark an item sold out (a person's board only: a paired screen has none). */
  onSoldOut?: (ticket: KitchenTicket, line: KitchenTicket["lines"][number]) => void;
}) {
  const t = useTranslations("restaurant.kitchen");
  const tCourse = useTranslations("restaurant.courses");
  const ageOf = useTicketAge(now, waits);
  const [expanded, setExpanded] = useState(false);
  const age = ageOf(ticket);
  const isVoid = ticket.kind === "void";
  const isRefire = ticket.kind === "refire";
  const rushed = ticket.priority === "rush" && !isVoid;
  const forward = forwardOf(ticket, { accept });
  const back = backOf(ticket, { accept });
  const unprinted = isUnprinted(ticket, now);
  const type = TICKET_TYPE[density];
  const courseLabel = (name: string | null | undefined, course: number) => courseWord(name, course, (key) => (tCourse.has(key) ? tCourse(key) : null), (n) => t("courses.numbered", { course: n }));

  const { shown } = collapseLines(ticket.lines, expanded, isPlainLine);
  const hidden = ticket.lines.length - shown.length;
  const visible = new Set(shown.map((line) => line.id));
  const groups = byCourse(ticket.lines)
    .map((group) => ({ ...group, lines: group.lines.filter((line) => visible.has(line.id)) }))
    .filter((group) => group.lines.length > 0);
  const coursed = groups.some((group) => group.course !== null);

  const spoken = [t("ticketAria", { number: ticket.number, label: ticket.label }), ticket.orderType ? t(`orderType.${ticket.orderType}`) : null, age.spoken, age.level === "late" ? t("alerts.overdue") : null].filter(Boolean).join(", ");

  return (
    <article
      className={cn(
        "flex flex-col rounded-control border border-border bg-card text-foreground animate-in fade-in duration-200 ease-out motion-reduce:animate-none",
        type.card,
      )}
      aria-label={spoken}
      data-kitchen-ticket={ticket.number}
      data-status={ticket.status}
      data-wait={age.level}
      data-priority={ticket.priority}
      data-kind={ticket.kind}
      data-overdue-alert={age.level === "late" ? "on" : undefined}
      data-unprinted={unprinted ? "" : undefined}
    >
      <TicketHead ticket={ticket} age={age} station={station} density={density} unprinted={unprinted} />

      <div className="flex flex-col border-t border-border pt-1">
        {isVoid ? (
          <p className="flex items-start gap-1.5 px-1 py-1 text-body font-semibold text-kds-rush-ink">
            <CircleSlash className="mt-0.5 size-4 shrink-0" aria-hidden />
            {t("voidHint")}
          </p>
        ) : null}
        {isRefire && ticket.refireNote ? (
          <p className="flex items-start gap-1.5 px-1 py-1 text-body font-semibold text-foreground" data-kitchen-refire-note={ticket.refireNote}>
            <RotateCcw className="mt-0.5 size-4 shrink-0" aria-hidden />
            {ticket.refireNote}
          </p>
        ) : null}
        {groups.map((group) => (
          <div key={group.course ?? "none"} data-kitchen-course={group.course ?? "none"}>
            {coursed && group.course !== null ? (
              <p className="mt-1 flex items-center gap-2 px-1 text-caption font-semibold text-ink-3">
                {courseLabel(group.lines[0]?.courseName, group.course)}
                <span className="h-px flex-1 bg-border" aria-hidden />
              </p>
            ) : null}
            <ul className="flex flex-col">
              {group.lines.map((line) => {
                const move = onItem ? itemMoveOf(ticket, line) : null;
                return (
                  <TicketLine
                    key={line.id}
                    line={line}
                    seatLabel={line.seat ? t("seat", { seat: line.seat }) : null}
                    move={move}
                    busy={busy}
                    density={density}
                    onTap={onItem ? (next) => onItem(ticket, line.id, next) : undefined}
                  />
                );
              })}
            </ul>
          </div>
        ))}
        {hidden > 0 ? (
          <Button type="button" variant="quiet" className={cn("w-full", type.action)} onClick={() => setExpanded(true)} data-kitchen-show-more={hidden}>
            {t("showMore", { count: hidden })}
          </Button>
        ) : null}
        {/* CG-47 (D-500): the tab's later courses held back at this station: greyed until fired. */}
        {heldCourses.map((held) => (
          <div key={held.course} className="mt-1 space-y-0.5 rounded-tile border border-dashed border-border-strong px-2 py-1.5 text-small text-ink-3" data-kitchen-held-course={held.course}>
            <p className="text-caption font-semibold">{t("courses.held", { course: courseLabel(held.courseName, held.course) })}</p>
            {held.items.map((item, index) => (
              <p key={index}>
                <span className="tabular-nums">{Number(item.qty)} ×</span> {item.name}
                {item.modifiers.length > 0 ? <span className="text-small"> · {item.modifiers.join(", ")}</span> : null}
              </p>
            ))}
          </div>
        ))}
      </div>

      <footer className="flex gap-1.5">
        {back ? (
          <Button type="button" variant="quiet" size="icon-lg" className={type.icon} disabled={busy} onClick={() => onMove(ticket, back)} aria-label={t("actions.back")} title={t("actions.back")} data-kitchen-back="">
            <Undo2 className="size-5 rtl:-scale-x-100" aria-hidden />
          </Button>
        ) : null}
        {forward ? (
          <Button type="button" variant="secondary" className={cn("min-w-0 flex-1 font-semibold", type.action)} loading={busy} onClick={() => onMove(ticket, forward)} data-kitchen-move={forward.action}>
            {t(`actions.${forward.action}`)}
          </Button>
        ) : null}
        <TicketMenu ticket={ticket} rushed={rushed} triggerClassName={type.icon} onRush={onRush} onRefire={onRefire} onSoldOut={onSoldOut} />
      </footer>
    </article>
  );
}
