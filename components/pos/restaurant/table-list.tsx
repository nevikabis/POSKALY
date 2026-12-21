"use client";

import { useId, type CSSProperties } from "react";
import { useTranslations } from "next-intl";
import { initialsOf } from "@/components/restaurant/floor-table-card";
import { OrderStageTrack } from "@/components/restaurant/order-stage-track";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { orderStageOf } from "@/lib/pos/restaurant/order-stage";
import { TABLE_STATE_CLASSES, statusOf } from "@/lib/status-registry";
import { cn } from "@/lib/utils";
import { TableMarks, hasAmount, tableMarksOf, useRoving, useTableWords, type TableFacts } from "./table-card";

/**
 * The columns from a canvas 48rem wide (a container query on the canvas, so the docked 1024 canvas keeps the phone's two lines):
 * table, status (the pill, the order's track and the marks, as wide as it needs), guests and time, waiter, total.
 */
const COLUMNS = "@3xl:grid-cols-[minmax(7rem,1fr)_minmax(13rem,auto)_minmax(0,1.5fr)_3rem_minmax(6.5rem,auto)]";

/**
 * RT (D4.1 list row, D5.1; TABLES-VIEW-2 §4.4): the tables as rows, 64 high, neutral (forty filled rows would drown the list):
 * a 40px tile in the state's fill with its icon, the name, the status as a filled pill (icon and word, no dot) followed by the
 * order's progress track, "8 guests · 56 min", the waiter, the requests and the total at the end. On a phone: name and status
 * on line 1, meta and total on line 2. A filtered-out table is left out of the list (the plan and the grid fade it in place).
 * The row is the tapped element and carries the same marks. The header stays at the top of the canvas that scrolls it (D-28).
 */
