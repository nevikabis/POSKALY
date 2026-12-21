import "server-only";

import { inArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { promotions } from "@/lib/pg/schema";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import type { ReportRow } from "@/lib/reports/report-types";
import { promotionSalesBy } from "@/lib/reports/sales/promotion-facts";
import { VOIDS_NOTE } from "@/lib/reports/sales/sales-table";

/**
 * Promotions (docs/CRM_PLAN.md P42): per automatic offer, the sales it was
 * on, the units it covered, what it took off and what its lines came to
 * after it, in the period and at the branch (promotion-facts.ts). A void or
 * a return in the period takes its share back on its own day. The offer is
 * named as it is now, with what the receipt last called it; most taken off
 * first.
 */
export const promotionsReport = defineReport({
  key: "promotions",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const window = { period: input.period!, timezone: clock.timezone, locationId: input.locationId };
    const { rows: found, all } = await promotionSalesBy(window, viewer, clock.currency);
    const ids = found.map((row) => row.promotionId).filter((id): id is string => Boolean(id));
    const names = new Map(
      ids.length > 0 ? (await getDb().select({ id: promotions._id, name: promotions.name }).from(promotions).where(inArray(promotions._id, ids))).map((row) => [row.id, row.name]) : [],
    );
    const rows: ReportRow[] = found.slice(0, input.limit).map((row) => {
      const name = (row.promotionId && names.get(row.promotionId)) || row.label;
      return {
        cells: {
          promotion: name,
          receiptLabel: row.label && row.label !== name ? row.label : "",
          sales: row.sales,
          qty: row.qty,
          discount: row.saving,
          net: row.net,
        },
        href: `/marketing/promotions?search=${encodeURIComponent(name)}`,
      };
    });
    return {
      ...resultFrame("promotions", input, viewer, clock),
      columns: [
        { key: "promotion", kind: "text" },
        { key: "receiptLabel", kind: "text" },
        { key: "sales", kind: "number" },
        { key: "qty", kind: "number" },
        { key: "discount", kind: "money" },
        { key: "net", kind: "money" },
      ],
      rows,
      totals: { sales: all.sales, qty: all.qty, discount: all.saving, net: all.net },
      notes: [{ key: "reports.notes.promotions" }, VOIDS_NOTE],
      totalRows: found.length,
    };
  },
});
