import type { Tx } from "@/lib/pg/transaction";
import { ValidationError } from "@/lib/api/errors";
import { sellPiecesOnLines, type SalePieceLine } from "@/lib/cut-pieces/stock-pieces";
import { recordSaleCharges, type SaleChargeLine } from "./invoice-charges";

/**
 * BT Lane H Hardware (D-776): what a hardware sale's lines carry besides what the sale writer knows, recorded in the sale's
 * own transaction by one call from `sales/create-sale.ts` (so a refusal rolls the whole sale back):
 *
 *   `charge: { code, cutJobId? }`  on a custom line: its typed charge (invoice-charges.ts `recordSaleCharges`);
 *   `pieceIds: [...]`              on an item's line: the cut pieces it sells, whose lengths add up to its quantity
 *                                  (cut-pieces/stock-pieces.ts `sellPiecesOnLines`).
 *
 * A sale whose lines carry neither costs nothing here: no read, no write.
 */

export interface SaleExtrasLine {
  /** The cart line as the till sent it. */
  cartLine: unknown;
  /** The line as the sale stores it. */
  record: SaleChargeLine["record"] & { productId?: string | null; variantId?: string | null; qty: number };
}

const pieceIdsOf = (line: unknown): string[] => {
  const raw = (line as { pieceIds?: unknown } | null)?.pieceIds;
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 200 || raw.some((id) => typeof id !== "string")) throw new ValidationError({ pieceIds: ["A list of piece ids, at most 200"] });
  return raw as string[];
};

export async function recordSaleExtras(tx: Tx, input: { saleId: string; locationId: string; soldAt: Date; userId?: string | null; lines: readonly SaleExtrasLine[] }): Promise<void> {
  const charged = input.lines.filter((line) => (line.cartLine as { charge?: unknown } | null)?.charge != null);
  const pieced: SalePieceLine[] = [];
  for (const line of input.lines) {
    const pieceIds = pieceIdsOf(line.cartLine);
    if (pieceIds.length === 0) continue;
    if (!line.record.productId) throw new ValidationError({ pieceIds: ["Pieces are sold on an item's line"] });
    pieced.push({ saleLineId: String(line.record._id), productId: String(line.record.productId), variantId: line.record.variantId ? String(line.record.variantId) : null, qty: Number(line.record.qty), pieceIds });
  }
  if (charged.length > 0) await recordSaleCharges(tx, { saleId: input.saleId, userId: input.userId ?? null, lines: charged });
  if (pieced.length > 0) await sellPiecesOnLines(tx, { saleId: input.saleId, locationId: input.locationId, soldAt: input.soldAt, lines: pieced });
}
