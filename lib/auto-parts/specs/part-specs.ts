import { inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { productSpecs } from "@/lib/pg/schema";
import { specificationsOn } from "@/lib/specifications/spec-fields";
import { isValidId } from "@/lib/ids";
import { partConditionOf, partSpecLine, type PartCondition } from "./part-spec-rules";

/**
 * BT Wave 2 Lane HP2 (D-750; 10-auto-parts.md "Specifications ও part condition"): each part's condition and spec line, read
 * once for a list (the vehicle search, the part-number dialog, the shelf label). Nothing while Settings → Inventory
 * "Specifications" is off (the values stay, unread).
 */
export interface PartSpecSummary {
  condition: PartCondition | null;
  spec: string;
}

export async function partSpecSummaries(productIds: readonly string[]): Promise<Map<string, PartSpecSummary>> {
  const ids = [...new Set(productIds.filter((id) => isValidId(id)).map((id) => id.toLowerCase()))];
  const out = new Map<string, PartSpecSummary>();
  if (ids.length === 0) return out;
  const rows = await db.select({ productId: productSpecs.productId, values: productSpecs.values }).from(productSpecs).where(inArray(productSpecs.productId, ids));
  if (rows.length === 0 || !(await specificationsOn())) return out;
  for (const row of rows) {
    const values = (row.values ?? {}) as Record<string, unknown>;
    out.set(String(row.productId), { condition: partConditionOf(values), spec: partSpecLine(values) });
  }
  return out;
}
