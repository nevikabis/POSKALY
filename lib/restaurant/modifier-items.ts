/**
 * RST13 (RG-08, D-371): the Modifiers page's "Add to items" dialog, pure. The checklist starts with the
 * items that offer the group ticked; saving sends what changed: the newly ticked are attached, the
 * newly cleared detached (POST /api/restaurant/modifiers/:id/products, at most 500 a call).
 */

export interface ItemChoice {
  id: string;
  name: string;
  categoryId: string | null;
  /** The item offers the group now (as read). */
  offered: boolean;
}

export interface ItemChanges {
  attach: string[];
  detach: string[];
}

/** The most items one call names (the route's limit). */
export const ITEMS_PER_CALL = 500;

/** What saving the checklist sends: only the items listed whose tick differs from what they offer. */
export function itemChanges(listed: readonly ItemChoice[], ticked: ReadonlySet<string>): ItemChanges {
  const attach: string[] = [];
  const detach: string[] = [];
  for (const item of listed) {
    const wants = ticked.has(item.id);
    if (wants && !item.offered) attach.push(item.id);
    if (!wants && item.offered) detach.push(item.id);
  }
  return { attach, detach };
}

/** A list cut into the route's calls. */
export function inCalls<T>(ids: readonly T[], size: number = ITEMS_PER_CALL): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < ids.length; index += size) out.push(ids.slice(index, index + size));
  return out;
}

/** The group's line on its card: how many items offer it, or the warning that none does. */
export type UsageNote = { kind: "used"; count: number } | { kind: "unused" } | { kind: "off" };

export function usageOf(group: { isActive: boolean; productCount?: number }): UsageNote {
  if (!group.isActive) return { kind: "off" };
  const count = group.productCount ?? 0;
  return count > 0 ? { kind: "used", count } : { kind: "unused" };
}

/** An option that adds nothing to the price: shown with a quiet "price 0" (many such are right, "No onion"). */
export function isFreeOption(option: { priceDelta: string | number }): boolean {
  return Number(option.priceDelta) === 0;
}
