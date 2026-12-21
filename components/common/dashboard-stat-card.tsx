import type { ComponentProps, ReactNode } from "react";
import { ArrowDownRight } from "@/components/icons/i/arrow-down-right";
import { ArrowUpRight } from "@/components/icons/i/arrow-up-right";
import { Maximize2 } from "@/components/icons/i/maximize-2";
import { Minus } from "@/components/icons/i/minus";
import Link from "@/components/language/link";
import { cn } from "@/lib/utils";
import { IconTile, type IconTileTone } from "@/components/common/icon-tile";
import { Skeleton } from "@/components/ui/skeleton";

type DashboardStatTrendDirection = "up" | "down" | "neutral";

export interface DashboardStatTrendConfig {
  value: ReactNode;
  direction?: DashboardStatTrendDirection;
  /** What the change is measured against ("vs yesterday"), shown beside it. */
  label?: string;
  /** Which way is good news: up by default; down for refunds, costs, late orders. */
  good?: "up" | "down";
}

/**
 * What a figure's icon says: a grey tile by default, a status colour only
 * when the figure itself calls for a look (items out, orders late).
 */
export type DashboardTone = "primary" | "success" | "warning" | "danger" | "neutral";

export const DASHBOARD_TONE_CHIP: Record<DashboardTone, string> = {
  primary: "bg-muted text-ink-2",
  success: "bg-status-success-soft text-status-success-ink",
  warning: "bg-status-warning-soft text-status-warning-ink",
  danger: "bg-status-danger-soft text-status-danger-ink",
  neutral: "bg-muted text-ink-2",
};

/** The icon tile a dashboard tone draws: the calm default is the grey tile, a status keeps its family. */
export function dashboardToneToTile(tone: DashboardTone): IconTileTone {
  return tone === "primary" ? "neutral" : tone;
}

interface DashboardStatCardProps extends Omit<ComponentProps<"article">, "children"> {
  label: ReactNode;
  value: ReactNode;
  subLabel?: ReactNode;
  icon?: ReactNode;
  tone?: DashboardTone;
  trend?: DashboardStatTrendConfig;
  /** The whole card opens this screen. */
  href?: string;
  /** The smaller tile for how things stand now, under the period's figures. */
  compact?: boolean;
  /** When true, the label and icon stay visible but the value/sub-label swap to skeletons. */
  loading?: boolean;
}

// The change family the ChangePill uses (DESIGN 4.2), so a card's change and a strip's read the same.
const trendClassNames = {
  good: "bg-change-up-soft text-change-up",
  bad: "bg-change-down-soft text-change-down",
  neutral: "bg-muted text-change-none",
};

const trendIcons = {
  up: ArrowUpRight,
  down: ArrowDownRight,
  neutral: Minus,
};

/**
 * The change against the period before, as a small pill: the arrow shows
 * the direction (never the colour alone), the value is its size, and a
 * screen reader hears the sign. Its comparison is read out beside it. The value
 * arrives already worded, so this keeps the ChangePill's look rather than its number handling.
 */
export function DashboardStatTrend({ value, direction = "neutral", label, good = "up", className }: DashboardStatTrendConfig & { className?: string }) {
  const Icon = trendIcons[direction];
  const tone = direction === "neutral" ? "neutral" : direction === good ? "good" : "bad";
  return (
    // max-w-full: the words after the pill shorten inside a narrow card instead of running out of it.
    <span className={cn("text-caption text-ink-3 inline-flex max-w-full min-w-0 items-center gap-1.5", className)}>
      <span className={cn("inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 font-semibold tabular-nums", trendClassNames[tone])} title={label}>
        <Icon className="size-3.5" aria-hidden />
        {direction === "neutral" ? null : <span className="sr-only">{direction === "up" ? "+" : "−"}</span>}
        {value}
      </span>
      {label ? <span className="truncate">{label}</span> : null}
    </span>
  );
}

/**
 * The small round button at a stat card's top end that opens its screen: 28px on Muted with a 14px expand glyph,
 * the kit's icon button hover (a step darker, Ink on hover) and focus ring. `DASHBOARD_EXPAND_BUTTON` is the look
 * for a real link; `DashboardExpandGlyph` is the same look inside a card that is already a link (hover and focus
 * come from the card's `group`).
 */
export const DASHBOARD_EXPAND_BUTTON =
  "flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-ink-2 transition-colors duration-(--motion-fast) ease-standard hover:bg-border hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft [&_svg]:size-3.5";

export function DashboardExpandGlyph() {
  return (
    <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-ink-2 transition-colors duration-(--motion-fast) ease-standard group-hover:bg-border group-hover:text-foreground group-focus-visible:bg-border group-focus-visible:text-foreground [&_svg]:size-3.5" aria-hidden>
      <Maximize2 className="rtl:-scale-x-100" />
    </span>
  );
}

/**
 * A figure's icon chip. Soft square by default; `solid` is the Overview's round 28px badge on the strong ink
 * (the glyph 16px in its foreground colour, whatever the tone).
 */
export function DashboardIconChip({ tone = "primary", solid = false, className, children }: { tone?: DashboardTone; solid?: boolean; className?: string; children: ReactNode }) {
  if (solid) {
    return (
      <span className={cn("bg-ink-fill text-ink-fill-foreground flex size-7 shrink-0 items-center justify-center rounded-full [&_svg:not([class*='size-'])]:size-4", className)} aria-hidden>
        {children}
      </span>
    );
  }
  return (
    <span className={cn("rounded-control flex size-10 shrink-0 items-center justify-center [&_svg:not([class*='size-'])]:size-5", DASHBOARD_TONE_CHIP[tone], className)} aria-hidden>
      {children}
    </span>
  );
}

