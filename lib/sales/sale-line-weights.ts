import { inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { products } from "@/lib/pg/schema";
import type { LineWeight } from "@/lib/pg/vocab/sales/line-weights";
import { ValidationError } from "../api/errors";
import { checkLineWeight, type LineWeightInput } from "./line-weight";

/**
 * posify-cloud (BT P2, D-768): a sale's weighed lines, checked on the server before anything is written
 * (lib/sales/create-sale.ts). A cart line that sends `weight` (its gross, tare and the tare's source beside its net
 * `qty`) is held to line-weight.ts's rule against the item's unit and the product's own tare as it stands now; an old
 * till that sends none is sold as before. A line is weighed only at the till, alone (no custom item, combo, gift card or
 * pack), and only while Settings → POS "Weighing tare" is on, except a scale label's line, which takes no tare. An
 * offline replay already happened: the switch and a product tare that changed since stand (a typed tare's key is still
 * asked, as a custom line's is).
 */

export interface WeighedSaleLine {
  weight: LineWeight;
  /** A typed tare other than the product's own: the seat needs `pos.tare_override` (else a colleague's PIN). */
  tareOverride: boolean;
  /** The product's own tare now (null: none), for the Activity log. */
  productTare: number | null;
}

/** The cart line's weighed reading by cart index; none for a line that sent no `weight`. */
export async function saleLineWeightsOf(
  lines: ReadonlyArray<{ qty: number; weight?: LineWeightInput | null }>,
  items: ReadonlyArray<{ productId: string; kind: string; name: string; unit: { decimals: number; symbol: string } }>,
  options: { channel: string; offlineReplay: boolean; weighingTare: boolean; custom: ReadonlyMap<number, unknown>; packs: ReadonlyArray<unknown | null> },
): Promise<Map<number, WeighedSaleLine>> {
  const asked = lines.flatMap((line, index) => (line.weight && typeof line.weight === "object" ? [index] : []));
  const weighed = new Map<number, WeighedSaleLine>();
  if (asked.length === 0) return weighed;
  const refuse = (index: number, message: string) => new ValidationError({ [`lines.${index}.weight`]: [message] });
  for (const index of asked) {
    const item = items[index]!;
    if (options.channel !== "pos") throw refuse(index, "A weighed line is rung up at the till");
    if (options.custom.has(index)) throw refuse(index, "A custom item is not weighed");
    if (item.kind === "combo" || item.kind === "gift_card") throw refuse(index, `${item.name} is not sold by weight`);
    if (options.packs[index]) throw refuse(index, `${item.name}: a line sold in a pack is not weighed`);
    const source = lines[index]!.weight?.tareSource;
    if (!options.weighingTare && !options.offlineReplay && source !== "label") throw refuse(index, "Weighing with a tare is off in Settings → POS");
  }
  const productIds = [...new Set(asked.map((index) => items[index]!.productId))];
  const rows = await db.select({ _id: products._id, tareQty: products.tareQty }).from(products).where(inArray(products._id, productIds));
  const tares = new Map(rows.map((row) => [row._id, row.tareQty === null ? null : Number(row.tareQty)]));
  for (const index of asked) {
    const item = items[index]!;
    const line = lines[index]!;
    const productTare = tares.get(item.productId) ?? null;
    const checked = checkLineWeight(line.weight!, { qty: line.qty, unitDecimals: item.unit.decimals, unitSymbol: item.unit.symbol, productTare, offlineReplay: options.offlineReplay });
    if (!checked.ok) throw refuse(index, `${item.name}: ${checked.message}`);
    weighed.set(index, { weight: checked.weight, tareOverride: checked.tareOverride, productTare });
  }
  return weighed;
}
