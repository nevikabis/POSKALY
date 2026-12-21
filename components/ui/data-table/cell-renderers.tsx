"use client";

import { ReactNode, useCallback } from "react";
import { useLocale } from "next-intl";
import Link from "@/components/language/link";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { AppImage } from "@/components/ui/app-image";
import { PersonAvatar } from "@/components/ui/avatar";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { CircleCheck } from "@/components/icons/filled/circle-check";
import { CircleDashed } from "@/components/icons/i/circle-dashed";
import { CircleDot } from "@/components/icons/i/circle-dot";
import { CircleMinus } from "@/components/icons/i/circle-minus";
import { CircleX } from "@/components/icons/filled/circle-x";
import type { LucideIcon } from "@/components/icons/types";
import { STATUS_CLASSES, STATUS_ICON_CLASSES, type StatusFamily } from "@/lib/status-registry";
import { useCurrency } from "@/providers/currency-provider";

/** The one quiet "nothing here" colour for every empty cell (DESIGN 4.6): Ink 3. */
const EMPTY_CLASS = "text-ink-3";

/**
 * Product thumb (DESIGN 4.6, 4.10): 32px, rounded-tile, the photo or else the category tile with its
 * icon (never a grey box, P8). `imageFallback` still wins over the tile.
 */
interface ImageCellProps {
  src?: string | null;
  alt: string;
  fallback?: ReactNode;
  /** Text that picks the tile's colour (the category's name); the product's name when omitted. */
  seed?: string;
  /** The tile's icon (a kind of product); a plain image icon when omitted. */
  icon?: LucideIcon;
}

function ImageCell({ src, alt, fallback, seed, icon }: ImageCellProps) {
  return (
    <div data-cell-mark="" className="relative size-8 shrink-0 overflow-hidden rounded-tile bg-muted">
      <AppImage
        src={src}
        alt={alt}
        fill
        sizes="32px"
        className="object-cover"
        fallback={fallback}
        tile={{ seed: seed ?? alt, icon }}
      />
    </div>
  );
}

/**
 * Product cell with image and title
 */
interface ProductCellProps {
  image?: string | null;
  /** Drawn in the image's place when there is none (a category's built-in icon). */
  imageFallback?: ReactNode;
  title: string;
  subtitle?: string;
  href?: string;
  hoverStyle?: "default" | "blueUnderline";
  titleWordLimit?: number;
  /** Picks the colour of the picture-less tile (the category's name); the title when omitted. */
  category?: string;
  /** The picture-less tile's icon (the product's kind); a plain image icon when omitted. */
  tileIcon?: LucideIcon;
}

function truncateWords(value: string, limit?: number) {
  if (!limit || limit <= 0) return value;

  const words = value.trim().split(/\s+/);
  if (words.length <= limit) return value;

  return `${words.slice(0, limit).join(" ")}...`;
}

export function ProductCell({
  image,
  imageFallback,
  title,
  subtitle,
  href,
  hoverStyle = "default",
  titleWordLimit,
  category,
  tileIcon,
}: ProductCellProps) {
  const displayTitle = truncateWords(title, titleWordLimit);

  const content = (
    <div className="flex items-center gap-3">
      <ImageCell src={image} alt={title} fallback={imageFallback} seed={category} icon={tileIcon} />
      <div data-cell-text="" className="min-w-0">
        <p
          className={cn(
            "text-body truncate font-medium text-foreground office:font-semibold",
            href &&
              (hoverStyle === "blueUnderline"
                ? "hover:text-action-ink hover:underline"
                : "hover:underline"),
          )}
          title={title}
        >
          {displayTitle}
        </p>
        {subtitle && (
          <p className="text-caption truncate text-ink-3 office:font-normal" title={subtitle}>
            {subtitle}
          </p>
        )}
      </div>
    </div>
  );

  if (href) {
    return (
      <Link href={href} className="block">
        {content}
      </Link>
    );
  }

  return content;
}

/**
 * Status cell: an icon and a word in the status family's ink, no pill (the `cell` look of StatusBadge,
 * DESIGN 4.2, P3). The map's old variants stand for families: default and success are the success family,
 * warning is warning, secondary and outline are neutral, destructive is danger.
 */
