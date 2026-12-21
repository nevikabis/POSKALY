/**
 * How the till shows its products (Counter pass 2, COUNTER-2 §4.6): 4 to 8 cards in a row, or a list. One choice per
 * register, kept on the device. Pure: storage and the browser are the caller's.
 */

/** The cards in a row the select offers. */
export const PER_ROW_CHOICES = [4, 5, 6, 7, 8] as const;
export type PerRow = (typeof PER_ROW_CHOICES)[number];
/** What a register shows its products as: that many cards in a row, or a list. */
export type ProductView = PerRow | "list";

export const DEFAULT_PER_ROW: PerRow = 6;
export const MAX_PER_ROW: PerRow = 8;

/** Each register's own choice, under the prefix and the register's id. */
export const GRID_COLUMNS_KEY_PREFIX = "pos:grid-columns:";

/**
 * Reads a stored choice. The old select offered 6, 8, 10 and 12: a stored 10 or 12 (or anything past eight) becomes 8;
 * a value we do not know reads as the default.
 */
export function parseProductView(stored: string | null | undefined): ProductView {
  if (stored === "list") return "list";
  if (stored === null || stored === undefined || stored.trim() === "") return DEFAULT_PER_ROW;
  const count = Number(stored);
  if (!Number.isInteger(count) || count < 1) return DEFAULT_PER_ROW;
  if (count > MAX_PER_ROW) return MAX_PER_ROW;
  return (PER_ROW_CHOICES as readonly number[]).includes(count) ? (count as PerRow) : DEFAULT_PER_ROW;
}

/** What is written to storage for a choice. */
export function serializeProductView(view: ProductView): string {
  return String(view);
}

/** Add items' older Photos / Compact choice, as the per-row choice it becomes: Photos is 6 in a row, Compact the list. */
export function productViewFromMenuView(view: "photos" | "compact"): ProductView {
  return view === "compact" ? "list" : DEFAULT_PER_ROW;
}

/** The choices an Aisle picker offers: it is narrower than the grid, so 7 and 8 are left out. */
export function pickerProductView(view: ProductView): ProductView {
  return view === "list" ? "list" : (Math.min(view, 6) as ProductView);
}

/** No card narrower than this, whatever the choice; below `lg` (no rail) a card is at least the second. */
export const GRID_MIN_CARD_PX = 96;
export const GRID_NARROW_CARD_PX = 170;

/** The space a grid keeps around and between its cards (px): what its width loses before the cards share the rest. */
export interface GridInsets {
  gap: number;
  /** On each side. */
  padding: number;
  /** A classic scrollbar the grid's scroller keeps beside it (px), when its width is measured outside the scroller. */
  scrollbar?: number;
}
/** The Beam and Lane grid: `gap-4 p-5`. */
export const BEAM_GRID_INSETS: GridInsets = { gap: 16, padding: 20 };
/**
 * The Aisle picker's grid: `gap-3 p-3`, in a scroller that always keeps its scrollbar's room (`scrollbar-gutter: stable`): the width
 * is measured on the sale's box around the picker, which the picker's scroller fills, so a classic scrollbar (17 px on Windows)
 * comes off it. Where scrollbars overlay, the room is empty and a boundary width has one column fewer than it could: still no
 * card under the minimum.
 */
export const PICKER_GRID_INSETS: GridInsets = { gap: 12, padding: 12, scrollbar: 17 };
/** Add items' grid, in a scroll area with `md:p-5` from 768 (the wide layout starts at 1024): `gap-4`. */
export const MENU_GRID_INSETS: GridInsets = { gap: 16, padding: 20 };

/**
 * The most cards that fit a grid `width` wide (its padding included) with none narrower than `minCard`:
 * floor((room + gap) / (minCard + gap)) over the room inside the padding. Never fewer than one.
 */
export function columnsThatFit(width: number, insets: GridInsets, minCard: number = GRID_MIN_CARD_PX): number {
  const room = width - 2 * insets.padding - (insets.scrollbar ?? 0);
  return Math.max(1, Math.floor((room + insets.gap) / (minCard + insets.gap)));
}

/** The chosen cards in a row, or the default when the choice is the list (a list has no columns). */
export function perRowOf(view: ProductView): number {
  return view === "list" ? DEFAULT_PER_ROW : view;
}

/**
 * Cards in one row of a grid `width` wide while the rail takes `railExtra` more than it does folded: the chosen count
 * scaled to the width the rail leaves, so a card stays the size it has with the rail folded, and never so many that a
 * card (with the grid's `insets`) falls under 96. The count is by the grid's own width, never the window's.
 */
export function gridColumnCount(chosen: number, width: number, railExtra: number, wide: boolean, insets: GridInsets = BEAM_GRID_INSETS): number {
  if (width <= 0) return chosen;
  if (!wide) return Math.max(2, Math.min(chosen, 4, Math.floor(width / GRID_NARROW_CARD_PX)));
  const scaled = Math.round((chosen * width) / (width + railExtra));
  return Math.max(1, Math.min(chosen, scaled, columnsThatFit(width, insets)));
}
