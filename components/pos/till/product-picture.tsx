"use client";

import * as React from "react";
import { TillCategoryIcon } from "@/components/pos/till/till-category-icon";
import { AppImage } from "@/components/ui/app-image";
import { isCategoryIcon } from "@/lib/catalog/category-icons";
import { CATEGORY_COLORS, type CategoryColorKey } from "@/lib/catalog/category-colors";
import { cn } from "@/lib/utils";

/** A product with no picture whose category has no icon (or that has no category): the general product's box. */
const FALLBACK_ICON = "general";

// A static map (Tailwind reads whole class names): the category's soft tile.
const TILE: Record<CategoryColorKey, string> = {
  blue: "bg-cat-blue-soft text-cat-blue-ink",
  green: "bg-cat-green-soft text-cat-green-ink",
  amber: "bg-cat-amber-soft text-cat-amber-ink",
  red: "bg-cat-red-soft text-cat-red-ink",
  violet: "bg-cat-violet-soft text-cat-violet-ink",
  cyan: "bg-cat-cyan-soft text-cat-cyan-ink",
  pink: "bg-cat-pink-soft text-cat-pink-ink",
  lime: "bg-cat-lime-soft text-cat-lime-ink",
};

/** "Chicken Wings" is "CW": the first letters of the first two words (the first two letters of a single word). */
export function initialsOf(name: string): string {
  const words = Array.from(name.trim()).length === 0 ? [] : name.trim().split(/\s+/);
  if (words.length === 0) return "?";
  const letters = words.length === 1 ? Array.from(words[0]!).slice(0, 2) : [Array.from(words[0]!)[0]!, Array.from(words[1]!)[0]!];
  return letters.join("").toLocaleUpperCase();
}

/**
 * The colour of a product whose category has none (or that has no category): one of the category colours, picked from its name,
 * so the same product is the same colour on its card, its row and its cart line and no tile is a grey box.
 */
export function toneOfName(name: string): CategoryColorKey {
  let sum = 0;
  for (const letter of name.trim().toLocaleLowerCase()) sum += letter.codePointAt(0) ?? 0;
  return CATEGORY_COLORS[sum % CATEGORY_COLORS.length]!;
}

/**
 * A product's picture for the till's cards, rows and cart lines: the photo, or with none (or one that fails to load) a tile
 * in the category's colour (or the name's own, `toneOfName`) with the category's icon (W6-T1, E-T-4: four "AB" tiles in a row said
 * nothing), else the general product icon: never letters (owner, IN-0321: "BF", "BW" tiles read as a broken picture), never a
 * grey box. The parent sizes and rounds it; this fills it. Decorative: the name is always written beside it.
 */
export function ProductPicture({ src, name, tone, icon, pixels, className, fadeOut = false }: { src?: string | null; name: string; tone?: CategoryColorKey | null; /** The category's icon name (`category.icon`). */ icon?: string | null; pixels: number; className?: string; fadeOut?: boolean }) {
  const tile = (
    <span aria-hidden className={cn("flex size-full items-center justify-center", TILE[tone ?? toneOfName(name)])} data-picture-tile="">
      {/* Clinic port D (posmic D-944): a clinic's till draws a salon's glyph as a clinic's (till-category-icon.tsx). */}
      <TillCategoryIcon icon={isCategoryIcon(icon) ? icon : FALLBACK_ICON} className={pixels >= 64 ? "size-1/3 min-h-5 min-w-5" : "size-5"} />
    </span>
  );
  return src ? (
    <AppImage src={src} alt="" width={pixels} height={pixels} className={cn("size-full object-cover", fadeOut && "opacity-60 grayscale", className)} fallback={tile} />
  ) : (
    tile
  );
}
