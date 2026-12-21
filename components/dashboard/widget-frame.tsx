import type { ReactNode } from "react";
import { ArrowRight } from "@/components/icons/i/arrow-right";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { Inbox } from "@/components/icons/i/inbox";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import Link from "@/components/language/link";
import { IconTile } from "@/components/common/icon-tile";
import { dashboardToneToTile, type DashboardTone } from "@/components/common/dashboard-stat-card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * The frame every dashboard widget shares (role dashboards R2–R5, the
 * dashboard redesign of 2026-10-18; web glow-up DESIGN 4.4): one card surface,
 * a 44px header with its icon tile, title, line of context and a "See all →"
 * link, a 20px body, an optional footer on Subtle, rows of "this many wait —
 * open it", and the empty, all-clear and loading looks. No JavaScript of its
 * own, so the server widgets and the till's client list draw the same thing.
 */

/** The card surface: the kit card's hairline, radius and soft shadow (padding is the caller's). */
export const PANEL = "rounded-panel border border-border bg-card text-card-foreground shadow-e1 office:rounded-card office:border-border-strong office:shadow-none";

/**
 * The overview's text and fill steps, as the theme's tokens: the titles' and
 * the lines' inks, the rows' ink, the grey of the icon discs and the product
 * tiles, and the faint rule between rows.
 */
export const INK = {
  title: "text-ink",
  subtitle: "text-ink-3",
  body: "text-ink",
  head: "text-ink-3",
  disc: "bg-muted",
  tile: "bg-subtle",
  rule: "border-border",
} as const;

/**
 * The product tables as grid rows (role="table"): a row under a hairline, the
 * first column pulled in line with the card's edge (the rule runs under the
 * picture too). The flexible columns give the names room on a smaller screen.
 */
export const PRODUCT_TABLE = "-ms-2";
export const PRODUCT_HEAD = "grid h-5 items-center text-small font-semibold";
export const PRODUCT_ROW = "grid items-center border-b py-2.5 text-body last:border-b-0";

/** The links to a full screen ("See all →"): the action ink, whatever the brand's colour. */
export const VIEW_LINK =
  "inline-flex shrink-0 items-center gap-1 rounded-control text-small font-medium text-action-ink hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft";

/** A link to a full screen, its arrow after the words. */
export function ViewLink({ href, children, className }: { href: string; children: string; className?: string }) {
  return (
    <Link href={href} className={cn(VIEW_LINK, className)}>
      {children}
      <ArrowRight className="size-3.5 shrink-0 rtl:-scale-x-100" aria-hidden />
    </Link>
  );
}

/** The only glyph colours a header icon may take: a status that says how the widget stands. Every other colour is grey. */
const STATUS_INK = /^text-status-(?:success|warning|danger)-ink$/;

/**
 * The icon a widget's title leads with on the overview: a grey tile (a decorative header icon is never brand or category
 * coloured), the glyph grey too unless `accent` is a success, warning or danger ink (a text colour class), which says how
 * the widget stands. `round` draws the 32px circle of the Overview's section headers.
 */
export function AccentChip({ accent, round = false, className, children }: { accent: string; round?: boolean; className?: string; children: ReactNode }) {
  const ink = accent.split(/\s+/).find((name) => STATUS_INK.test(name)) ?? "text-ink-2";
  return (
    <span className={cn("flex size-8 shrink-0 items-center justify-center [&_svg]:size-4", round ? "rounded-full" : "rounded-tile", INK.disc, ink, className)} aria-hidden>
      {children}
    </span>
  );
}

