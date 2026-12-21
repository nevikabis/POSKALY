import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { assetWarranties, type AssetWarrantyStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { NotFoundError, ValidationError } from "../api/errors";
import { isValidId, newId } from "../ids";
import { warrantyCovers, warrantyDaysLeft, warrantyProblems, warrantyState, type WarrantyInput, type WarrantyState } from "./maintenance-rules";
import { assertMaintenanceOn, readAsset, textOrNull, todayOfShop, type MaintenanceActor } from "./maintenance-store";

/**
 * BT Wave 2 Lane H3 (D-785): an asset's warranty: who gives it, its first and last day (in the business's calendar, both
 * included), the terms and the provider's reference. One active per asset: saving a new one voids the old in the same
 * transaction (the history stays). A ticket on an asset whose warranty covers the ticket's day says so (`underWarranty`), so
 * the shop calls the provider before paying a technician. Gym's equipment page and the hotel's room assets read
 * `warrantyOf` / `warrantiesOf`.
 */

export interface WarrantyView {
  id: string;
  assetId: string;
  provider: string;
  startsOn: string;
  endsOn: string;
  terms: string | null;
  reference: string | null;
  status: AssetWarrantyStatus;
  /** Against the shop's today. */
  state: WarrantyState;
  /** Days to its last day (0 on it; negative once expired). */
  daysToGo: number;
  createdAt: string;
}

function view(row: typeof assetWarranties.$inferSelect, today: string): WarrantyView {
  return {
    id: String(row._id),
    assetId: String(row.assetId),
    provider: row.provider,
    startsOn: row.startsOn,
    endsOn: row.endsOn,
    terms: row.terms ?? null,
    reference: row.reference ?? null,
    status: row.status,
    state: warrantyState(row, today),
    daysToGo: warrantyDaysLeft(row, today),
    createdAt: row.createdAt.toISOString(),
  };
}

/** The asset's active warranty, or null. */
export async function warrantyOf(assetId: string, viewer: { scope: MaintenanceActor["scope"] }, executor: Executor = db): Promise<WarrantyView | null> {
  const asset = await readAsset(assetId, viewer, executor);
  const [row] = await executor.select().from(assetWarranties).where(and(eq(assetWarranties.assetId, asset.id), eq(assetWarranties.status, "active"))).limit(1);
  return row ? view(row, await todayOfShop()) : null;
}

/** The active warranties of many assets, by asset id (no scope check: the caller read the assets). Internal and Gym's. */
export async function warrantiesOf(assetIds: readonly string[], executor: Executor = db): Promise<Map<string, WarrantyView>> {
  const ids = [...new Set(assetIds.filter((id) => isValidId(id)).map((id) => id.toLowerCase()))];
  if (!ids.length) return new Map();
  const rows = await executor.select().from(assetWarranties).where(and(inArray(assetWarranties.assetId, ids), eq(assetWarranties.status, "active")));
  const today = await todayOfShop();
  return new Map(rows.map((row) => [String(row.assetId), view(row, today)]));
}

/** Every warranty the asset had, newest first (the void ones too). */
export async function warrantyHistory(assetId: string, viewer: { scope: MaintenanceActor["scope"] }): Promise<WarrantyView[]> {
  const asset = await readAsset(assetId, viewer);
  const rows = await db.select().from(assetWarranties).where(eq(assetWarranties.assetId, asset.id)).orderBy(desc(assetWarranties.createdAt)).limit(50);
  const today = await todayOfShop();
  return rows.map((row) => view(row, today));
}

/** Whether the asset's active warranty covers `day`. */
export function coveredOn(warranty: Pick<WarrantyView, "startsOn" | "endsOn"> | null | undefined, day: string): boolean {
  return warrantyCovers(warranty ?? null, day);
}

/** Saves the asset's warranty: the old active one (if any) is voided and this one is active. */
export async function saveWarranty(assetId: string, input: WarrantyInput, actor: MaintenanceActor): Promise<WarrantyView> {
  await assertMaintenanceOn();
  const problems = warrantyProblems(input);
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  await withTransaction("assetMaintenance.warranty.save", async (tx: Tx) => {
    const asset = await readAsset(assetId, actor, tx, { forWork: true });
    const now = new Date();
    await tx
      .update(assetWarranties)
      .set({ status: "void", voidedAt: now, voidedBy: actor.userId, updatedAt: now })
      .where(and(eq(assetWarranties.assetId, asset.id), eq(assetWarranties.status, "active")));
    await tx.insert(assetWarranties).values({
      _id: newId(),
      assetId: asset.id,
      provider: input.provider.trim().slice(0, 200),
      startsOn: input.startsOn,
      endsOn: input.endsOn,
      terms: textOrNull(input.terms, 2000),
      reference: textOrNull(input.reference, 100),
      status: "active",
      createdBy: actor.userId,
    });
  });
  const saved = await warrantyOf(assetId, actor);
  if (!saved) throw new NotFoundError("Warranty");
  return saved;
}

/** Voids the asset's active warranty (entered by mistake). Answers null. */
export async function voidWarranty(assetId: string, actor: MaintenanceActor): Promise<null> {
  await assertMaintenanceOn();
  await withTransaction("assetMaintenance.warranty.void", async (tx: Tx) => {
    const asset = await readAsset(assetId, actor, tx);
    const now = new Date();
    const voided = await tx
      .update(assetWarranties)
      .set({ status: "void", voidedAt: now, voidedBy: actor.userId, updatedAt: now })
      .where(and(eq(assetWarranties.assetId, asset.id), eq(assetWarranties.status, "active")))
      .returning({ id: assetWarranties._id });
    if (!voided.length) throw new NotFoundError("Warranty");
  });
  return null;
}
