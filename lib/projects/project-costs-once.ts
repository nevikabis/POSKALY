import { sql } from "drizzle-orm";
import { projectCosts, type ProjectCostKind } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import { ValidationError } from "@/lib/api/errors";
import { isValidId, newId } from "@/lib/ids";

/**
 * BT Catering C3 (D-807; docs/business-types/19-catering.md §২ row 16, §৯.5): a project's cost written by another record
 * (a catering production run, a roster's labour, a vehicle's trip, equipment), once. The cost row names its source
 * (`source_kind`, `source_id`); the tenant-first partial unique index `project_costs_source_key` holds one row per source,
 * ever, so a retry, a replay or two requests at once write it once: a second call with the same source does nothing (also
 * when the first was voided since: a voided cost is the person's decision and is not written back).
 *
 * Inside the caller's transaction, so the cost commits with what caused it. It does not check Settings → Inventory
 * "Customer projects" (the caller only calls it for a record whose project exists) and writes nothing for an amount that
 * rounds to nothing (the table holds costs above 0). A cancelled project still takes it: the cost happened.
 */
export async function addProjectCostOnceInTx(
  tx: Tx,
  input: { projectId: string; kind: "material" | "labour" | "transport" | "equipment" | "other"; day: string; description: string; amount: number; sourceKind: string; sourceId: string },
): Promise<void> {
  const errors: Record<string, string[]> = {};
  if (!isValidId(input.projectId)) errors.projectId = ["Unknown project"];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.day ?? ""))) errors.day = ["A day as YYYY-MM-DD"];
  if (!input.description?.trim()) errors.description = ["Say what the cost was"];
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(String(input.sourceKind ?? ""))) errors.sourceKind = ["Unknown source"];
  if (!isValidId(input.sourceId)) errors.sourceId = ["Unknown source"];
  if (!Number.isFinite(Number(input.amount))) errors.amount = ["A cost as a number"];
  if (Object.keys(errors).length > 0) throw new ValidationError(errors);
  const amount = Math.round(Number(input.amount) * 100) / 100;
  if (!(amount > 0)) return;
  await tx
    .insert(projectCosts)
    .values({
      _id: newId(),
      projectId: input.projectId.toLowerCase(),
      kind: input.kind satisfies ProjectCostKind,
      day: input.day,
      description: input.description.trim().slice(0, 300),
      amount,
      sourceKind: input.sourceKind,
      sourceId: input.sourceId.toLowerCase(),
    })
    .onConflictDoNothing({ target: [projectCosts.sourceKind, projectCosts.sourceId], where: sql`${projectCosts.sourceKind} is not null` });
}