export function WidgetFrame({
  testId,
  title,
  subtitle,
  link,
  icon,
  tone = "primary",
  accent,
  aside,
  footer,
  className,
  subtitleClassName,
  children,
}: {
  testId?: string;
  title: ReactNode;
  subtitle?: ReactNode;
  /** The overview's line of context where a card of the design sets it a little apart. */
  subtitleClassName?: string;
  /** The full screen; `className` gives the overview's link a colour of its own. */
  link?: { href: string; label: string; className?: string };
  icon?: ReactNode;
  tone?: DashboardTone;
  /** The overview's look: the icon on a quiet tile in this colour (a text colour class) instead of the tone's tile. */
  accent?: string;
  /** Beside the title, before the link: a total, a badge. */
  aside?: ReactNode;
  /** Under the body, on Subtle: the period, a change, a "See details →". */
  footer?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn(PANEL, "flex flex-col gap-4 py-5 office:pt-0 office:pb-4", footer && "pb-0 office:pb-0", className)} data-testid={testId}>
      <header data-head-band="" className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 px-5 office:min-h-14 office:rounded-t-card office:border-b office:border-border office:bg-subtle office:px-4 office:py-2">
        {icon ? (
          accent !== undefined ? (
            <AccentChip accent={accent} round>
              {icon}
            </AccentChip>
          ) : (
            <IconTile icon={icon} tone={dashboardToneToTile(tone)} size="sm" shape="round" />
          )
        ) : null}
        <div className="min-w-0 grow basis-40">
          <h2 className={cn("text-title-3 truncate", INK.title)}>{title}</h2>
          {subtitle ? <p className={cn("text-small truncate", INK.subtitle, subtitleClassName)}>{subtitle}</p> : null}
        </div>
        {aside}
        {link ? (
          <ViewLink href={link.href} className={link.className}>
            {link.label}
          </ViewLink>
        ) : null}
      </header>
      <div className="min-w-0 flex-1 px-5 office:px-4">{children}</div>
      {footer ? (
        <footer className="bg-subtle border-border text-small text-ink-2 rounded-b-card flex items-center gap-2 border-t px-5 py-3">{footer}</footer>
      ) : null}
    </section>
  );
}

/** A widget's own table head on the overview: small, grey, the figures' columns to the end. */
export const TABLE_HEAD = "pb-3 text-caption font-medium uppercase tracking-wider text-ink-3";

/**
 * A short status as a pill: 24px tall, its dot in the round end, then the
 * words; green for paid, blue for done, amber for part, red for nothing or
 * gone. Its colours are the status families', so a pill and a badge agree.
 */
export type PillTone = "good" | "info" | "warning" | "bad" | "neutral";

const PILL_TONE: Record<PillTone, { pill: string; dot: string }> = {
  good: { pill: "bg-status-success-soft text-status-success-ink", dot: "bg-status-success" },
  info: { pill: "bg-status-info-soft text-status-info-ink", dot: "bg-status-info" },
  warning: { pill: "bg-status-warning-soft text-status-warning-ink", dot: "bg-status-warning" },
  bad: { pill: "bg-status-danger-soft text-status-danger-ink", dot: "bg-status-danger" },
  neutral: { pill: "bg-status-neutral-soft text-status-neutral-ink", dot: "bg-status-neutral" },
};

export function StatusPill({ tone, dot, className, children }: { tone: PillTone; dot?: boolean; className?: string; children: ReactNode }) {
  return (
    <span className={cn("text-small inline-flex h-6 items-center gap-1 rounded-full pe-2.5 font-medium whitespace-nowrap", dot ? "ps-2" : "ps-2.5", PILL_TONE[tone].pill, className)}>
      {dot ? <span className={cn("size-2 shrink-0 rounded-full", PILL_TONE[tone].dot)} aria-hidden /> : null}
      {children}
    </span>
  );
}

export function WidgetList({ children, className }: { children: ReactNode; className?: string }) {
  return <ul className={cn("divide-y divide-border", className)}>{children}</ul>;
}

/** One list entry's spacing, for rows a widget lays out itself. */
export const ROW = "flex items-center gap-3 py-3 first:pt-0 last:pb-0";

/** A row of work waiting: what it is, and the way to it. */
export function WidgetRow({ testId, text, href, action, tone }: { testId?: string; text: string; href?: string; action?: string; tone?: "warning" }) {
  const Icon = tone === "warning" ? TriangleAlert : CircleAlert;
  return (
    <li className={ROW} data-testid={testId}>
      <IconTile icon={<Icon />} tone={tone === "warning" ? "warning" : "neutral"} size="sm" />
      <p className="text-small text-ink min-w-0 flex-1">{text}</p>
      {href && action ? <RowAction href={href}>{action}</RowAction> : null}
    </li>
  );
}

/** The small "Open ›" at a row's end. */
export function RowAction({ href, children }: { href: string; children: string }) {
  return (
    <Link
      href={href}
      className="rounded-control border-border-strong bg-card text-caption text-ink-2 shadow-e1 hover:border-action hover:text-action-ink focus-visible:ring-ring-soft inline-flex h-7 shrink-0 items-center gap-0.5 border pe-1.5 ps-2.5 font-medium focus-visible:outline-none focus-visible:ring-[3px]"
    >
      {children}
      <ChevronRight className="text-ink-3 size-3.5 rtl:-scale-x-100" aria-hidden />
    </Link>
  );
}

