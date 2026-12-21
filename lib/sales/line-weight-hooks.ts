import "server-only";

import { and, eq } from "drizzle-orm";
import { ValidationError } from "@/lib/api/errors";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { saleLines } from "@/lib/pg/schema";
import { registerSaleHooks } from "@/lib/sales/sale-hooks";
import type { LineWeightInput } from "@/lib/sales/line-weight";
import { saleLineWeightsOf } from "@/lib/sales/sale-line-weights";

/**
 * BT port wave 1 (grocery, the shared `weights` switch; posmic BT P2, D-768): a till line weighed with its container keeps
 * its gross, the tare taken off it and where the tare came from. The line's `qty` stays the net, so stock, price and tax
 * read it as before. Checked by posmic's rule (./line-weight.ts, ./sale-line-weights.ts) inside the sale's transaction:
 * a refused weight rolls the sale back. The sale_lines CHECK holds qty = gross − tare.
 */

interface WeighedInputLine {
  productId: string;
  variantId?: string | null;
  qty: number;
  weight?: LineWeightInput | null;
  combo?: unknown;
}

registerSaleHooks({
  name: "bt-line-weights",
  onSale: {
    async inTransaction({ sale, tx, input, offlineReplay }) {
      const request = input as { lines?: WeighedInputLine[] } | undefined;
      const lines = request?.lines ?? [];
      if (!lines.some((line) => line.weight && typeof line.weight === "object")) return;
      const pos = normalizePosSettings((await getSettingsLean()).pos);
      // Each weighed cart line's sale line: the first unclaimed one of the same item and net quantity (combos are never weighed).
      const claimed = new Set<string>();
      const matched = lines.map((line) => {
        if (!line.weight || line.combo) return null;
        const hit = sale.lines.find(
          (row) => !claimed.has(row._id) && row.productId === line.productId && (row.variantId ?? null) === (line.variantId ?? null) && Number(row.qty) === Number(line.qty),
        );
        if (hit) claimed.add(hit._id);
        return hit ?? null;
      });
      const items = lines.map((line, index) => {
        const row = matched[index];
        return {
          productId: line.productId,
          kind: row?.kind ?? "stock",
          name: row?.name ?? "",
          unit: { decimals: row?.unit.decimals ?? 0, symbol: row?.unit.symbol ?? "" },
        };
      });
      const weighed = await saleLineWeightsOf(lines, items, {
        channel: sale.channel,
        offlineReplay,
        weighingTare: pos.weighingTare === true,
        custom: new Map(),
        packs: [],
      });
      for (const [index, entry] of weighed) {
        const row = matched[index];
        if (!row) throw new ValidationError({ [`lines.${index}.weight`]: ["This line cannot be weighed"] });
        await tx
          .update(saleLines)
          .set({ grossQty: entry.weight.gross, tareQty: entry.weight.tare, tareSource: entry.weight.tareSource })
          .where(and(eq(saleLines._id, row._id), eq(saleLines.saleId, sale._id)));
      }
    },
  },
});

export {};