const cardSurface = "rounded-card border border-border bg-card text-card-foreground shadow-card";
const linkedSurface = "transition-shadow group-hover:border-border-strong group-hover:shadow-e2 group-focus-visible:border-action";

export function DashboardStatCard({ label, value, subLabel, icon, tone = "primary", trend, href, compact = false, loading = false, className, ...props }: DashboardStatCardProps) {
  const valueTitle = typeof value === "string" || typeof value === "number" ? String(value) : undefined;
  // A 28px round quiet button with an expand glyph (the card is the link, so this is its look, not a second link).
  const opens = href ? <DashboardExpandGlyph /> : null;

  const card = compact ? (
    <article className={cn(cardSurface, "flex h-full items-center gap-3 px-4 py-3", href && linkedSurface, className)} {...props}>
      {icon ? <IconTile icon={icon} tone={dashboardToneToTile(tone)} size="xs" shape="round" variant="solid" /> : null}
      <div className="min-w-0 flex-1">
        <p className="text-caption text-ink-3 truncate font-medium">{label}</p>
        {loading ? (
          <Skeleton className="my-1 h-5 w-24" />
        ) : (
          <p className="text-figure-m text-ink truncate tabular-nums" title={valueTitle}>
            {value}
          </p>
        )}
        {loading ? (
          <Skeleton className="h-3 w-28" />
        ) : subLabel ? (
          <p className="text-caption text-ink-3 truncate" title={typeof subLabel === "string" ? subLabel : undefined}>
            {subLabel}
          </p>
        ) : null}
      </div>
      {opens}
    </article>
  ) : (
    <article className={cn(cardSurface, "flex h-full flex-col p-5", href && linkedSurface, className)} {...props}>
      <div className="flex items-center gap-3">
        {icon ? <IconTile icon={icon} tone={dashboardToneToTile(tone)} size="xs" shape="round" variant="solid" /> : null}
        <p className="text-small text-ink-2 min-w-0 flex-1 truncate font-medium">{label}</p>
        {opens}
      </div>
      {loading ? (
        <>
          <Skeleton className="mt-4 h-7 w-32" />
          <Skeleton className="mt-2 h-3.5 w-24" />
          <Skeleton className="mt-4 h-5 w-28 rounded-full" />
        </>
      ) : (
        <>
          <p className="text-figure-l text-ink mt-4 truncate tabular-nums" title={valueTitle}>
            {value}
          </p>
          {subLabel ? <p className="text-caption text-ink-3 mt-1 truncate">{subLabel}</p> : null}
          {trend ? <DashboardStatTrend {...trend} className="mt-auto pt-3" /> : null}
        </>
      )}
    </article>
  );

  return href ? (
    <Link href={href} className="rounded-card focus-visible:ring-ring-soft group block h-full outline-none focus-visible:ring-[3px]">
      {card}
    </Link>
  ) : (
    card
  );
}

/**
 * Column track counts written out per card count, so a row of N cards fills the
 * full width instead of leaving empty tracks in a fixed six-column grid. The
 * classes are spelled out rather than built from the number because Tailwind
 * only ships the class names it can find in the source. Four cards sit two by
 * two until the wide screen: four abreast beside the sidebar leaves a money
 * figure too little room. Seven or more cards wrap deliberately.
 */
const statsGridColumns: Record<number, string> = {
  1: "grid-cols-1",
  2: "grid-cols-1 sm:grid-cols-2",
  3: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3",
  4: "grid-cols-1 sm:grid-cols-2 xl:grid-cols-4",
  5: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5",
  6: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6",
};

export function statsGridColumnsFor(count: number) {
  return statsGridColumns[count] ?? "grid-cols-1 sm:grid-cols-2 xl:grid-cols-4";
}

function DashboardStatCardSkeleton({ compact = false, className }: { compact?: boolean; className?: string }) {
  return compact ? (
    <div className={cn(cardSurface, "flex items-center gap-3 px-4 py-3", className)}>
      <Skeleton className="size-7 shrink-0 rounded-full" />
      <div className="flex-1 space-y-2">
        <Skeleton className="h-3 w-20" />
        <Skeleton className="h-5 w-24" />
      </div>
    </div>
  ) : (
    <div className={cn(cardSurface, "p-5", className)}>
      <div className="flex items-center gap-3">
        <Skeleton className="size-7 shrink-0 rounded-full" />
        <Skeleton className="h-3.5 w-24" />
      </div>
      <Skeleton className="mt-4 h-7 w-32" />
      <Skeleton className="mt-2 h-3.5 w-24" />
      <Skeleton className="mt-4 h-5 w-28 rounded-full" />
    </div>
  );
}

export function DashboardStatsGridSkeleton({
  items = 6,
  compact = false,
  className,
  cardClassName,
}: {
  items?: number;
  compact?: boolean;
  className?: string;
  cardClassName?: string;
}) {
  return (
    <div className={cn("grid gap-4", statsGridColumnsFor(items), className)}>
      {Array.from({ length: items }).map((_, index) => (
        <DashboardStatCardSkeleton key={`dashboard-stat-skeleton-${index}`} compact={compact} className={cardClassName} />
      ))}
    </div>
  );
}