interface StatusCellProps {
  status: string;
  /** The look of a status the map does not hold (the map's own entry wins). */
  variant?:
    | "default"
    | "secondary"
    | "destructive"
    | "outline"
    | "success"
    | "warning";
  statusMap?: Record<
    string,
    {
      label: string;
      variant: "default" | "secondary" | "destructive" | "outline";
    }
  >;
  /** TABLES (owner, 26 Nov): a family of the status registry (info, violet, cyan…), over the variant's. */
  family?: StatusFamily;
  /** Its own icon, over the family's. */
  icon?: LucideIcon;
}

const defaultStatusMap: Record<
  string,
  {
    label: string;
    variant: "default" | "secondary" | "destructive" | "outline";
  }
> = {
  active: { label: "Active", variant: "default" },
  published: { label: "Active", variant: "default" },
  draft: { label: "Draft", variant: "secondary" },
  archived: { label: "Archived", variant: "outline" },
  inactive: { label: "Inactive", variant: "outline" },
  pending: { label: "Pending", variant: "secondary" },
  unlisted: { label: "Unlisted", variant: "outline" },
};

const VARIANT_LOOK: Record<string, { family: StatusFamily; icon: LucideIcon }> = {
  default: { family: "success", icon: CircleCheck },
  success: { family: "success", icon: CircleCheck },
  warning: { family: "warning", icon: CircleDashed },
  secondary: { family: "neutral", icon: CircleDashed },
  outline: { family: "neutral", icon: CircleMinus },
  destructive: { family: "danger", icon: CircleX },
};

const FAMILY_ICON: Record<StatusFamily, LucideIcon> = {
  neutral: CircleDashed,
  info: CircleDot,
  success: CircleCheck,
  warning: CircleAlert,
  danger: CircleX,
  violet: CircleDot,
  cyan: CircleDot,
};

export function StatusCell({
  status,
  variant,
  statusMap = defaultStatusMap,
  family,
  icon,
}: StatusCellProps) {
  const config = statusMap[status] || {
    label: status.charAt(0).toUpperCase() + status.slice(1),
    variant: variant ?? ("secondary" as const),
  };
  const base = VARIANT_LOOK[config.variant] ?? VARIANT_LOOK.secondary;
  const look = family ? { family, icon: icon ?? FAMILY_ICON[family] } : { ...base, icon: icon ?? base.icon };
  const Icon = look.icon;

  return (
    <span
      data-slot="status"
      data-status={status}
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 text-small font-medium capitalize",
        STATUS_CLASSES[look.family].ink,
      )}
    >
      <Icon aria-hidden className={cn("size-4 shrink-0", STATUS_ICON_CLASSES[look.family])} />
      <span className="truncate">{config.label}</span>
    </span>
  );
}

/**
 * Text cell with optional truncation
 */
interface TextCellProps {
  value: string | number | null | undefined;
  fallback?: string;
  truncate?: boolean;
  maxWidth?: string;
  wordLimit?: number;
  className?: string;
}

function truncateTextCellWords(value: string, limit?: number) {
  if (!limit || limit <= 0) return value;

  const words = value.trim().split(/\s+/);
  if (words.length <= limit) return value;

  return `${words.slice(0, limit).join(" ")}...`;
}

export function TextCell({
  value,
  fallback = "—",
  truncate = false,
  maxWidth = "200px",
  wordLimit,
  className,
}: TextCellProps) {
  const originalValue = value != null && value !== "" ? String(value) : fallback;
  const displayValue =
    originalValue === fallback
      ? originalValue
      : truncateTextCellWords(originalValue, wordLimit);

  return (
    <span
      className={cn(
        "text-small",
        originalValue === fallback && EMPTY_CLASS,
        truncate && "block truncate",
        className,
      )}
      style={truncate ? { maxWidth } : undefined}
      title={
        originalValue !== fallback && (truncate || displayValue !== originalValue)
          ? originalValue
          : undefined
      }
    >
      {displayValue}
    </span>
  );
}

/**
 * A moment as a day and a time ("Oct 27, 2026, 3:45 PM"), in the page's
 * language and, given one, the business's timezone: a drawer opened at 23:30
 * there is not "tomorrow" on a device abroad, and the server's render and the
 * browser's then agree. Tables and detail pages share it, so one sale or one
 * drawer reads the same everywhere.
 */
