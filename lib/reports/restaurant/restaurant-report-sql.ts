import { sql, type SQL } from "drizzle-orm";

import type { LocationScope } from "@/lib/access/scope";
import { branchWhere } from "../inventory/inventory-report-sql";
import { daysInPeriod } from "../report-period";
import { LINE_NET } from "../sales/sale-facts";

/**
 * CG-03 (D-458): what the restaurant reports (table turns, covers) read, in one place: the tabs paid in a window.
 *
 * A tab is a sale draft beside its `rst_tabs` row; paying it writes one sale whose `order_id` is the draft (an equal
 * split is one sale in several tenders; an item split off to another tab is that tab's). So a tab paid in the window
 * is a sale with an order rung up in it (`sales_sold_at_idx`, or `sales_location_sold_at_idx` for one branch), joined
 * to its tab by the tab's key. A sale voided in the window leaves its tab out; one voided after it stays, as the sales
 * reports count a void (sale-facts.ts `keptSales`), so a closed period does not move.
 *
 * Per tab:
 * - `opened_at`: when the tab was opened (its row was made with its draft); `paid_at`: the sale's time;
 * - `guests`: as the tab recorded them, null when nobody entered them;
 * - `table_id`: the table it ended at (a tab moved to another table counts there), null for a tab without one;
 * - `net`: the sale's lines after their discounts, before tax (sale-facts.ts `LINE_NET`, the sales reports' net
 *   sales), gift cards left out; the service charge and the tip are not sales, and a later return is not taken off;
 * - CG-47 (D-500): `server_id` (the tab's waiter), `section_id` (its table's section when it opened or moved), `tip`.
 */
export function paidTabsQuery(scope: LocationScope, locationId: string | null, start: Date, end: Date): SQL {
  return sql`
    select t.draft_id, t.location_id, t.table_id, t.guests, t.created_at as opened_at, s.sold_at as paid_at, coalesce(n.net, 0) as net,
      t.server_id, t.section_id, 0::numeric as tip
    from sales s
    join rst_tabs t on t.draft_id = s.draft_id
    cross join lateral (
      select sum(${LINE_NET}) as net from sale_lines l where l.sale_id = s.id and l.kind <> 'gift_card'
    ) n
    where s.sold_at >= ${start} and s.sold_at < ${end}
      and s.draft_id is not null
      and ${branchWhere(scope, locationId, sql`s.location_id`)}
      and (s.status <> 'voided' or s.voided_at >= ${end})`;
}

/**
 * The days of a period that have begun by `today` (at least one): what "a day" divides by in the restaurant reports,
 * so this month read on its 10th counts 10 days, not 30.
 */
export function daysBegun(period: { from: string; to: string }, today: string): number {
  const last = period.to < today ? period.to : today;
  return last < period.from ? 1 : daysInPeriod(period.from, last);
}

/** Minutes, to one decimal; null stays null. */
export function minutes(value: number | null): number | null {
  return value === null || !Number.isFinite(value) ? null : Math.round(value * 10) / 10;
}
