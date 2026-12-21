import { Fragment, type ReactNode } from "react";
import type { LucideIcon } from "@/components/icons/types";
import { ArrowUpRight } from "@/components/icons/i/arrow-up-right";
import { Maximize2 } from "@/components/icons/i/maximize-2";
import { Minus } from "@/components/icons/i/minus";
import { TrendingDown } from "@/components/icons/i/trending-down";
import { TrendingUp } from "@/components/icons/i/trending-up";
import Link from "@/components/language/link";
import { DASHBOARD_EXPAND_BUTTON } from "@/components/common/dashboard-stat-card";
import { IconTile } from "@/components/common/icon-tile";
import { PageHeader } from "@/components/common/page-header";
import { cn } from "@/lib/utils";

/**
 * The Overview's hero as presentational parts (the console in the web's look, W1-T4; recomposed at the owner's word on
 * 26 Nov, HERO): the light hero card with its page header, then one row of three blocks: the dark grey figure card with
 * its money and change, a grid of up to six equal stat tiles, two a row (the stat cards' round badge and round expand button) and the
 * quick-action tiles stacked. Words, links and figures come in as props (already formatted, already permitted); nothing
 * here reads data, permissions or the language.
 *
 * The row (`HeroRow`, `HeroFigureGrid`, `HeroActionTiles`) follows the room the hero has (a container query, so a
 * console with its sidebar open gets the narrower layout): from 60rem (a 1280 screen beside the web's rail) the figures
 * take 9 of 12 columns (the card 5, at most 32.5rem, the tiles 4) and the actions 3, all three the same height; from
 * 40rem (a 1024 screen) the card and the tiles share the first row half and half and the actions are one row of three
 * under them; below that everything stacks, the tiles two a row and the actions three a row.
 */

/**
 * The hero's quiet fill for its other actions: the subtle surface with a hairline. The hero is a light card (the owner,
 * 24 Nov: the green band read heavy), so nothing in it is frosted over a colour.
 */
export const FROST = "border border-border bg-subtle";

/** The quick-action tiles' columns in a narrower hero by how many show (index = count); from 60rem they stack. */
export const ACTION_COLUMNS = ["grid-cols-1", "grid-cols-1", "grid-cols-2", "grid-cols-3"] as const;

/**
 * The figure card's fill (the owner, 26 Nov: "make the card dark grey"): the strong neutral with white words in the
 * light theme, a raised neutral with light words in the dark one (never white there), and no brand colour. The shop's
 * look still sets `--hero-deep` and `--hero-glow` on the hero (lib/look); the card no longer reads them.
 */
export const HERO_CARD_FILL = "bg-ink-fill text-white dark:bg-muted";

/** The figure card and the stat tiles: stacked, half and half from 40rem, then the card 5 of 9 columns (at most 32.5rem) from 60rem. */
export const HERO_FIGURE_COLUMNS = "@[40rem]/hero:grid-cols-2 @[60rem]/hero:grid-cols-[minmax(0,min(55.5%,32.5rem))_minmax(0,1fr)]";

/**
 * The Overview's hero (Q10, made minimal on 24 Nov at the owner's word): a light card like the others, a little
 * flat, its words in ink; the shop's colour stays only in the lead quick action (the
 * accent) and the store's green dot. The page header sits in its top row (the greeting as the page's one heading,
 * the business day under it, the store's state, the branch and the period at the end); the figures and the quick
 * actions follow as `children` (in a `HeroRow`). A shop whose phone shows a picture hero gets it here under a light
 * veil (lib/look/app-look-css.ts).
 */
