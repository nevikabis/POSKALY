import type { InventorySettings } from "@/lib/settings/sections/inventory";
import { backOfficeMayGoNegative } from "@/lib/settings/sections/inventory";
import { tillMayOversell, type PosSettings } from "@/lib/settings/sections/pos";

/**
 * May this movement take its level below zero (D-E8)? One decision, made once
 * per outbound line by the stock ledger and shown to the person by the screens:
 *
 * 1. The caller says so (`allowOversell`): an offline sale replayed from a
 *    till — the goods already left the shop and the money is in the drawer, so
 *    refusing the decrement would only leave the books claiming stock the
 *    shelf does not have. Whoever passes it records what went negative.
 * 2. The movement is a till sale (`channel: "pos"`) and the till may sell this
 *    product past zero: its own Allow selling below zero, or Settings → POS
 *    letting every tracked product (`tillMayOversell`).
 * 3. The movement is the back office's and Settings → Inventory lets it go
 *    negative.
 *
 * Each switch is its own channel's: the till does not read Settings →
 * Inventory, the back office does not read Settings → POS. Otherwise it is
 * refused: the back office never oversells by default.
 */

export type StockChannel = "pos" | "backoffice";

export interface NegativeStockInput {
  channel: StockChannel;
  /** The call's or the line's own override. */
  allowOversell?: boolean;
  productAllowsNegative: boolean;
  pos: Pick<PosSettings, "oversellPolicy">;
  inventory: Pick<InventorySettings, "negativeStock">;
}

export function mayGoNegative(input: NegativeStockInput): boolean {
  if (input.allowOversell === true) return true;
  if (input.channel === "pos") return tillMayOversell(input.pos, input.productAllowsNegative);
  return backOfficeMayGoNegative(input.inventory);
}
