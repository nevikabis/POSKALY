import { sql } from "drizzle-orm";
import type { Tx } from "@/lib/pg/transaction";
import { num, qty6, round4, rowsOf } from "./logistics-access";

/**
 * BT Catering lane C4 (D-808; 19-catering.md §9.5): the equipment charges of an event for its final bill (C2's close reads
 * them inside its own transaction and writes each as a typed charge line). One line per return the customer was at fault for
 * with a charge above 0, oldest first; `sourceId` is the return's id, so the close can tell a charge it has already billed.
 * A released allocation has no return, so nothing of a cancelled session is charged unless something came back from it.
 */
export async function equipmentChargesForEvent(tx: Tx, eventId: string): Promise<Array<{ description: string; amount: number; sourceId: string }>> {
  const rows = await rowsOf(
    tx,
    sql`select r.id, r.damaged_qty::text as damaged, r.lost_qty::text as lost, r.charge::text as charge, p.name as product_name, v.name as variant_name, s.name as session_name
        from ctr_equipment_returns r
        join ctr_equipment_allocations a on a.id = r.allocation_id
        left join products p on p.id = a.product_id
        left join product_variants v on v.id = a.variant_id
        left join ctr_event_sessions s on s.id = r.session_id
        where r.event_id = ${eventId} and r.customer_at_fault and r.charge > 0
        order by r.returned_at, r.id`,
  );
  return rows.map((row) => {
    const damaged = num(row.damaged);
    const lost = num(row.lost);
    const what = [damaged > 0 ? `${qty6(damaged)} damaged` : "", lost > 0 ? `${qty6(lost)} lost` : ""].filter(Boolean).join(", ") || "Damage";
    const item = [row.product_name, row.variant_name].filter(Boolean).join(" · ") || "equipment";
    const session = row.session_name ? ` (${String(row.session_name)})` : "";
    return { description: `${what}: ${item}${session}`.slice(0, 200), amount: round4(num(row.charge)), sourceId: String(row.id) };
  });
}