export function useDateTimeText(timeZone?: string) {
  const locale = useLocale();
  return useCallback(
    (date: string | Date | null | undefined, fallback = "—") =>
      date
        ? new Date(date).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short", timeZone })
        : fallback,
    [locale, timeZone],
  );
}

/**
 * Date cell with formatting
 */
interface DateCellProps {
  date: string | Date | null | undefined;
  /** `datetime`: the day and the time (useDateTimeText). */
  format?: "short" | "medium" | "long" | "relative" | "datetime";
  fallback?: string;
  /** The business's timezone; without it, the device's. */
  timeZone?: string;
  /** `datetime` in a folded row (`column.phone`): below sm "05:09" today, else "7 Dec, 05:09", with the year only when it is not this one. */
  shortOnPhone?: boolean;
}

/** "05:09", "7 Dec, 05:09" or "7 Dec 2025, 05:09": a moment in the few words a phone's row has room for. */
export function shortMoment(date: Date, locale: string, timeZone?: string): string {
  const part = (options: Intl.DateTimeFormatOptions, of = date) => new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(of);
  const now = new Date();
  const time = part({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  if (part({ dateStyle: "short" }) === part({ dateStyle: "short" }, now)) return time;
  const year = part({ year: "numeric" });
  const day = [part({ day: "numeric" }), part({ month: "short" }), ...(year === part({ year: "numeric" }, now) ? [] : [year])].join(" ");
  return `${day}, ${time}`;
}

export function DateCell({
  date,
  format = "medium",
  fallback = "—",
  timeZone,
  shortOnPhone = false,
}: DateCellProps) {
  // The app's language, not the runtime's default: the server and the browser then agree, and a
  // date reads in the language the page is in.
  const locale = useLocale();
  const dateTime = useDateTimeText(timeZone);
  if (!date) return <span className={cn("text-small", EMPTY_CLASS)}>{fallback}</span>;
  const dateObj = typeof date === "string" ? new Date(date) : date;
  if (Number.isNaN(dateObj.getTime())) return <span className={cn("text-small", EMPTY_CLASS)}>{fallback}</span>;
  // TABLES (owner, 26 Nov): every look carries the exact moment on hover, in a <time> a reader can parse.
  const exact = dateTime(dateObj);
  const iso = dateObj.toISOString();
  if (format === "datetime" && shortOnPhone) {
    return (
      <time dateTime={iso} className="text-small">
        <span className="max-sm:hidden">{exact}</span>
        <span className="hidden max-sm:inline" suppressHydrationWarning>{shortMoment(dateObj, locale, timeZone)}</span>
      </time>
    );
  }
  if (format === "datetime") return <time dateTime={iso} className="text-small">{exact}</time>;

  if (format === "relative") {
    // "3 hours ago", "yesterday", "in 2 days", in the page's language (Intl), the largest unit that fits.
    return (
      <time dateTime={iso} className="text-small" title={exact} suppressHydrationWarning>
        {relativeWords(dateObj, locale)}
      </time>
    );
  }

  const options: Intl.DateTimeFormatOptions =
    format === "short"
      ? { month: "short", day: "numeric" }
      : format === "long"
        ? {
            year: "numeric",
            month: "long",
            day: "numeric",
            hour: "numeric",
            minute: "numeric",
          }
        : { year: "numeric", month: "short", day: "numeric" };

  return (
    <time dateTime={iso} className="text-small" title={exact}>
      {dateObj.toLocaleDateString(locale, { ...options, timeZone })}
    </time>
  );
}

const RELATIVE_STEPS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];

/** A moment as words from now ("3 hours ago", "yesterday"); under a minute, "now". */
function relativeWords(date: Date, locale: string): string {
  const seconds = Math.round((date.getTime() - Date.now()) / 1000);
  let words: Intl.RelativeTimeFormat;
  try {
    words = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  } catch {
    words = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  }
  for (const [unit, size] of RELATIVE_STEPS) {
    if (Math.abs(seconds) >= size) return words.format(Math.trunc(seconds / size), unit);
  }
  return words.format(0, "second");
}

/**
 * Number/Count cell
 */
interface NumberCellProps {
  value: number | null | undefined;
  fallback?: string;
  suffix?: string;
  prefix?: string;
  /**
   * TABLES (owner, 26 Nov; ref table-19): `count` draws a count (items, steps, members) as a small neutral pill;
   * `plain` (the default) is the bare figure.
   */
  look?: "plain" | "count";
}

export function NumberCell({
  value,
  fallback = "0",
  suffix,
  prefix,
  look = "plain",
}: NumberCellProps) {
  const displayValue = value != null ? value.toLocaleString() : fallback;

  if (look === "count") {
    return (
      <span
        data-slot="count"
        className={cn(
          "inline-flex h-5 min-w-6 items-center justify-center rounded-full border border-border bg-muted px-1.5 text-caption font-medium tabular-nums text-ink-2",
          value == null && EMPTY_CLASS,
        )}
      >
        {prefix}
        {displayValue}
        {suffix}
      </span>
    );
  }

  return (
    <span className="text-small tabular-nums">
      {prefix}
      {displayValue}
      {suffix}
    </span>
  );
}

/**
 * Rate cell (TABLES, owner 26 Nov; ref table-19): a percentage, tabular and end-aligned, coloured by how good it is:
 * success ink at or past `good`, warning ink at or past `fair`, danger ink below; `higherIsBetter={false}` turns the
 * scale round (a return rate, a void rate). Only for a column that is a rate: colour says good or bad here.
 */
interface RateCellProps {
  /** The rate as a percentage (42.5 for 42.5%), or as a fraction with `fraction` (0.425). */
  value: number | null | undefined;
  fraction?: boolean;
  /** Thresholds in percent. Defaults: good 75, fair 40 (or, lower being better, good 5 and fair 15). */
  good?: number;
  fair?: number;
  higherIsBetter?: boolean;
  /** Digits after the point (default 0, or 1 under 10%). */
  digits?: number;
  /** `neutral` draws it without colour. */
  tone?: "auto" | "neutral";
  fallback?: string;
}

export function RateCell({
  value,
  fraction = false,
  good,
  fair,
  higherIsBetter = true,
  digits,
  tone = "auto",
  fallback = "—",
}: RateCellProps) {
  const locale = useLocale();
  if (value == null || Number.isNaN(value)) {
    return <span className={cn("block text-end text-small", EMPTY_CLASS)}>{fallback}</span>;
  }
  const percent = fraction ? value * 100 : value;
  const goodAt = good ?? (higherIsBetter ? 75 : 5);
  const fairAt = fair ?? (higherIsBetter ? 40 : 15);
  const family: StatusFamily = higherIsBetter
    ? percent >= goodAt
      ? "success"
      : percent >= fairAt
        ? "warning"
        : "danger"
    : percent <= goodAt
      ? "success"
      : percent <= fairAt
        ? "warning"
        : "danger";
  const places = digits ?? (Math.abs(percent) < 10 && percent % 1 !== 0 ? 1 : 0);
  const text = new Intl.NumberFormat(locale, {
    style: "percent",
    minimumFractionDigits: places,
    maximumFractionDigits: places,
  }).format(percent / 100);

  return (
    <span
      data-slot="rate"
      data-tone={tone === "auto" ? family : "neutral"}
      className={cn("block text-end text-small font-medium tabular-nums", tone === "auto" && STATUS_CLASSES[family].ink)}
    >
      {text}
    </span>
  );
}

/**
 * Currency cell
 *
 * Always renders in the store's current currency. Rows carry the code they were
 * charged in (`order.currency`, `payout.currency`), but honouring it made one
 * order read "USh 308" in the order list and "$308.00" in Payments — so the
 * store currency is the single label across every surface. There is deliberately
 * no per-row override: amounts are relabelled, never converted.
 *
 * Drawn end-aligned and tabular, the currency mark in Ink 3 (DESIGN 4.6).
 */
interface CurrencyCellProps {
  value: number | null | undefined;
  /**
   * TABLES (owner, 26 Nov): `signed` (the default) draws a negative amount (a refund, a loss, money owed back) in
   * danger ink; `plain` keeps every amount in ink.
   */
  tone?: "signed" | "plain";
  /** The figure in medium weight (a total column). */
  strong?: boolean;
}

export function CurrencyCell({ value, tone = "signed", strong = false }: CurrencyCellProps) {
  const { formatPrice } = useCurrency();
  if (value == null) return <span className={cn("block text-end text-small", EMPTY_CLASS)}>—</span>;

  const text = formatPrice(value);
  // The mark before the figure ("$", "USh "), and the one after it (" kr"): both quiet.
  const lead = /^[^\p{Nd}\-−(]*/u.exec(text)?.[0] ?? "";
  const rest = text.slice(lead.length);
  const tail = /[^\p{Nd}]*$/u.exec(rest)?.[0] ?? "";
  const figure = rest.slice(0, rest.length - tail.length);
  const negative = tone === "signed" && value < 0;

  return (
    <span
      data-negative={negative ? "" : undefined}
      className={cn("block text-end text-small tabular-nums", strong && "font-medium", negative && "text-status-danger-ink")}
    >
      {lead ? <span className="text-ink-3">{lead}</span> : null}
      {figure}
      {tail ? <span className="text-ink-3">{tail}</span> : null}
    </span>
  );
}

/**
 * Person cell (DESIGN 4.6): a colour avatar of 28 (the photo, else initials on a colour taken from the
 * name), the name in medium weight, and a second line in Ink 3 (an email, a role, a phone).
 */
interface PersonCellProps {
  name: string;
  /** The second line: an email, a role. */
  subtitle?: string | null;
  image?: string | null;
  href?: string;
  /**
   * TABLES (owner, 26 Nov; refs table-17, table-18): `company` draws a business (a supplier, a brand) as a rounded
   * logo tile instead of a round face; both take their colour from the name, never grey.
   */
  kind?: "person" | "company";
  /** Text that picks the colour (an id keeps it steady when names repeat); the name when omitted. */
  seed?: string;
  /** False: the second line is left out of a folded row on a phone, where it would take the name's room. */
  subtitleOnPhone?: boolean;
}

export function PersonCell({ name, subtitle, image, href, kind = "person", seed, subtitleOnPhone = true }: PersonCellProps) {
  const company = kind === "company";
  const content = (
    <div className="flex items-center gap-2.5">
      <PersonAvatar name={name} id={seed} image={image} company={company} className="size-7" />
      <div data-cell-text="" className="min-w-0">
        <p
          className={cn("text-body truncate font-medium text-foreground office:font-semibold", href && "hover:underline")}
          title={name}
        >
          {name}
        </p>
        {subtitle ? (
          <p className={cn("text-caption truncate text-ink-3 office:font-normal", !subtitleOnPhone && "max-sm:hidden")} title={subtitle}>
            {subtitle}
          </p>
        ) : null}
      </div>
    </div>
  );

  if (href) {
    return (
      <Link href={href} className="block">
        {content}
      </Link>
    );
  }
  return content;
}

/**
 * Reference cell (DESIGN 4.6): an order number, an SKU, an id, in mono Caption and Ink 3.
 */
interface ReferenceCellProps {
  value: string | number | null | undefined;
  fallback?: string;
  className?: string;
}

export function ReferenceCell({ value, fallback = "—", className }: ReferenceCellProps) {
  const has = value != null && value !== "";
  return (
    <span
      className={cn("font-mono text-caption text-ink-3", className)}
      title={has ? String(value) : undefined}
    >
      {has ? value : fallback}
    </span>
  );
}

/**
 * Tags cell (DESIGN 4.6): the first few as chips, then "+N" (its title lists the rest).
 */
interface TagsCellProps {
  tags: string[] | null | undefined;
  /** How many show before "+N". */
  max?: number;
  fallback?: string;
}

export function TagsCell({ tags, max = 2, fallback = "—" }: TagsCellProps) {
  const list = (tags ?? []).filter(Boolean);
  if (list.length === 0) return <span className={cn("text-small", EMPTY_CLASS)}>{fallback}</span>;
  const shown = list.slice(0, max);
  const rest = list.slice(max);

  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      {shown.map((tag) => (
        <Badge key={tag} variant="chip" className="max-w-40 truncate">
          {tag}
        </Badge>
      ))}
      {rest.length > 0 ? (
        <Badge variant="neutral" title={rest.join(", ")}>
          +{rest.length}
        </Badge>
      ) : null}
    </span>
  );
}
