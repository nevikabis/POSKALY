import "server-only";

import { registerLinePricing, registerSaleHooks } from "@/lib/sales/sale-hooks";
import { chargeProductCodes } from "./charge-products";
import { recordSaleExtras, type SaleExtrasLine } from "./sale-extras";

/**
 * BT port wave 2 (posmic create-sale's `recordSaleExtras` step, BT Lane H Hardware D-776, HF D-761):
 *
 * - A typed charge (the till's Charges button, a sales order's planned charge) is a line of its charge code's system
 *   product (charge-products.ts) carrying `charge: { code }`. Its amount is the till's: `prices` trusts the sent price of
 *   a charge product's line, so it is no price override.
 * - In the sale's transaction, the charges are recorded (`invoice_charges`) and the cut pieces a line names (`pieceIds`)
 *   are sold (cut-pieces/stock-pieces.ts); a refusal rolls the whole sale back.
 */

interface ExtrasCartLine {
  productId: string;
  variantId?: string | null;
  qty: number;
  charge?: unknown;
  pieceIds?: unknown;
}

registerLinePricing({
  name: "bt-invoice-charges",
  async prices(context) {
    if (!context.lines.some((line) => line.kind === "service" && line.sentPrice !== null)) return null;
    const codes = await chargeProductCodes();
    if (codes.size === 0) return null;
    const out = new Map<number, number>();
    for (const line of context.lines) if (codes.has(line.productId) && line.sentPrice !== null) out.set(line.index, line.sentPrice);
    return out;
  },
});

registerSaleHooks({
  name: "bt-hardware-extras",
  onSale: {
    async inTransaction({ sale, tx, input, operator }) {
      const lines = ((input as { lines?: ExtrasCartLine[] } | undefined)?.lines ?? []).filter(Boolean);
      const wanted = lines.filter((line) => line.charge != null || (Array.isArray(line.pieceIds) && line.pieceIds.length > 0));
      if (wanted.length === 0) return;
      const codes = await chargeProductCodes();
      // Each cart line's sale line: the first unclaimed one of the same item and quantity (charges and pieces are never combos).
      const claimed = new Set<string>();
      const matched: SaleExtrasLine[] = [];
      for (const line of wanted) {
        const hit = sale.lines.find(
          (row) => !claimed.has(row._id) && row.productId === line.productId && (row.variantId ?? null) === (line.variantId ?? null) && Number(row.qty) === Number(line.qty),
        );
        if (!hit) continue;
        claimed.add(hit._id);
        matched.push({
          cartLine: line,
          record: {
            _id: hit._id,
            lineKind: codes.has(hit.productId) ? "custom" : "product",
            label: hit.name,
            name: hit.name,
            amount: Number(hit.amount),
            tax: hit.tax ? { rate: Number(hit.tax.rate), taxable: Number(hit.tax.taxable), tax: Number(hit.tax.tax) } : null,
            productId: hit.productId,
            variantId: hit.variantId ?? null,
            qty: Number(hit.qty),
          },
        });
      }
      if (matched.length === 0) return;
      await recordSaleExtras(tx, {
        saleId: String(sale._id),
        locationId: String(sale.locationId),
        soldAt: new Date(sale.soldAt ?? Date.now()),
        userId: operator?.id ?? null,
        lines: matched,
      });
    },
  },
});
