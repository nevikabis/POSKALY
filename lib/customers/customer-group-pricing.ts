import "server-only";

import { inArray } from "drizzle-orm";
import { isValidId } from "@/lib/ids";
import { normalizeGroupDiscountPercent } from "@/lib/customers/group-pricing";
import { getDb } from "@/lib/pg/client";
import { customerGroups } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import type { BadgeColour } from "@/lib/marketing/marketing-values";

/**
 * What the sale paths read of a customer's group: its name and its discount
 * (lib/customers/group-pricing.ts prices with them). One query for many
 * customers; a group that no longer exists reads as none.
 */
export interface GroupPricingView {
  name: string;
  discountPercent: number;
  /** The group's badge colour (CRM P8); null: none, shown grey. */
  colour: BadgeColour | null;
}

/** The group ids worth a read: valid ones, once each, as stored (lower case). */
function groupIdsOf(ids: ReadonlyArray<unknown>): string[] {
  return [...new Set(ids.filter(Boolean).map(String).filter((id) => isValidId(id)).map((id) => id.toLowerCase()))];
}

export async function groupPricingOf(ids: ReadonlyArray<unknown>, executor: Executor = getDb()): Promise<Map<string, GroupPricingView>> {
  const unique = groupIdsOf(ids);
  if (unique.length === 0) return new Map();
  const groups = await executor
    .select({ _id: customerGroups._id, name: customerGroups.name, discountPercent: customerGroups.discountPercent, colour: customerGroups.colour })
    .from(customerGroups)
    .where(inArray(customerGroups._id, unique));
  return new Map(
    groups.map((group) => [group._id, { name: group.name, discountPercent: normalizeGroupDiscountPercent(group.discountPercent), colour: group.colour ?? null }]),
  );
}

/** The ids of the groups that exist, of those named (a product save drops prices for removed groups). */
export async function existingGroupIds(ids: ReadonlyArray<unknown>, executor: Executor = getDb()): Promise<Set<string>> {
  const unique = groupIdsOf(ids);
  if (unique.length === 0) return new Set();
  const groups = await executor.select({ _id: customerGroups._id }).from(customerGroups).where(inArray(customerGroups._id, unique));
  return new Set(groups.map((group) => group._id));
}
