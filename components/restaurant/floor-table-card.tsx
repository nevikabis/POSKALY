"use client";

import { useId, type ComponentPropsWithoutRef, type ElementType, type ReactNode } from "react";
import { Ban } from "@/components/icons/i/ban";
import { useTranslations } from "next-intl";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { OrderStageTrack, type OrderStage } from "@/components/restaurant/order-stage-track";
import { TABLE_STATE_CLASSES, statusOf, type TableStateKey } from "@/lib/status-registry";
import { firstFitting } from "@/lib/pos/restaurant/tile-text";
import { chairLayout, glyphContent, TableGlyph, type Chair, type TableGlyphShape } from "@/components/pos/restaurant/table-glyph";
import { cn } from "@/lib/utils";

/**
 * The one table card: the till's floor, Restaurant → Tables and the floor plan editor draw a table with this part
 * (docs/restaurant-till/LAYOUT-FIXES.md, "The shared table card"; docs/restaurant-till/TABLES-VIEW-2.md §4.4).
 *
 * LOOK (TABLES-VIEW-2): the card is filled with its state's own colour (`--table-<state>-fill`, every word and icon in
 * `-ink`, a 2px edge in the solid), radius 24; its chairs stand round it as short pills (`chairSides`), taken ones in the
 * solid, free ones the solid at 35%; the name is 20px bold, the hero figure (the amount, or "Available") 28px bold. The state
 * is its registry icon and its word (no dot: colour is never alone), and the order's progress is the five-step track
 * (`OrderStageTrack`). The chosen card wears a 3px ink ring. A blocked table is hatched with a Ban and its reason; a free
 * table that is booked stays free and says so on its meta line.
 *
 * ANATOMY, `mode="live"` (top to bottom, nothing above 28px):
 *   1. the table name (20px, bold, one line, the full name in `title`) · `flags` at the end (16px icons, the request bell)
 *   2. the hero figure: the amount (tabular, never cut: it steps down to figure-m on a narrow card) when busy; the words "Available",
 *      "Needs clearing" or "No items yet" (a seated table with nothing ordered) in title-2 bold, which fit where a figure would not
 *   3. one meta line (12px): "2 guests · 40h 12m" (busy) or "4 seats" (free), then `marks` (a booking, a block, the section)
 *   4. the order's five-step track, from `stage` (see `orderStageOf`), while there is an order
 *   5. the state's icon and word · the waiter as a 28px initials avatar (names in its tooltip)
 *   The card is at least 10.5rem wide: a 7-digit amount with its currency fits.
 * `mode="editor"`: the same table without live figures: its top by shape and size (round, square, long) with the name and
 * "4 seats", the seat marks round it (`seatMarkLayout`), a 2px `ring-ring` ring when `selected`. Give it `width` and
 * `height` in pixels; it fills the box its parent sizes and draws the seat marks just outside it. Neutral, untouched here.
 *
 * PROPS (all plain; the card reads no data):
 *   mode            "live" | "editor" | "plan"
 *   name, seats     the table's label and seat count
 *   shape           "square" | "round" | "rectangle" (editor and plan; live ignores it)
 *   width, height   editor and plan: the table's footprint in pixels; rotation (degrees) turns it, the words stay upright
 *   state           the till's TableStateKey (free, seated, ordering, served, ready, clearing): picks the fill, ink, edge and icon
 *   statusLabel     the state's word ("Free", "Not sent yet"): colour is never alone
 *   amount          the open orders' total, already formatted ("৳450"); busy tables only; absent on a busy table: "No items yet"
 *   amountSteps     plan only: the same total spelled from the most exact to the shortest ("1,200.00৳", "1,200", "1.2K"): the tile draws the first
 *                   that fits it at 12px or more, so money is never cut by an ellipsis; absent: `amount` alone
 *   guests, minutes guests seated and minutes open (words made here: "2 guests", "1h 05m")
 *   waiter          the waiter(s) as text ("Ada" or "Cyd, Bea"): drawn as one initials avatar, the text in its tooltip
 *   occupiedSeats   seats drawn filled; absent: guests when known, else all of them while busy
 *   stage           0..4, the order's step (`orderStageOf`); absent or null: no track
 *   flags           ReactNode at the name row's end (small icons)
 *   marks           ReactNode at the meta line's end (one line, truncated); inherits the card's ink
 *   selected        the ring; flag "blocked" (hatch) or "reserved" (a free table booked soon: it stays free-coloured)
 *   inactive        dashed, editor; overlapping: a danger edge when the table sits on another one
 *   scale           plan only: how far the plan is scaled down on the screen (1: none). Rows and sizes read the tile as drawn, and the
 *                   text and its inset are held at their rendered size (`heldSize`), so a plan shrunk to fit never shrinks its words
 *   description     live and plan: the table said in full ("Table T2, Not sent yet, 8 guests, 56 min, ৳5,110"), for the screen reader as the button's
 *                   description. The button's name stays its own words (what is on it: the name, the amount, the times), which is what WCAG 2.5.3 asks
 *   component       the root element: "div" by default; pass a link or a button (`Link`, "button", "a") with its own props
 *   other props     go to the root (`data-*` hooks, `aria-*`, `title`, `onClick`, `className`)
 * `mode="plan"` (FLOOR, 26 Nov): the till's floor view, the table as the editor draws it with the live facts on its top (see PlanCard).
 * Hooks: root `data-rt-floor-card="live|editor|plan"` and `data-state`; the amount `data-table-total`; the waiter's text `data-table-waiter`.
 */

