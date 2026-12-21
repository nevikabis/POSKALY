import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * Tone of an icon tile: "neutral" (a grey tile, an Ink 2 glyph) or a status family. An icon tile that decorates a card,
 * a section, a list row or a page header is always neutral (owner, 29 Nov 2026: grey glyph on a grey tile, no brand or
 * category tint); only a tile that says how things stand uses success, warning, danger or info. There are no category
 * colours here, so a decorative tile cannot be coloured by passing a tone. Class names are written out in full so Tailwind
 * sees every one.
 */
export type IconTileTone = "neutral" | "info" | "success" | "warning" | "danger";

export type IconTileSize = "xs" | "sm" | "md" | "lg";

/** The tile's corner: the rounded square of every page, or a full circle (the Overview's round badges). */
export type IconTileShape = "square" | "round";

/**
 * The tile's fill. "soft" (default) is the tone's soft fill with its ink icon. "solid" is the strong ink with the glyph in its
 * foreground colour, whatever the tone (the Overview's stat badges).
 */
export type IconTileVariant = "soft" | "solid";

const TONE: Record<IconTileTone, string> = {
  neutral: "bg-muted text-ink-2",
  info: "bg-status-info-soft text-status-info-ink",
  success: "bg-status-success-soft text-status-success-ink",
  warning: "bg-status-warning-soft text-status-warning-ink",
  danger: "bg-status-danger-soft text-status-danger-ink",
};

// DESIGN 3.10: 32 (radius 10) icon 16 · 40 (radius 12) icon 20 · 48 (radius 12) icon 24.
// "xs" (28 px, icon 16) is the round stat badge; the corner is set by the shape, below.
const SIZE: Record<IconTileSize, string> = {
  xs: "size-7 [&_svg:not([class*='size-'])]:size-4",
  sm: "size-8 [&_svg:not([class*='size-'])]:size-4",
  md: "size-10 [&_svg:not([class*='size-'])]:size-5",
  lg: "size-12 [&_svg:not([class*='size-'])]:size-6",
};

const SQUARE_RADIUS: Record<IconTileSize, string> = {
  xs: "rounded-tile",
  sm: "rounded-tile",
  md: "rounded-control",
  lg: "rounded-control",
};

export interface IconTileProps {
  /** A lucide icon element, for example `<ShoppingBag />`. */
  icon: React.ReactNode;
  tone?: IconTileTone;
  size?: IconTileSize;
  /** "square" (default) or "round" (a full circle). */
  shape?: IconTileShape;
  /** "soft" (default) or "solid". */
  variant?: IconTileVariant;
  className?: string;
}

/**
 * The icon tile (DESIGN 3.10, the phone's ActionTile): a rounded square, grey by default, or in a status soft fill with
 * the icon in that colour's ink. Decorative: the words beside it carry the meaning, so it is hidden from screen readers.
 */
function IconTile({ icon, tone = "neutral", size = "md", shape = "square", variant = "soft", className }: IconTileProps) {
  const look = variant === "solid" ? "bg-ink-fill text-ink-fill-foreground" : TONE[tone];
  // The kit's icon rule (components/icons): a glyph on a solid badge is the filled one, in the badge's foreground.
  // Only a component's element is asked (a plain <svg> would take `filled` as an attribute); one that sets `filled` keeps it.
  const glyph =
    variant === "solid" && React.isValidElement<{ filled?: boolean }>(icon) && typeof icon.type !== "string" && icon.props.filled === undefined
      ? React.cloneElement(icon, { filled: true })
      : icon;
  return (
    <span
      data-slot="icon-tile"
      data-tone={tone}
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center",
        SIZE[size],
        shape === "round" ? "rounded-full" : SQUARE_RADIUS[size],
        look,
        className,
      )}
    >
      {glyph}
    </span>
  );
}

export { IconTile };