export function TableList({ facts, selectedId, formatPrice, onTap, className, style }: { facts: readonly TableFacts[]; selectedId: string | null; formatPrice: (amount: number) => string; onTap: (facts: TableFacts) => void; className?: string; style?: CSSProperties }) {
  const t = useTranslations("restaurant.till.rt");
  const shown = facts.filter((each) => !each.faded);
  const rove = useRoving(shown.map((each) => each.table.id));
  const words = useTableWords(formatPrice);
  // A row's name is the words on it; the table said in full is its description (WCAG 2.5.3: the name holds the visible text).
  const listId = useId();
  return (
    <div role="group" aria-label={t("views.list")} {...rove.containerProps} className={cn("flex w-full shrink-0 flex-col", className)} style={style} data-rt-table-list="">
      <div className={cn("sticky top-0 z-10 hidden items-center gap-x-3 border-b border-border bg-popover px-4 py-2 text-caption font-medium text-ink-3 @3xl:grid", COLUMNS)} aria-hidden>
        <span>{t("list.table")}</span>
        <span>{t("list.status")}</span>
        <span>{t("list.guests")}</span>
        <span>{t("list.waiter")}</span>
        <span className="text-end">{t("list.total")}</span>
      </div>
      {shown.map((each) => {
        const entry = statusOf("table", each.state);
        const Icon = entry.icon;
        const classes = TABLE_STATE_CLASSES[each.state];
        const free = each.state === "free" || each.state === "clearing";
        const selected = selectedId === each.table.id;
        const stage = orderStageOf(each.state, each.tabs);
        return (
          <Button
            key={each.table.id}
            type="button"
            variant={null}
            size={null}
            {...tableMarksOf(each)}
            {...rove.item(each.table.id)}
            aria-describedby={`${listId}-${each.table.id}`}
            aria-pressed={selected}
            onClick={() => onTap(each)}
            className={cn(
              "grid min-h-16 grid-cols-[minmax(0,1fr)_auto] items-center justify-normal gap-x-3 gap-y-0.5 whitespace-normal rounded-none font-normal focus-visible:ring-offset-0 border-b border-border px-4 py-2 text-start outline-none last:border-b-0",
              "transition-colors duration-(--motion-fast) ease-standard hover:bg-subtle active:bg-muted motion-reduce:transition-none",
              "focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring",
              COLUMNS,
              selected ? "bg-subtle ring-2 ring-inset ring-ring" : "",
              each.others ? "opacity-35" : "",
            )}
          >
            {/* Line 1 of a phone row: the name's cell keeps its size (the short name in full, a long one cut after about 11 characters) and the
                status gets what is left, so a wide pill never squeezes the name (QA round 3). On the wide layout the wrapper is gone and the
                two cells are the grid's own. */}
            <span className="col-span-2 flex min-w-0 items-center gap-2 @3xl:contents">
              <span className="flex min-w-0 items-center gap-3">
                <span aria-hidden className={cn("flex size-10 shrink-0 items-center justify-center rounded-xl [&_svg]:size-5", classes.fill, classes.ink)}>
                  <Icon />
                </span>
                <span className="max-w-[11ch] truncate text-base font-bold text-foreground @xl:max-w-[32ch] @3xl:max-w-none @3xl:min-w-0" style={{ minWidth: `${Math.min(each.table.name.length, 4)}ch` }} title={each.table.name}>
                  {each.table.name}
                </span>
              </span>
              {/* On a phone this cell is a container of its own (it takes the room the name leaves), so its pill steps down by the room it has. */}
              <span className="@container flex min-w-7 flex-1 items-center justify-end gap-2 overflow-hidden @3xl:min-w-0 @3xl:flex-none @3xl:justify-start @3xl:overflow-visible @3xl:[container-type:normal]">
                {/* The leading tile carries the state's icon. The pill is the full word; with less room it is the icon and the short word, then
                    the icon alone (the row's description says the state in full). "truncate" is only a safety net for longer translations. */}
                <span className={cn("inline-flex h-7 min-w-0 shrink items-center gap-1 rounded-full px-2.5 text-caption font-semibold @max-[5.5rem]:px-1.5", classes.fill, classes.ink)} data-status={each.state} title={words.stateWord(each.state)}>
                  <Icon aria-hidden className="hidden size-3.5 shrink-0 @max-[13.5rem]:block" />
                  <span className="truncate @max-[13.5rem]:hidden">{words.stateWord(each.state)}</span>
                  <span className="hidden truncate @max-[13.5rem]:inline @max-[5.5rem]:hidden">{t(`list.shortStates.${each.state}`)}</span>
                </span>
                {stage !== null ? <OrderStageTrack stage={stage} state={each.state} size="card" on="card" className="w-20 shrink @max-[10rem]:hidden" /> : null}
                <TableMarks facts={each} className="text-ink-2" />
              </span>
            </span>
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-small text-ink-2">
              {free ? t("common.seats", { count: each.table.seats }) : words.meta(each)}
            </span>
            {/* V8: the waiter as the card's initials avatar, the names in its tooltip (and for a reader). */}
            <span className="hidden min-w-0 @3xl:flex">
              {each.waiters ? (
                <span className="inline-flex shrink-0" title={each.waiters}>
                  <Avatar className="size-7">
                    <AvatarFallback className="bg-muted text-micro text-ink-2" aria-hidden>
                      {initialsOf(each.waiters)}
                    </AvatarFallback>
                  </Avatar>
                  <span className="sr-only" data-table-waiter="">
                    {each.waiters}
                  </span>
                </span>
              ) : null}
            </span>
            {/* Seated with nothing ordered yet: the Total cell stays empty rather than read "0.00" (the panel's Total says it). */}
            <span className="text-end text-body font-semibold tabular-nums text-foreground" {...(hasAmount(each) ? { "data-table-total": "" } : {})}>
              {hasAmount(each) ? formatPrice(each.total) : ""}
            </span>
            <span id={`${listId}-${each.table.id}`} hidden>
              {words.aria(each)}
            </span>
          </Button>
        );
      })}
    </div>
  );
}