export function OverviewHero({ label, greeting, date, controls, children }: { label: string; greeting: ReactNode; date: ReactNode; controls: ReactNode; children: ReactNode }) {
  return (
    <section
      aria-label={label}
      className="rounded-panel border-border bg-card text-ink shadow-e1 relative isolate overflow-hidden border px-4 py-5 sm:px-6 sm:py-6 lg:px-8 lg:py-7 office:rounded-none office:border-0 office:bg-transparent office:p-0 office:shadow-none office:overflow-visible"
      data-testid="dashboard-hero"
      // The shop's look (lib/look/app-look-css.ts) may put its picture behind it, under a light veil.
      data-slot="overview-hero"
    >
      <PageHeader
        title={<span className="text-ink">{greeting}</span>}
        description={<span className="text-ink-3">{date}</span>}
        actions={<div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:w-full sm:justify-end">{controls}</div>}
      />
      {children}
    </section>
  );
}

/**
 * The hero's row under its header: the figures (a `HeroFigureGrid`) and the quick actions (`HeroActionTiles`). One row
 * once the hero has 60rem, the figures 9 of 12 columns and the actions 3, every block the row's height; stacked below
 * that. It is the container the hero's parts measure (`/hero`).
 */
export function HeroRow({ children }: { children: ReactNode }) {
  return (
    <div className="@container/hero mt-6 min-w-0 office:mt-4">
      <div className="grid grid-cols-1 gap-3 @[60rem]/hero:grid-cols-[minmax(0,3fr)_minmax(0,1fr)] office:@[60rem]/hero:grid-cols-[minmax(0,1fr)_13.75rem]">{children}</div>
    </div>
  );
}

/**
 * The figure in the hero: the amount in Figure XL, its currency smaller beside it, wherever the currency writes it.
 * The caller splits the formatted amount around the currency symbol (`head` before it, `tail` after it, `symbol` empty
 * where the currency has none); `text` is the whole amount, for the tooltip.
 */
export function HeroMoney({ text, head, symbol, tail, inverse = false }: { text: string; head: string; symbol: string; tail: string; inverse?: boolean }) {
  return (
    <p className={cn("flex min-w-0 items-baseline gap-0.5", inverse ? "text-white" : "text-ink")} title={text} data-testid="dashboard-hero-sales">
      {head ? <span className="text-figure-l sm:text-figure-xl office:text-figure-l truncate tabular-nums">{head}</span> : null}
      {/* The glyph is as large as the digits (W2A-1: it read as a stray mark at half size); only its colour is quieter. */}
      {symbol ? <span className={cn("text-figure-l sm:text-figure-xl office:text-figure-l shrink-0", inverse ? "text-white/60" : "text-ink-3")}>{symbol}</span> : null}
      {tail ? <span className="text-figure-l sm:text-figure-xl office:text-figure-l truncate tabular-nums">{tail}</span> : null}
    </p>
  );
}

/**
 * The change against the comparison window on the dark card: the size as a pill in the change family (green up, red
 * down, a quiet grey level), then what it is measured against in quiet white. `signed` is true where the size is a real
 * percentage (a screen reader then hears the sign); `size` is the size in words ("8.2%"). Without a percentage (nothing
 * before to compare with) the pill is the quiet grey with no arrow, `size` is a dash and `unsigned` says why to a
 * screen reader.
 */
export function HeroChange({ direction, size, signed, vs, unsigned }: { direction: "up" | "down" | "neutral"; size: string; signed: boolean; vs: string; unsigned?: string }) {
  // No size: a change too big to mean anything (a day against a near-empty one) is not drawn, the comparison alone is.
  if (!size) return vs ? <p className="text-caption min-w-0 truncate text-white/70" data-testid="dashboard-hero-change">{vs}</p> : null;
  const Icon = direction === "up" ? TrendingUp : direction === "down" ? TrendingDown : Minus;
  const shade = signed ? direction : "neutral";
  return (
    <p className="text-caption inline-flex max-w-full min-w-0 items-center gap-2" data-testid="dashboard-hero-change">
      <span
        className={cn(
          "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-semibold",
          shade === "up" ? "bg-change-up-soft text-change-up" : shade === "down" ? "bg-change-down-soft text-change-down" : "bg-white/10 text-white/80",
        )}
      >
        {signed ? <Icon className="size-3.5 shrink-0" aria-hidden /> : null}
        {direction === "neutral" || !signed ? null : <span className="sr-only">{direction === "up" ? "+" : "−"}</span>}
        <span className="tabular-nums" aria-hidden={signed ? undefined : true}>
          {size}
        </span>
        {!signed && unsigned ? <span className="sr-only">{unsigned}</span> : null}
      </span>
      {vs ? <span className="truncate text-white/70">{vs}</span> : null}
    </p>
  );
}

/** The hero's figures: the figure card and the stat tiles side by side from 40rem when both are there (`split`). */
export function HeroFigureGrid({ split, children }: { split: boolean; children: ReactNode }) {
  return (
    <div className={cn("grid min-w-0 gap-3", split ? cn(HERO_FIGURE_COLUMNS, "office:@[60rem]/hero:grid-cols-[20rem_minmax(0,1fr)]") : "")} data-testid="dashboard-hero-figures">
      {children}
    </div>
  );
}

/**
 * The period's one figure on the dark grey card (flat, no brand colour): the label
 * and the period, the round white arrow to the report (left out without `report`), the money (`money`, a `HeroMoney`)
 * and the change (`change`, a `HeroChange`, or nothing).
 */
export function HeroFigureCard({
  label,
  periodLabel,
  report,
  money,
  change,
}: {
  label: string;
  periodLabel: ReactNode;
  report?: { href: string; label: string };
  money: ReactNode;
  change?: ReactNode;
}) {
  return (
    <div
      className={cn(HERO_CARD_FILL, "rounded-card shadow-e2 relative isolate flex h-full min-w-0 flex-col justify-between gap-4 overflow-hidden px-5 py-5 sm:px-6 office:px-5 office:py-4 office:shadow-none")}
      data-slot="hero-figure-card"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-micro tracking-[0.04em] text-white/65 uppercase office:text-title-3 office:tracking-normal office:text-white office:normal-case">{label}</p>
          <p className="text-small mt-0.5 font-medium text-white/90 office:text-white/70">{periodLabel}</p>
        </div>
        {report ? (
          <Link
            href={report.href}
            aria-label={report.label}
            className="text-ink dark:text-card shadow-e1 flex size-9 shrink-0 items-center justify-center rounded-full bg-white transition-transform hover:scale-105 focus-visible:ring-[3px] focus-visible:ring-white/50 focus-visible:outline-none"
            data-testid="dashboard-hero-report"
          >
            <ArrowUpRight className="size-4 rtl:-scale-x-100" aria-hidden />
          </Link>
        ) : null}
      </div>
      <div className="min-w-0">
        {money}
        {change ? <div className="mt-3 min-w-0">{change}</div> : null}
      </div>
    </div>
  );
}

/** One stat tile's facts: `key` makes `dashboard-hero-<key>`; `href` and `open` (its name for a screen reader) give it the round button. */
export interface HeroStatCell {
  key: string;
  label: string;
  value: string;
  sub?: string;
  icon?: ReactNode;
  href?: string;
  open?: string;
}

/** The width of one digit or comma of a figure at 600 weight, in em, rounded up: what a word needs to be one line at the figure's size. */
const FIGURE_ADVANCE = 0.62;

/** A word up to this many characters fits the narrowest tile at the figure's own size ("3,695.65"), so its tile keeps the size without asking. */
const FITS_ANYWHERE = 8;

/**
 * The size a tile's figure is drawn in: its own (Figure M) while its longest word fits the tile, smaller by exactly what it takes
 * to fit when it does not ("1,234,567,890.50" in a narrow tile), and no smaller than 14px. The tile's own width decides, so a tile
 * that has room never shrinks. Undefined for a figure that always fits. The cell holding it is a container (`@container/figure`).
 */
export function heroFigureSize(value: string): string | undefined {
  const longest = Math.max(...value.split(/\s+/).map((word) => word.length));
  if (longest <= FITS_ANYWHERE) return undefined;
  return `max(0.875rem, min(var(--text-figure-m), calc(100cqi / ${(longest * FIGURE_ADVANCE).toFixed(2)})))`;
}

/** An amount whose number and currency are each never cut (POS-103, POS-107): where both do not fit, the currency goes to the next line. */
function WholeWords({ text }: { text: string }) {
  return text.split(/\s+/).map((word, index) => (
    <Fragment key={index}>
      {index ? " " : null}
      <span className="whitespace-nowrap">{word}</span>
    </Fragment>
  ));
}

/**
 * The stat tiles beside the figure card (up to six), two a row (three a row, two rows, once the hero is 80rem wide and
 * there are five or six), all one size: each on the card surface with a hairline, the round solid badge and the label
 * at the top start, the 28px round expand button at the top end (only when the tile opens something; the whole tile is
 * then its target), the figure in Figure M and one quiet line under it. A short last row's tile takes the whole row,
 * so the grid closes up.
 */
export function HeroStrip({ cells }: { cells: HeroStatCell[] }) {
  return (
    <dl
      className={cn(
        // The back office (POS-106, SE12): the figures are one frame split by hairlines, three a row; loose cards elsewhere.
        "grid min-w-0 auto-rows-fr grid-cols-2 gap-3 [&>*:last-child:nth-child(odd)]:col-span-2 office:gap-px office:overflow-hidden office:rounded-card office:border office:border-border-strong office:bg-border",
        cells.length > 4 && "@[80rem]/hero:grid-cols-3 @[80rem]/hero:[&>*:last-child:nth-child(3n+2)]:col-span-2 office:@[60rem]/hero:grid-cols-3",
      )}
      data-testid="dashboard-hero-strip"
    >
      {cells.map((cell) => (
        <div
          key={cell.key}
          className={cn(
            "rounded-card border-border bg-card text-card-foreground shadow-card relative flex min-w-0 flex-col border p-4 office:justify-center office:rounded-none office:border-0 office:px-4 office:py-3",
            cell.href && "hover:border-border-strong transition-colors office:hover:bg-subtle",
          )}
          data-testid={`dashboard-hero-${cell.key}`}
        >
          <dt className="flex min-w-0 items-center gap-2.5">
            {cell.icon ? <IconTile icon={cell.icon} size="xs" shape="round" variant="solid" /> : null}
            <span className="text-small text-ink-2 min-w-0 flex-1 font-medium break-words" title={cell.label}>
              {cell.label}
            </span>
            {cell.href ? (
              <Link
                href={cell.href}
                aria-label={cell.open ?? cell.label}
                title={cell.open ?? cell.label}
                className={cn(DASHBOARD_EXPAND_BUTTON, "after:rounded-card after:absolute after:inset-0 office:size-5 office:bg-transparent office:text-ink-3")}
              >
                <Maximize2 className="rtl:-scale-x-100" aria-hidden />
              </Link>
            ) : null}
          </dt>
          <dd className="@container/figure text-figure-m text-ink mt-3 tabular-nums office:mt-1 office:font-bold" title={cell.value}>
            <span className="block" style={{ fontSize: heroFigureSize(cell.value) }}>
              <WholeWords text={cell.value} />
            </span>
          </dd>
          <dd className="text-caption text-ink-3 mt-0.5 min-h-4 break-words" title={cell.sub}>
            {cell.sub}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The hero's quick-action tiles (the phone's QuickAction tiles), all one size: a row of up to three in a narrower hero,
 * the icon over the label; stacked in their column from 60rem, the icon before the label, together the row's height.
 * The first is the shop's accent (the one colour the hero keeps); the others are the quiet fill. The caller passes only
 * the actions the viewer may open; none, nothing drawn.
 */
export function HeroActionTiles({ label, actions }: { label: string; actions: Array<{ key: string; href: string; icon: LucideIcon; label: string }> }) {
  if (actions.length === 0) return null;
  return (
    <nav aria-label={label} className={cn("grid auto-rows-fr gap-3 @[60rem]/hero:grid-cols-1", ACTION_COLUMNS[actions.length])} data-testid="dashboard-hero-actions">
      {actions.map(({ key, href, icon: Icon, label: text }, index) => (
        <Link
          key={key}
          href={href}
          data-testid={`dashboard-hero-${key}`}
          className={cn(
            "rounded-card focus-visible:ring-ring/50 flex min-h-20 min-w-0 flex-col items-center justify-center gap-2 px-3 py-3 text-center transition-colors focus-visible:ring-[3px] focus-visible:outline-none",
            "office:min-h-18 office:@[60rem]/hero:min-h-16 @[60rem]/hero:min-h-0 @[60rem]/hero:flex-row @[60rem]/hero:justify-start @[60rem]/hero:gap-4 @[60rem]/hero:px-5 @[60rem]/hero:text-start",
            // The lead tile wears the shop's accent; the others are the quiet fill.
            index === 0 ? "bg-action text-action-foreground shadow-e1 hover:bg-action-hover" : cn(FROST, "text-ink hover:bg-muted office:border-border-strong office:bg-card office:hover:bg-subtle"),
          )}
        >
          {/* Owner, 2026-11-27: the icons and labels read too small; 24px icons and Title 3 labels. */}
          <Icon className="size-6 shrink-0" aria-hidden />
          <span className="text-title-3 line-clamp-2">{text}</span>
        </Link>
      ))}
    </nav>
  );
}
