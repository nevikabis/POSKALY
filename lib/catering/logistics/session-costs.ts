import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { cateringSessionStaff } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { ConflictError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { addProjectCostOnceInTx } from "../../projects/project-costs-once";
import type { CateringActor } from "../catering-actor";
import { LOGISTICS_WRITERS, num, requireCatering, round4, rowsOf, sessionFor, shopToday, textOrNull } from "./logistics-access";

/**
 * BT Catering lane C4 (D-808; 19-catering.md §২ rows 13, 14, 16, §9.5): a session's labour and transport written to the event's
 * project (the project C1's confirm opened) through C3's addProjectCostOnceInTx, so a second press, a retry or two people at
 * once write each cost once:
 *
 *   labour      one cost per active staff row with a cost above 0 (kind `labour`, source `catering_labour` and the row)
 *   transport   the amount typed for the session (kind `transport`, source `catering_transport` and the session)
 *
 * Only once the session was served (its hours and the trip are then known), and only while the event has a project (a shop
 * with projects off has none: refused with words). A cost once written is the project's: a correction is a project cost
 * voided and added by hand on the project's page. The equipment loss is written when the return is recorded (equipment.ts).
 */

export const LOGISTICS_COST_SOURCES = ["catering_labour", "catering_transport", "catering_equipment_loss"] as const;

export interface PostedCost {
  sourceKind: string;
  sourceId: string;
  kind: string;
  day: string;
  description: string;
  amount: number;
  status: string;
}

/** The logistics costs already written to a project (C3's `source_kind` / `source_id` columns on `project_costs`). */
export async function postedLogisticsCosts(executor: Executor, projectId: string | null): Promise<PostedCost[]> {
  if (!projectId) return [];
  const rows = await rowsOf(
    executor,
    sql`select source_kind, source_id, kind, day::text as day, description, amount::text as amount, status from project_costs
        where project_id = ${projectId} and source_kind in (${sql.join(LOGISTICS_COST_SOURCES.map((kind) => sql`${kind}`), sql`, `)})
        order by day, created_at`,
  );
  return rows.map((row) => ({ sourceKind: String(row.source_kind), sourceId: String(row.source_id), kind: String(row.kind), day: String(row.day).slice(0, 10), description: String(row.description), amount: num(row.amount), status: String(row.status) }));
}

/** Writes the session's labour and transport to the event's project (see the module comment). */
export async function postSessionCosts(sessionId: string, input: { transportCost?: number | null; transportNote?: string | null }, actor: CateringActor): Promise<PostedCost[]> {
  requireCatering(actor, LOGISTICS_WRITERS);
  const transportCost = input.transportCost === null || input.transportCost === undefined ? 0 : Number(input.transportCost);
  if (!Number.isFinite(transportCost) || transportCost < 0 || transportCost > 1_000_000_000) throw new ValidationError({ transportCost: ["An amount from 0"] });
  const projectId = await withTransaction("catering.session.costs", async (tx) => {
    const { session, event } = await sessionFor(tx, sessionId, actor);
    if (!event.projectId) throw new ConflictError(`Event ${event.number} has no project: it opens when the event is confirmed (and projects are on in Settings)`);
    if (session.status !== "served") throw new ConflictError(`Write the costs once ${session.name} was served`);
    const day = await shopToday();
    const staff = await tx.select().from(cateringSessionStaff).where(and(eq(cateringSessionStaff.sessionId, session.id), eq(cateringSessionStaff.status, "active")));
    let labour = 0;
    for (const row of staff) {
      const cost = round4(num(row.cost));
      if (cost <= 0) continue;
      labour += cost;
      const people = row.headcount > 1 ? `${row.headcount} × ` : "";
      await addProjectCostOnceInTx(tx, {
        projectId: event.projectId,
        kind: "labour",
        day,
        description: `${event.number} ${session.name}: ${people}${row.name} (${row.role}${row.hours !== null ? `, ${num(row.hours)} h` : ""})`.slice(0, 300),
        amount: cost,
        sourceKind: "catering_labour",
        sourceId: String(row._id),
      });
    }
    if (transportCost > 0) {
      const note = textOrNull(input.transportNote, 120);
      await addProjectCostOnceInTx(tx, {
        projectId: event.projectId,
        kind: "transport",
        day,
        description: `${event.number} ${session.name}: transport${note ? ` (${note})` : ""}`.slice(0, 300),
        amount: round4(transportCost),
        sourceKind: "catering_transport",
        sourceId: session.id,
      });
    }
    await audit(actor.audit, { action: "UPDATE", resource: "cateringEquipment", resourceId: session.id, resourceName: `${event.number} · ${session.name}`, changes: { after: { step: "costs_posted", labour: round4(labour), transport: round4(transportCost) }, summary: `Costs written to the project of ${event.number} for ${session.name}` } }, { tx });
    return event.projectId;
  });
  return postedLogisticsCosts(db, projectId);
}
