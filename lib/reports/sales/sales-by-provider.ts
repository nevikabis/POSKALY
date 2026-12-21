import { sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb } from "@/lib/pg/client";
import { saleReturns, sales } from "@/lib/pg/schema";
import { quantizeToCurrency } from "@/lib/intl/money";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import type { ReportColumn, ReportRow } from "@/lib/reports/report-types";
import { LINE_NET, windowInstants, windowNarrowing } from "@/lib/reports/sales/sale-facts";

/**
 * Sales by service provider: per stylist, the services they did, how many and their net, over the period.
 * A service counts for its provider: the till line's stylist (`sale_lines.provider_employee_id`), or the person of a completed
 * appointment's item paid at the till where no line of that sale names the service's stylist (an appointment sold before the
 * till carried it). A return takes its line back on the return's day. Voided sales never count. "Sales by staff" stays per
 * cashier; this is who did the work, whoever rang it up. Held to the appointments module (report-catalog.ts).
 */

const s = alias(sales, "s");
const r = alias(saleReturns, "r");

/**
 * Clinic port E (posmic CLN-E, D-945): the provider of a service line `l`, worked out once for a sale and its return alike: the
 * line's own (`provider_employee_id`: the stylist picked at the till, or the appointment's person handed to it), else the person
 * of the appointment the sale billed with an item for the same service (an appointment billed before the till carried the
 * person), else the doctor who ordered the lab test the line billed (a clinic's tests count for their doctor, as Doctors' pay
 * does). A clinic's "Sales by doctor this month" (its preset's saved view) reads this report, each doctor under the name
 * patients see (`doctor_profiles.display_name`).
 */
const PROVIDER = sql.raw(`coalesce(
  l.provider_employee_id,
  (select ai.employee_id from appointment_items ai join appointments a on a.id = ai.appointment_id
    where a.sale_id = l.sale_id and ai.product_id = l.product_id and ai.employee_id is not null order by ai.position limit 1),
  (select lo.ordered_by_employee_id from lab_order_items li join lab_orders lo on lo.id = li.order_id
    where li.sale_id = l.sale_id and li.product_id = l.product_id and lo.ordered_by_employee_id is not null limit 1)
)`);

/** The most service names a row lists before "+N". */
const NAMES_SHOWN = 4;

export const salesByProvider = defineReport({
  key: "sales-by-provider",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const window = { period: input.period!, timezone: clock.timezone, locationId: input.locationId };
    const { start, end } = windowInstants(window);
    const onSale = windowNarrowing(window, viewer, s);
    const onReturn = windowNarrowing(window, viewer, r);
    const { rows } = await getDb().execute<{ employee_id: string; name: string; service: string; units: string; net: string }>(sql`
      select e.id as employee_id, coalesce(nullif(dp.display_name, ''), e.name) as name, f.service, sum(f.units) as units, sum(f.net) as net
      from (
        select ${PROVIDER} as employee_id, l.name as service, l.qty as units, ${LINE_NET} as net
        from sale_lines l join sales s on s.id = l.sale_id
        where l.kind = 'service' and s.status <> 'voided'
          and s.sold_at >= ${start} and s.sold_at < ${end} and ${onSale}
        union all
        -- A return takes its line back on its own day, for the same provider the line counted for.
        select ${PROVIDER}, l.name, -rl.qty, -rl.amount
        from sale_return_lines rl
        join sale_returns r on r.id = rl.return_id
        join sale_lines l on l.id = rl.sale_line_id
        where l.kind = 'service'
          and r.returned_at >= ${start} and r.returned_at < ${end} and ${onReturn}
      ) f
      join employees e on e.id = f.employee_id
      left join doctor_profiles dp on dp.employee_id = e.id
      group by 1, 2, 3`);
    // CLN-E (D-945): a clinic (a doctor profile on file) reads "Doctor or staff" over the names, and how its tests count.
    const clinic = await getDb().execute<{ yes: boolean }>(sql`select exists (select 1 from doctor_profiles) as yes`);
    const isClinic = Boolean(clinic.rows[0]?.yes);

    const people = new Map<string, { name: string; services: Map<string, number>; units: number; net: number }>();
    for (const row of rows) {
      const person = people.get(row.employee_id) ?? { name: row.name, services: new Map<string, number>(), units: 0, net: 0 };
      const units = Number(row.units) || 0;
      person.units += units;
      person.net += Number(row.net) || 0;
      if (row.service) person.services.set(row.service, (person.services.get(row.service) ?? 0) + units);
      people.set(row.employee_id, person);
    }
    const money = (value: number) => quantizeToCurrency(value, clock.currency);
    const ordered = [...people.entries()].sort((a, b) => b[1].net - a[1].net);
    const servicesText = (services: Map<string, number>) => {
      const names = [...services.entries()].filter(([, units]) => units > 0).sort((a, b) => b[1] - a[1]).map(([name]) => name);
      return names.length > NAMES_SHOWN ? `${names.slice(0, NAMES_SHOWN).join(", ")} +${names.length - NAMES_SHOWN}` : names.join(", ");
    };
    const result: ReportRow[] = ordered.slice(0, input.limit).map(([id, person]) => ({
      cells: { provider: person.name, services: servicesText(person.services), count: person.units, net: money(person.net) },
      href: `/hr/employees/${id}`,
    }));
    const columns: ReportColumn[] = [
      { key: "provider", kind: "text", ...(isClinic ? { label: "reports.columns.doctorOrStaff" } : {}) },
      { key: "services", kind: "text" },
      { key: "count", kind: "number" },
      { key: "net", kind: "money" },
    ];
    return {
      ...resultFrame("sales-by-provider", input, viewer, clock),
      columns,
      rows: result,
      totals: {
        count: ordered.reduce((sum, [, person]) => sum + person.units, 0),
        net: money(ordered.reduce((sum, [, person]) => sum + person.net, 0)),
      },
      notes: [{ key: "reports.notes.salesByProvider" }, ...(isClinic ? [{ key: "reports.notes.salesByDoctor" }] : [])],
      totalRows: ordered.length,
    };
  },
});