/** A label and its figure, for the money widgets' short statements. */
export function WidgetFigure({ label, value, strong, tone }: { label: string; value: string; strong?: boolean; tone?: "good" | "bad" }) {
  return (
    <div className={cn("text-small flex items-baseline justify-between gap-3 py-1.5", strong && "border-border mt-1 border-t pt-2.5 font-semibold")}>
      <span className={cn("min-w-0", strong ? "text-ink" : "text-ink-3")}>{label}</span>
      <span className={cn("shrink-0 tabular-nums", tone === "good" ? "text-status-success-ink" : tone === "bad" ? "text-status-danger-ink" : "text-ink")}>{value}</span>
    </div>
  );
}

/** Nothing to list: a quiet note where the rows would be. */
export function WidgetEmpty({ children, icon, testId, className }: { children: string; icon?: ReactNode; testId?: string; className?: string }) {
  return (
    <div className={cn("rounded-control border-border-strong flex flex-col items-center justify-center gap-3 border border-dashed px-4 py-8 text-center", className)} data-testid={testId}>
      <IconTile icon={icon ?? <Inbox />} tone="neutral" />
      <p className="text-small text-ink-3 max-w-xs">{children}</p>
    </div>
  );
}

/** Nothing waiting: good news, said once and small. */
export function WidgetClear({ children, testId }: { children: string; testId?: string }) {
  return (
    <div className="rounded-control bg-status-success-soft flex items-center gap-3 px-3 py-3" data-testid={testId}>
      <IconTile icon={<CircleCheck />} tone="success" size="sm" className="bg-card" />
      <p className="text-small text-ink-2">{children}</p>
    </div>
  );
}

/** A share of a whole as a thin bar, the track a lighter step of the fill. */
export function Meter({ percent, tone = "primary", marker, markerTitle, className }: { percent: number; tone?: "primary" | "success"; marker?: number | null; markerTitle?: string; className?: string }) {
  const width = Math.max(0, Math.min(100, percent));
  return (
    <div
      className={cn("relative h-1.5 rounded-full", tone === "success" ? "bg-status-success-soft" : "bg-action-soft", className)}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(width)}
    >
      <div className={cn("h-full rounded-full", tone === "success" ? "bg-status-success" : "bg-action")} style={{ width: `${width}%` }} />
      {marker !== null && marker !== undefined && marker > 0 && marker < 1 ? (
        <span className="bg-ink-3 absolute -top-1 h-3.5 w-0.5 rounded-full" style={{ insetInlineStart: `${marker * 100}%` }} title={markerTitle} aria-hidden />
      ) : null}
    </div>
  );
}

/** A person as their initials, for the till and supplier rows. */
export function Initials({ name, className }: { name: string; className?: string }) {
  const letters =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => Array.from(part)[0]!.toUpperCase())
      .join("") || "?";
  return (
    <span className={cn("bg-action-soft text-action-ink text-caption flex size-8 shrink-0 items-center justify-center rounded-full font-semibold", className)} aria-hidden>
      {letters}
    </span>
  );
}

/** A widget still reading: its frame, a title's worth of grey and the rows to come. */
export function WidgetSkeleton({ rows = 4, className }: { rows?: number; className?: string }) {
  return (
    <section className={cn(PANEL, "flex flex-col gap-4 py-5", className)} aria-busy="true">
      <div className="flex min-h-11 items-center gap-3 px-5">
        <Skeleton className="size-8 shrink-0 rounded-full" />
        <div className="flex-1 space-y-1.5">
          <Skeleton className="h-4 w-36" />
          <Skeleton className="h-3 w-24" />
        </div>
      </div>
      <div className="space-y-4 px-5">
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className="flex items-center gap-3">
            <Skeleton className="size-8 shrink-0 rounded-full" />
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-3.5" style={{ width: `${55 + ((index * 23) % 30)}%` }} />
              <Skeleton className="h-3 w-1/3" />
            </div>
            <Skeleton className="h-4 w-16" />
          </div>
        ))}
      </div>
    </section>
  );
}
