import { isValidId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { commissionFor, type PersonCommission } from "@/lib/hr/commission";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import { userNames } from "@/lib/reports/report-names";
import type { ReportColumn, ReportRow } from "@/lib/reports/report-types";

/**
 * Commission by staff: per person, what they earned in the period from the same calculation the pay run's
 * "Commission" line reads (hr/commission.ts `commissionFor`): the sale lines they rang up or were the salesperson of, less
 * returns; the services they did (an appointment's, or a till line naming them as the stylist, less its returns) under a
 * `service` rule; and any target bonus. Nothing is posted here. Held to the appointments module (report-catalog.ts).
 */
export const commissionByStaff = defineReport({
  key: "commission-by-staff",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const earned = await commissionFor({
      period: { from: input.period!.from, to: input.period!.to },
      timezone: clock.timezone,
      currency: clock.currency,
      locationId: input.locationId,
      viewer,
    });
    const people = [...earned.values()].filter((person) => isValidId(person.userId));
    const names = await userNames(people.map((person) => person.userId));
    const money = (value: number) => quantizeToCurrency(value, clock.currency);
    const onSales = (person: PersonCommission) => money(person.salesCommission + person.returnsCommission);
    const ordered = people.sort((a, b) => b.total - a.total);
    const rows: ReportRow[] = ordered.slice(0, input.limit).map((person) => ({
      cells: {
        staff: names.get(person.userId) ?? "",
        net: money(person.salesNet + person.returnsNet),
        salesCommission: onSales(person),
        serviceCommission: person.serviceCommission,
        commissionBonus: person.bonus,
        total: person.total,
      },
      href: `/staff/${person.userId}`,
    }));
    const sum = (pick: (person: PersonCommission) => number) => money(ordered.reduce((total, person) => total + pick(person), 0));
    const columns: ReportColumn[] = [
      { key: "staff", kind: "text" },
      { key: "net", kind: "money" },
      { key: "salesCommission", kind: "money" },
      { key: "serviceCommission", kind: "money" },
      { key: "commissionBonus", kind: "money" },
      { key: "total", kind: "money" },
    ];
    return {
      ...resultFrame("commission-by-staff", input, viewer, clock),
      columns,
      rows,
      totals: {
        net: sum((person) => person.salesNet + person.returnsNet),
        salesCommission: sum(onSales),
        serviceCommission: sum((person) => person.serviceCommission),
        commissionBonus: sum((person) => person.bonus),
        total: sum((person) => person.total),
      },
      notes: [{ key: "reports.notes.commission" }, { key: "reports.notes.commissionByStaff" }],
      totalRows: ordered.length,
    };
  },
});
