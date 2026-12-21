import type { HotelMinibarCountLine, HotelMinibarItemKind } from "@/lib/pg/schema";

/**
 * HC lane D (D-813, HC-14, Q16): the minibar's pure rules (no database).
 *
 * A room type lists what its rooms are stocked with: `minibar` items (charged to the guest when used) and free room
 * `supply` items (never charged: taken out of stock as internal use). A count lists how many of each were used; only what was
 * used (a quantity above 0) is kept. The check-out count's minibar lines go on the guest's folio, each tagged with the
 * count's mark so a retry finds the ones already posted and never posts them twice.
 */

export const MINIBAR_CATEGORY = "minibar";
export const MAX_COUNT_QUANTITY = 1000;

export interface MinibarItemFacts {
  id: string;
  productId: string;
  variantId: string | null;
  name: string;
  kind: HotelMinibarItemKind;
  unitPrice: number;
}

export interface CountedQuantity {
  itemId: string;
  quantity: number;
}

const round4 = (value: number) => Math.round(value * 10000) / 10000;

/** The problems of a count by field (pure): known items, each once, whole quantities from 0 to 1,000. */
export function countProblems(items: readonly MinibarItemFacts[], counted: unknown): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  const add = (field: string, message: string) => (problems[field] = [...(problems[field] ?? []), message]);
  if (!Array.isArray(counted)) {
    add("lines", "List what was used");
    return problems;
  }
  const known = new Set(items.map((item) => item.id));
  const seen = new Set<string>();
  for (const entry of counted as CountedQuantity[]) {
    if (!entry || typeof entry.itemId !== "string" || !known.has(entry.itemId.toLowerCase())) {
      add("lines", "An item this room type is not stocked with");
      continue;
    }
    const id = entry.itemId.toLowerCase();
    if (seen.has(id)) add("lines", "Each item once");
    seen.add(id);
    if (typeof entry.quantity !== "number" || !Number.isInteger(entry.quantity) || entry.quantity < 0 || entry.quantity > MAX_COUNT_QUANTITY) add("lines", "A whole number from 0 to 1,000");
  }
  return problems;
}

/** The count's lines (pure): the items used, with their name and price as they are now. */
export function countLines(items: readonly MinibarItemFacts[], counted: readonly CountedQuantity[]): HotelMinibarCountLine[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const lines: HotelMinibarCountLine[] = [];
  for (const entry of counted) {
    const item = byId.get(entry.itemId.toLowerCase());
    if (!item || !(entry.quantity > 0)) continue;
    const unitPrice = item.kind === "minibar" ? round4(item.unitPrice) : 0;
    lines.push({ itemId: item.id, productId: item.productId, variantId: item.variantId, name: item.name, kind: item.kind, quantity: entry.quantity, unitPrice, amount: round4(unitPrice * entry.quantity) });
  }
  return lines;
}

/** What the guest is charged for (pure): the minibar lines with a price. */
export function chargedLines(lines: readonly HotelMinibarCountLine[]): HotelMinibarCountLine[] {
  return lines.filter((line) => line.kind === "minibar" && line.amount > 0);
}

/** The count's total (pure): its minibar lines; supplies are free. */
export function countTotal(lines: readonly HotelMinibarCountLine[]): number {
  return round4(chargedLines(lines).reduce((sum, line) => sum + line.amount, 0));
}

/** The count's mark on its folio lines (pure). */
export function countTag(countId: string): string {
  return `MB-${countId.slice(-6).toUpperCase()}`;
}

/** A charged line's folio description, tagged (pure; at most 200 characters, the folio's limit). */
export function chargeDescription(line: Pick<HotelMinibarCountLine, "name">, tag: string): string {
  const suffix = ` [${tag}]`;
  return `Minibar · ${line.name}`.slice(0, 200 - suffix.length) + suffix;
}

/** The check-out sheet's starting quantities (pure): what the stay-over counts of this stay already found used, per item. */
export function prefillFromStayOvers(counts: ReadonlyArray<{ lines: readonly HotelMinibarCountLine[] }>): Map<string, number> {
  const out = new Map<string, number>();
  for (const count of counts) for (const line of count.lines) if (line.kind === "minibar") out.set(line.itemId, (out.get(line.itemId) ?? 0) + line.quantity);
  return out;
}

/** Whether a category (or its parent) is the minibar's (pure): its name "Minibar", any case. */
export function isMinibarCategory(names: ReadonlyArray<string | null | undefined>): boolean {
  return names.some((name) => typeof name === "string" && name.trim().toLowerCase().replace(/[\s-]+/g, "") === MINIBAR_CATEGORY);
}