export type FloorTableShape = TableGlyphShape;

/** How long a tab has been open, compact: "12m", "1h 05m" (the Tables screen's one spelling of a duration, TABLES-VIEW-2 §4.5). */
export function openFor(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** Where the seat marks of a table of the editor stand round it: exactly `seats` of them, by shape and size. */
export function seatMarkLayout(shape: FloorTableShape, seats: number, width: number, height: number): Chair[] {
  return chairLayout(shape, seats, width, height);
}

/** The strip of seat marks of a live card: `filled` of the first `max` seats occupied, `more` seats beyond the strip. */
export function seatStrip(seats: number, occupied: number, max = 8): { marks: boolean[]; more: number } {
  const count = Math.max(0, Math.trunc(seats));
  const shown = Math.min(count, max);
  const taken = Math.max(0, Math.min(Math.trunc(occupied), count));
  return { marks: Array.from({ length: shown }, (_, index) => index < taken), more: count - shown };
}

/** Up to two letters for a waiter's avatar: the first name's initials ("Ada Lovelace, Bea" gives "AL"). */
export function initialsOf(waiter: string): string {
  const first = (waiter.split(",")[0] ?? "").trim();
  const parts = first.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "";
  const letters = parts.length > 1 ? `${parts[0]![0]}${parts[parts.length - 1]![0]}` : parts[0]!.slice(0, 2);
  return letters.toUpperCase();
}

type RootProps = Omit<ComponentPropsWithoutRef<"div">, "children"> & { href?: string };

export interface FloorTableCardProps extends RootProps {
  mode: "live" | "editor" | "plan";
  name: string;
  seats: number;
  shape?: FloorTableShape;
  width?: number;
  height?: number;
  rotation?: number;
  state?: TableStateKey;
  statusLabel?: string;
  amount?: string;
  guests?: number;
  minutes?: number | null;
  waiter?: string;
  occupiedSeats?: number;
  stage?: OrderStage | null;
  marks?: ReactNode;
  flags?: ReactNode;
  selected?: boolean;
  flag?: "blocked" | "reserved" | null;
  inactive?: boolean;
  overlapping?: boolean;
  /** Editor: the table drawn from changes not saved yet (a dashed ring round it). */
  draft?: boolean;
  /** Live and plan: the table said in full, the root's accessible description (its name is the words on it). */
  description?: string;
  /** Plan: the amount's spellings from the most exact to the shortest; the tile shows the first that fits (`amount` is the first when absent). */
  amountSteps?: readonly string[];
  /** Plan: the factor the plan is drawn at on the screen (1 to 0.5); the card holds its text at a readable size through it. */
  scale?: number;
  component?: ElementType;
}

/**
 * A plan tile is drawn in the plan's own pixels and the whole plan is scaled down to fit its canvas. This is the size, in the
 * plan's pixels, that renders at `rendered` px on the screen (never below the `authored` size the tile is drawn at when whole):
 * text and insets keep their readable size, whatever the plan's scale (D-10: nothing under 12px).
 */
export function heldSize(authored: number, rendered: number, scale: number): number {
  return Math.max(authored, rendered / Math.max(scale, 0.01));
}

/**
 * ui-spec 2.4 (this app's fix to the source: a 12-digit total clipped at the card's edge): the type size of a live card's amount by its
 * length, so a seven to nine digit total with its grouping and currency fits the card's 10.75rem of content. Whole classes, so
 * Tailwind sees each one: up to 9 characters the hero figure (a size smaller on a narrow card), up to 11 title-1, longer title-2.
 */
export function amountSize(amount: string): string {
  if (amount.length <= 9) return "text-figure-l @max-[10.75rem]:text-figure-m";
  if (amount.length <= 11) return "text-title-1 @max-[10.75rem]:text-title-2";
  return "text-title-2";
}

/** The selection ring: 3px in ink (TOUCH, owner 26 Nov: the chosen table stands out on any state colour), offset from the card. */
export const CARD_RING = "ring-[3px] ring-foreground ring-offset-2 ring-offset-background";

export function FloorTableCard(props: FloorTableCardProps) {
  return props.mode === "editor" ? <EditorCard {...props} /> : props.mode === "plan" ? <PlanCard {...props} /> : <LiveCard {...props} />;
}

/** How far a live card's chair marks reach outside its box, in px (`CardChairs`: 8px thick, 5px off the edge). */
export const CHAIR_REACH = 13;

/**
 * The room round a live card the chair marks need (owner, 27 Nov: the marks overlapped the row above and the filter chips):
 * a grid keeps this much between cards and from its edge. Two reaches plus a breath, on the spacing scale.
 */
export const CARD_CLEARANCE = { column: 32, row: 48 } as const;

/** A seat's colours on a table's top in the plan (token variables: taken is the solid, free the solid at 35%). */
export function planChairColors(state: TableStateKey, blocked: boolean): { taken: string; free: string } {
  if (blocked) return { taken: "var(--border-strong)", free: "color-mix(in oklab, var(--border-strong) 35%, transparent)" };
  const solid = `var(--table-${state})`;
  return { taken: solid, free: `color-mix(in oklab, ${solid} 35%, transparent)` };
}

/**
 * TOUCH (owner, 26 Nov): where a live card's chairs stand round it, as short pills: one at each end from 3 seats (both from
 * 4), the rest split over the top and the bottom, at most three a side.
 */
export function chairSides(seats: number): { top: number; bottom: number; start: number; end: number } {
  const count = Math.max(0, Math.trunc(seats));
  const ends = count >= 4 ? 2 : count === 3 ? 1 : 0;
  const rest = count - ends;
  return { top: Math.min(3, Math.ceil(rest / 2)), bottom: Math.min(3, Math.floor(rest / 2)), start: ends >= 1 ? 1 : 0, end: ends >= 2 ? 1 : 0 };
}

function CardChairs({ seats, occupied, state, blocked }: { seats: number; occupied: number; state: TableStateKey; blocked: boolean }) {
  const sides = chairSides(seats);
  const classes = TABLE_STATE_CLASSES[state];
  let index = 0;
  const chair = (className: string, key: string) => {
    const taken = index < occupied;
    index += 1;
    const colour = blocked ? (taken ? "bg-border-strong" : "bg-border") : taken ? classes.solid : classes.chairFree;
    return <span key={key} className={cn("rounded-full", className, colour)} data-seat={taken ? "taken" : "free"} />;
  };
  const row = (count: number, side: "top" | "bottom") =>
    count > 0 ? (
      <span className={cn("absolute inset-x-6 flex justify-center gap-4", side === "top" ? "-top-[13px]" : "-bottom-[13px]")}>
        {Array.from({ length: count }, (_, i) => chair("h-2 w-9", `${side}${i}`))}
      </span>
    ) : null;
  return (
    <span aria-hidden className="pointer-events-none" data-rt-seat-marks={seats}>
      {row(sides.top, "top")}
      {row(sides.bottom, "bottom")}
      {sides.start ? <span className="absolute inset-y-0 -start-[13px] flex items-center">{chair("h-10 w-2", "start")}</span> : null}
      {sides.end ? <span className="absolute inset-y-0 -end-[13px] flex items-center">{chair("h-10 w-2", "end")}</span> : null}
    </span>
  );
}

function LiveCard({
  mode: _mode,
  name,
  seats,
  state = "free",
  statusLabel,
  amount,
  guests,
  minutes,
  waiter,
  occupiedSeats,
  stage,
  marks,
  flags,
  selected,
  flag,
  component: Component = "div",
  className,
  shape: _shape,
  width: _width,
  height: _height,
  rotation: _rotation,
  inactive: _inactive,
  overlapping: _overlapping,
  draft: _draft,
  scale: _scale,
  description,
  ...rest
}: FloorTableCardProps) {
  const t = useTranslations("restaurant.till.rt");
  const descriptionId = useId();
  const blocked = flag === "blocked";
  const classes = TABLE_STATE_CLASSES[state];
  const Icon = blocked ? Ban : statusOf("table", state).icon;
  const free = state === "free" || state === "clearing";
  const taken = free ? 0 : Math.min(seats, occupiedSeats ?? (guests && guests > 0 ? guests : seats));
  const meta = free
    ? [t("common.seats", { count: seats })]
    : [guests && guests > 0 ? t("common.guests", { count: guests }) : null, minutes !== null && minutes !== undefined ? openFor(minutes) : null].filter(Boolean);
  const word = statusLabel ?? "";
  return (
    <Component
      data-rt-floor-card="live"
      data-state={state}
      aria-describedby={description ? descriptionId : undefined}
      {...rest}
      className={cn(
        "group @container relative flex min-h-[9.5rem] min-w-[10.5rem] touch-manipulation flex-col gap-1 rounded-3xl border-2 p-4 text-start font-normal shadow-card outline-none",
        "transition-[box-shadow,transform] duration-(--motion-fast) ease-standard hover:shadow-e2 focus-visible:ring-[3px] focus-visible:ring-ring motion-reduce:transition-none",
        blocked ? "border-border-strong bg-hatch text-foreground" : cn(classes.fill, classes.ink, classes.edge),
        state === "clearing" ? "border-dashed" : "",
        selected ? CARD_RING : "",
        className,
      )}
    >
      <CardChairs seats={seats} occupied={taken} state={state} blocked={blocked} />
      <span className="flex items-center justify-between gap-2">
        <span className="min-w-0 flex-1 truncate text-xl font-bold leading-7 tracking-tight" title={name}>
          {name}
        </span>
        {flags ? <span className="inline-flex shrink-0 items-center gap-1.5 text-caption">{flags}</span> : null}
      </span>
      {free ? null : amount ? (
        // ui-spec 2.4: money is never cut and never ellipsed. The figure steps down a size as it gets longer (and again on a narrow card), the full figure in its title.
        <span className={cn("min-w-0 whitespace-nowrap tabular-nums", amountSize(amount))} title={amount} data-table-total="">
          {amount}
        </span>
      ) : (
        <span className="truncate text-title-2 font-bold">{t("card.noItems")}</span>
      )}
      <span className="flex min-h-5 min-w-0 items-center gap-x-1.5 overflow-hidden whitespace-nowrap text-small">
        {meta.map((part, index) => (
          <span key={index} className="inline-flex shrink-0 items-center gap-1.5">
            {index > 0 ? <span aria-hidden>·</span> : null}
            <span>{part}</span>
          </span>
        ))}
        {marks ? (
          <span className="flex min-w-0 items-center gap-x-2 overflow-hidden text-caption">
            {meta.length > 0 ? <span aria-hidden>·</span> : null}
            {marks}
          </span>
        ) : null}
      </span>
      {stage !== null && stage !== undefined ? <OrderStageTrack stage={stage} state={state} size="card" className="mt-1" /> : null}
      <span className="mt-auto flex items-center justify-between gap-2 pt-1.5">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-caption font-semibold" data-slot="status" data-status={state}>
          <Icon aria-hidden className="size-4 shrink-0" />
          {/* ui-spec 2.4: a free or clearing card has no hero, so the state is said once, here. */}
          <span className="truncate">{word}</span>
        </span>
        {waiter && !free ? (
          <span className="inline-flex shrink-0" title={waiter}>
            <Avatar className="size-7">
              <AvatarFallback className={cn("bg-popover text-micro", classes.ink)} aria-hidden>
                {initialsOf(waiter)}
              </AvatarFallback>
            </Avatar>
            <span className="sr-only" data-table-waiter="">
              {waiter}
            </span>
          </span>
        ) : null}
      </span>
      {description ? (
        <span id={descriptionId} hidden>
          {description}
        </span>
      ) : null}
    </Component>
  );
}

/** FLOOR (owner, 26 Nov): a table on a plan lifts a little on hover, sinks a little when pressed (the parent is the `group`). */
const LIFT = "transition-transform duration-(--motion-fast) ease-standard group-hover:-translate-y-0.5 group-active:translate-y-0 group-active:scale-[0.98] motion-reduce:transform-none motion-reduce:transition-none";
const TOP_LIFT = "shadow-card transition-shadow duration-(--motion-fast) group-hover:shadow-e2 group-active:shadow-card group-focus-visible:ring-[3px] group-focus-visible:ring-ring";

function EditorCard({ name, seats, shape = "square", width = 56, height = 56, rotation = 0, selected, inactive, overlapping, draft, className }: FloorTableCardProps) {
  const t = useTranslations("restaurant.till.rt");
  const tall = height >= 36;
  return (
    <TableGlyph
      shape={shape}
      seats={seats}
      width={width}
      height={height}
      rotation={rotation}
      className={cn(LIFT, inactive ? "opacity-60" : "", className)}
      tone={inactive ? "border-dashed border-border-strong bg-card" : "border-border bg-card"}
      topClassName={cn(
        TOP_LIFT,
        overlapping ? "border-status-danger" : "",
        selected ? "ring-2 ring-ring ring-offset-2 ring-offset-background" : "",
        // FLOOR: changes not saved yet: a dashed ring outside the selection ring.
        draft ? "outline-2 outline-offset-[6px] outline-action-ink outline-dashed" : "",
      )}
    >
      <span data-rt-floor-card="editor" data-draft={draft ? "" : undefined} className="flex max-w-full flex-col items-center gap-0.5">
        <span className={cn("max-w-full truncate font-semibold leading-none text-foreground", tall ? "text-body" : "text-caption")}>{name}</span>
        {tall ? <span className="max-w-full truncate text-micro leading-none text-ink-3">{t("common.seats", { count: seats })}</span> : null}
      </span>
    </TableGlyph>
  );
}

/**
 * FLOOR (owner, 26 Nov: "the table view in POS is not showing the designed table/chairs, only a box"): `mode="plan"`, the till's
 * floor view. The table drawn as the editor draws it (its shape, size and turn; `width`/`height` in px), its chairs round it,
 * the taken ones in the state's solid and the free ones the solid at 35%, and the live facts upright on the top, in the
 * state's ink on its fill (TABLES-VIEW-2 §4.4). The state's icon stands before the name, so a tile too small for the word still
 * has a shape cue. Rows appear as the top's content height allows: icon, name and amount; from 54px the progress track; from
 * 76 the meta line; from 96 the marks (a booking, a block). A blocked table is hatched. `flags` (the request badge and the
 * small marks) sit on the table's top-right corner. The root is the table's footprint; give it `component="button"`.
 */
function PlanCard({
  mode: _mode,
  name,
  seats,
  shape = "square",
  width = 112,
  height = 112,
  rotation = 0,
  state = "free",
  statusLabel,
  amount,
  amountSteps,
  guests,
  minutes,
  waiter,
  occupiedSeats,
  stage,
  marks,
  flags,
  selected,
  flag,
  inactive: _inactive,
  overlapping: _overlapping,
  draft: _draft,
  scale = 1,
  description,
  component: Component = "div",
  className,
  ...rest
}: FloorTableCardProps) {
  const t = useTranslations("restaurant.till.rt");
  const descriptionId = useId();
  const blocked = flag === "blocked";
  const classes = TABLE_STATE_CLASSES[state];
  const Icon = blocked ? Ban : statusOf("table", state).icon;
  const free = state === "free" || state === "clearing";
  const taken = free ? 0 : Math.min(seats, occupiedSeats ?? (guests && guests > 0 ? guests : seats));
  const box = glyphContent(shape, width, height, rotation);
  // The rows the top holds are those of the tile as the person sees it: a tile drawn at 112px but shown at 56 has room for two.
  const shown = box.height * scale;
  const showTrack = shown >= 54 && stage !== null && stage !== undefined;
  const showMeta = shown >= 76;
  const showMarks = shown >= 96;
  // Held at a readable size on the screen (name 14, amount 14 or 12 on a tile too narrow for it, the small lines 12).
  const nameSize = heldSize(16, 14, scale);
  // The row that carries the money or the state's word: what fits the tile's width (less its inset) at its size is drawn, never cut (DC-3, DC-9, QA round 2).
  const room = box.width * scale - 2 * 6;
  const preferred = box.width * scale >= 72 ? 14 : 12;
  const spellings = amountSteps && amountSteps.length > 0 ? amountSteps : amount ? [amount] : [];
  const fitted = (candidates: readonly string[]) => {
    for (const rendered of preferred > 12 ? [preferred, 12] : [12]) {
      const text = firstFitting(candidates, heldSize(15, rendered, scale) * scale, room);
      if (text !== null) return { text, size: heldSize(15, rendered, scale) };
    }
    return null;
  };
  const smallSize = heldSize(12, 12, scale);
  const iconSize = heldSize(14, 14, scale);
  const meta = free
    ? t("common.seats", { count: seats })
    : [guests && guests > 0 ? t("common.guests", { count: guests }) : null, minutes !== null && minutes !== undefined ? openFor(minutes) : null].filter(Boolean).join(" · ");
  const edge = blocked ? "border-border-strong bg-hatch" : cn(classes.edge, classes.fill);
  // Free tables say their state ("Free"), tables to clear the short "Clearing", an order with no items "No items"; a word that does not fit stays for the screen reader.
  const stateWord = state === "free" ? (statusLabel ?? t("card.available")) : t("card.clearingShort");
  const row = free ? fitted([stateWord]) : spellings.length > 0 ? fitted(spellings) : fitted([t("card.noItemsShort")]);
  const rowText = row?.text ?? (free ? stateWord : spellings[spellings.length - 1] ?? t("card.noItemsShort"));
  const rowSize = row?.size ?? heldSize(15, 12, scale);
  return (
    <Component data-rt-floor-card="plan" data-state={state} aria-describedby={description ? descriptionId : undefined} {...rest} className={cn("group absolute block touch-manipulation select-none p-0 text-center font-normal outline-none", className)}>
      <TableGlyph
        shape={shape}
        seats={seats}
        width={width}
        height={height}
        rotation={rotation}
        occupied={taken}
        chairColors={planChairColors(state, blocked)}
        className={LIFT}
        tone={cn("border-2", edge, state === "clearing" ? "border-dashed" : "")}
        topClassName={cn(TOP_LIFT, selected ? CARD_RING : "")}
      >
        <span className={cn("flex w-full min-w-0 flex-col items-center gap-0.5", blocked ? "text-foreground" : classes.ink)} style={{ paddingInline: heldSize(0, 6, scale) }}>
          <span className="inline-flex max-w-full items-center justify-center gap-1.5">
            <Icon aria-hidden className="shrink-0" style={{ width: iconSize, height: iconSize }} data-slot="status" data-status={state} />
            <span className="min-w-0 truncate font-bold leading-tight" style={{ fontSize: nameSize }} title={name}>
              {name}
            </span>
          </span>
          {free || spellings.length === 0 ? (
            <span className={cn("whitespace-nowrap font-bold leading-tight", row ? "" : "sr-only")} style={{ fontSize: rowSize }} data-table-word="">{rowText}</span>
          ) : (
            <span className={cn("whitespace-nowrap font-bold leading-tight tabular-nums", row ? "" : "overflow-visible")} style={{ fontSize: rowSize }} data-table-total="" title={spellings[0]}>
              {rowText}
            </span>
          )}
          {showTrack ? <OrderStageTrack stage={stage!} state={state} size="tile" className="my-0.5" /> : null}
          {showMeta && meta ? <span className="max-w-full truncate font-normal leading-tight" style={{ fontSize: smallSize }}>{meta}</span> : null}
          {marks ? <span className={cn("flex max-w-full items-center justify-center gap-1 overflow-hidden leading-tight", showMarks ? "" : "sr-only")} style={{ fontSize: smallSize }}>{marks}</span> : null}
          {waiter && !free ? (
            <span className="sr-only" data-table-waiter="">
              {waiter}
            </span>
          ) : null}
        </span>
      </TableGlyph>
      {flags ? <span className="absolute -end-2 -top-2 z-10 inline-flex items-center gap-1 rounded-full bg-popover px-1 py-0.5 text-caption shadow-card">{flags}</span> : null}
      {description ? (
        <span id={descriptionId} hidden>
          {description}
        </span>
      ) : null}
    </Component>
  );
}
