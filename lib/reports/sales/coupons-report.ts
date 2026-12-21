import "server-only";

import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { couponRedemptions, coupons, sales } from "@/lib/pg/schema";
import { branchCondition, periodInstants } from "@/lib/reports/report-context";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import type { ReportRow } from "@/lib/reports/report-types";

/**
 * Coupons (docs/CRM_PLAN.md §4.10): per coupon, its uses in the period, the
 * customers who used it, what it took off and what those sales came to. A use
 * counts on its sale's day, at the branch of the sale. A void or a full return
 * gives the use back (`released_at`): it shows as given back and leaves the
 * other figures, as the coupon's own count of uses does
 * (lib/marketing/coupons/coupons.ts).
 */

const standing = sql`${couponRedemptions.releasedAt} is null`;

export const couponsReport = defineReport({
  key: "coupons",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const { start, end } = periodInstants(input.period!, clock.timezone);
    const money = (value: unknown) => quantizeToCurrency(Number(value ?? 0), clock.currency);
    const discount = sql<string>`coalesce(sum(${couponRedemptions.amount}) filter (where ${standing}), 0)`;
    const rows = await getDb()
      .select({
        id: coupons._id,
        name: coupons.name,
        code: coupons.code,
        uses: sql<string>`count(*) filter (where ${standing})`,
        released: sql<string>`count(*) filter (where not ${standing})`,
        customers: sql<string>`count(distinct ${couponRedemptions.customerId}) filter (where ${standing})`,
        discount,
        total: sql<string>`coalesce(sum(${sales.total}) filter (where ${standing}), 0)`,
      })
      .from(couponRedemptions)
      .innerJoin(coupons, eq(coupons._id, couponRedemptions.couponId))
      .innerJoin(sales, eq(sales._id, couponRedemptions.saleId))
      .where(
        and(
          gte(couponRedemptions.at, start),
          lt(couponRedemptions.at, end),
          branchCondition(viewer.scope, input.locationId, couponRedemptions.locationId),
        ),
      )
      .groupBy(coupons._id, coupons.name, coupons.code)
      .orderBy(desc(discount), coupons.name);

    let totals = { uses: 0, released: 0, discount: 0, total: 0 };
    const all: ReportRow[] = rows.map((row) => {
      const uses = Number(row.uses);
      const total = money(row.total);
      totals = {
        uses: totals.uses + uses,
        released: totals.released + Number(row.released),
        discount: totals.discount + Number(row.discount),
        total: totals.total + Number(row.total),
      };
      return {
        cells: {
          coupon: row.name,
          // A coupon with no shared code is used with the codes a campaign made, one per person.
          code: row.code ?? "reports.values.personalCodes",
          uses,
          usesReleased: Number(row.released),
          customers: Number(row.customers),
          discount: money(row.discount),
          total,
          average: uses > 0 ? money(total / uses) : null,
        },
        ...(row.code ? {} : { translate: ["code"] }),
        href: `/marketing/coupons?search=${encodeURIComponent(row.code ?? row.name)}`,
      };
    });
    const total = money(totals.total);
    return {
      ...resultFrame("coupons", input, viewer, clock),
      columns: [
        { key: "coupon", kind: "text" },
        { key: "code", kind: "text" },
        { key: "uses", kind: "number" },
        { key: "usesReleased", kind: "number" },
        { key: "customers", kind: "number" },
        { key: "discount", kind: "money" },
        { key: "total", kind: "money" },
        { key: "average", kind: "money" },
      ],
      rows: all.slice(0, input.limit),
      totals: {
        uses: totals.uses,
        usesReleased: totals.released,
        discount: money(totals.discount),
        total,
        average: totals.uses > 0 ? money(total / totals.uses) : null,
      },
      notes: [{ key: "reports.notes.coupons" }],
      totalRows: all.length,
    };
  },
});
