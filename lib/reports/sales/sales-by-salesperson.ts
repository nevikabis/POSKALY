import "server-only";
import { isValidId } from "@/lib/ids";

import { quantizeToCurrency } from "@/lib/intl/money";
import { commissionFor } from "@/lib/hr/commission";
import { rateTrailText } from "@/lib/hr/commission-rules";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import { userNames } from "@/lib/reports/report-names";
import type { ReportColumn, ReportRow } from "@/lib/reports/report-types";
import { foldSaleFactsBy, NO_FACTS, type FactRow } from "@/lib/reports/sales/sale-facts";
import { SALES_COLUMNS, SALES_NOTE, salesCells, VOIDS_NOTE } from "@/lib/reports/sales/sales-table";

/**
 * Sales by salesperson, and their commission (G12 of the 2026-10-18 report
 * mapping, HRM §4.9): the sales facts folded by the salesperson named on each
 * sale (a return counts against the sale's salesperson, on its own day), and
 * each person's commission from lib/hr/commission.ts — every line at the rate
 * of the day it was sold (their own rate that day, or a commission rule), so
 * a rate changed later moves no old month. "Commission %" is the person's
 * own rate, "2% → 3%" when it changed in the period. A target bonus column
 * appears when a week or month ending in the period earned one. Sales with no
 * salesperson have their own row, with no commission. Nothing is posted here.
 */
export const salesBySalesperson = defineReport({
  key: "sales-by-salesperson",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const window = { period: input.period!, timezone: clock.timezone, locationId: input.locationId };
    const [folds, earned] = await Promise.all([
      foldSaleFactsBy(window, viewer, ["salesperson", "all"], clock.currency),
      commissionFor({
        period: { from: input.period!.from, to: input.period!.to },
        timezone: clock.timezone,
        currency: clock.currency,
        locationId: input.locationId,
        viewer,
      }),
    ]);
    const people: FactRow[] = [...folds.salesperson];
    // A bonus for a month that ended in the period, with every sale of it before the period.
    for (const id of earned.keys()) if (!people.some((row) => row.key === id)) people.push({ ...NO_FACTS, key: id });
    const ids = people.map((row) => row.key).filter((key): key is string => typeof key === "string" && isValidId(key));
    const names = await userNames(ids);
    const withBonus = [...earned.values()].some((person) => person.bonus !== 0);
    const rateCell = (key: string) => {
      const trail = earned.get(key)?.rates ?? [];
      if (trail.length > 1) return rateTrailText(trail);
      return trail[0] ?? null;
    };
    const ordered = people.sort((a, b) => (a.key === null ? 1 : 0) - (b.key === null ? 1 : 0) || b.net - a.net);
    const rows: ReportRow[] = ordered.slice(0, input.limit).map((row) => {
      if (row.key === null) {
        return {
          cells: {
            salesperson: "reports.values.noSalesperson",
            ...salesCells(row, clock.currency),
            commissionRate: null,
            commission: null,
            ...(withBonus ? { commissionBonus: null } : {}),
          },
          translate: ["salesperson"],
          style: "muted",
        };
      }
      const key = String(row.key);
      const person = earned.get(key);
      return {
        cells: {
          salesperson: names.get(key) ?? "",
          ...salesCells(row, clock.currency),
          commissionRate: rateCell(key),
          commission: person?.commission ?? 0,
          ...(withBonus ? { commissionBonus: person?.bonus ?? 0 } : {}),
        },
        href: `/staff/${row.key}`,
      };
    });
    const sum = (pick: (person: { commission: number; bonus: number }) => number) =>
      quantizeToCurrency(
        [...earned.values()].reduce((total, person) => total + pick(person), 0),
        clock.currency,
      );
    const columns: ReportColumn[] = [
      { key: "salesperson", kind: "text" },
      ...SALES_COLUMNS,
      { key: "commissionRate", kind: "percent" },
      { key: "commission", kind: "money" },
      ...(withBonus ? [{ key: "commissionBonus", kind: "money" as const }] : []),
    ];
    return {
      ...resultFrame("sales-by-salesperson", input, viewer, clock),
      columns,
      rows,
      totals: {
        ...salesCells(folds.all[0] ?? NO_FACTS, clock.currency),
        commission: sum((person) => person.commission),
        ...(withBonus ? { commissionBonus: sum((person) => person.bonus) } : {}),
      },
      notes: [SALES_NOTE, VOIDS_NOTE, { key: "reports.notes.commission" }],
      totalRows: ordered.length,
    };
  },
});
