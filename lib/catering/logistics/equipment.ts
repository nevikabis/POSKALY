import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { cateringEquipmentAllocations, cateringEquipmentReturns, products, productVariants, type CateringAllocationStatus } from "@/lib/pg/schema";
import { inStockTransaction, TransactionRetryError, withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { postStockAdjustmentSafely } from "@/lib/accounting/post-events";
import { ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { recordAppliedAdjustment } from "@/lib/inventory/adjustments";
import type { StockLedgerResult } from "@/lib/inventory/stock-ledger";
import { newId } from "@/lib/ids";
import { addProjectCostOnceInTx } from "../../projects/project-costs-once";
import type { CateringActor } from "../catering-actor";
import { availableQty, fullyAccounted, outstanding, returnProblem, windowsOverlap, type AllocationHold } from "./equipment-rules";
import {
  ALLOCATORS,
  CATERING_LOGISTICS_KEYS,
  clean,
  eventFor,
  failIf,
  idOrNotFound,
  isId,
  isOpenEvent,
  LOGISTICS_READERS,
  LOGISTICS_WRITERS,
  mayCatering,
  num,
  problemsBag,
  requireCatering,
  round4,
  round6,
  rowsOf,
  scopeSql,
  sessionFor,
  shopToday,
  textOrNull,
  type EventFacts,
  type SessionFacts,
} from "./logistics-access";

/**
 * BT Catering lane C4 (D-808; 19-catering.md §২ row 12): an event session's equipment.
 *
 * Equipment is an ordinary stock product (pots, chafing dishes, plates, tables): the branch's on hand is how many the shop
 * owns there. A session takes some for a window (`outAt` to `dueBackAt`, by default from its departure, else its serving
 * time, to a day later). What may be taken is the on hand less what every other active allocation of the same product and
 * branch whose window overlaps still holds (equipment-rules.ts); more is refused (409 with the figures) unless the person holds
 * `catering.logistics` and gives an override reason, kept on the allocation and audited. Two allocations of the same product
 * and branch at once take turns (a transaction-scoped advisory lock; the one that waits starts again and sees the other).
 *
 * Returns come a few times over: returned, damaged, lost. Damaged and lost leave stock in the same transaction as applied
 * stock adjustments (reasons `damaged`, `lost`; their source the return), their journals posted after the commit; their cost
 * as the adjustments took it is the event's equipment loss, written to the event's project once (addProjectCostOnceInTx,
 * source `catering_equipment_loss` and the return). When the customer was at fault the return carries a charge for the final
 * bill (equipment-charges.ts). Every unit accounted for closes the allocation. Every write is audited (`cateringEquipment`).
 */

const AUDIT_RESOURCE = "cateringEquipment" as const;
const LOSS_SOURCE = "catering_equipment_loss";

export interface EquipmentReturnView {
  id: string;
  returnedQty: number;
  damagedQty: number;
  lostQty: number;
  customerAtFault: boolean;
  charge: number;
  lossCost: number;
  damagedAdjustmentId: string | null;
  lostAdjustmentId: string | null;
  note: string | null;
  returnedAt: string;
}

export interface AllocationView {
  id: string;
  eventId: string;
  sessionId: string;
  locationId: string;
  productId: string;
  variantId: string | null;
  productName: string;
  variantName: string | null;
  sku: string | null;
  qty: number;
  returnedQty: number;
  damagedQty: number;
  lostQty: number;
  outstanding: number;
  outAt: string;
  dueBackAt: string;
  status: CateringAllocationStatus;
  overrideReason: string | null;
  note: string | null;
  createdAt: string;
  returns: EquipmentReturnView[];
}

type AllocationRow = typeof cateringEquipmentAllocations.$inferSelect;
type ReturnRow = typeof cateringEquipmentReturns.$inferSelect;

function returnView(row: ReturnRow): EquipmentReturnView {
  return {
    id: String(row._id),
    returnedQty: num(row.returnedQty),
    damagedQty: num(row.damagedQty),
    lostQty: num(row.lostQty),
    customerAtFault: row.customerAtFault,
    charge: num(row.charge),
    lossCost: num(row.lossCost),
    damagedAdjustmentId: row.damagedAdjustmentId ? String(row.damagedAdjustmentId) : null,
    lostAdjustmentId: row.lostAdjustmentId ? String(row.lostAdjustmentId) : null,
    note: row.note ?? null,
    returnedAt: row.returnedAt.toISOString(),
  };
}

function holdOf(qty: number, returns: readonly ReturnRow[]): AllocationHold {
  return {
    qty,
    returned: returns.reduce((sum, row) => sum + num(row.returnedQty), 0),
    damaged: returns.reduce((sum, row) => sum + num(row.damagedQty), 0),
    lost: returns.reduce((sum, row) => sum + num(row.lostQty), 0),
  };
}

/** Allocations with their product names and returns. */
export async function allocationViews(executor: Executor, where: ReturnType<typeof eq> | ReturnType<typeof and>): Promise<AllocationView[]> {
  const rows = await executor
    .select({ allocation: cateringEquipmentAllocations, productName: products.name, sku: products.sku, variantName: productVariants.name })
    .from(cateringEquipmentAllocations)
    .leftJoin(products, eq(products._id, cateringEquipmentAllocations.productId))
    .leftJoin(productVariants, eq(productVariants._id, cateringEquipmentAllocations.variantId))
    .where(where)
    .orderBy(asc(cateringEquipmentAllocations.outAt), asc(cateringEquipmentAllocations._id))
    .limit(500);
  if (rows.length === 0) return [];
  const returns = await executor
    .select()
    .from(cateringEquipmentReturns)
    .where(inArray(cateringEquipmentReturns.allocationId, rows.map((row) => row.allocation._id)))
    .orderBy(asc(cateringEquipmentReturns.returnedAt));
  return rows.map(({ allocation, productName, sku, variantName }) => {
    const mine = returns.filter((row) => row.allocationId === allocation._id);
    const hold = holdOf(num(allocation.qty), mine);
    return {
      id: String(allocation._id),
      eventId: String(allocation.eventId),
      sessionId: String(allocation.sessionId),
      locationId: String(allocation.locationId),
      productId: String(allocation.productId),
      variantId: allocation.variantId ? String(allocation.variantId) : null,
      productName: productName ?? "",
      variantName: variantName ?? null,
      sku: (sku as string | null | undefined) ?? null,
      qty: hold.qty,
      returnedQty: round6(hold.returned),
      damagedQty: round6(hold.damaged),
      lostQty: round6(hold.lost),
      outstanding: allocation.status === "released" ? 0 : outstanding(hold),
      outAt: allocation.outAt.toISOString(),
      dueBackAt: allocation.dueBackAt.toISOString(),
      status: allocation.status,
      overrideReason: allocation.overrideReason ?? null,
      note: allocation.note ?? null,
      createdAt: allocation.createdAt.toISOString(),
      returns: mine.map(returnView),
    };
  });
}

// ── Availability ─────────────────────────────────────────────────────────────────────────────

export interface AvailabilityQuery {
  productId: string;
  variantId?: string | null;
  locationId: string;
  outAt: string;
  dueBackAt: string;
  /** Leave this allocation out (it is the one being checked). */
  excludeAllocationId?: string | null;
}

export interface AvailabilityView {
  productId: string;
  variantId: string | null;
  locationId: string;
  onHand: number;
  heldElsewhere: number;
  available: number;
  /** The overlapping allocations holding some: which event and session, how many, when. */
  holders: Array<{ allocationId: string; eventId: string; eventNumber: string | null; sessionId: string; sessionName: string | null; outstanding: number; outAt: string; dueBackAt: string }>;
}

async function onHandOf(executor: Executor, productId: string, variantId: string | null, locationId: string): Promise<number> {
  const [row] = await rowsOf(
    executor,
    sql`select coalesce(sum(on_hand), 0)::text as on_hand from stock_levels where product_id = ${productId} and location_id = ${locationId} and ${variantId ? sql`variant_id = ${variantId}` : sql`variant_id is null`}`,
  );
  return num(row?.on_hand);
}

async function availabilityIn(executor: Executor, query: { productId: string; variantId: string | null; locationId: string; outAt: Date; dueBackAt: Date; excludeAllocationId: string | null }): Promise<AvailabilityView> {
  const onHand = await onHandOf(executor, query.productId, query.variantId, query.locationId);
  const rows = await rowsOf(
    executor,
    sql`select a.id, a.event_id, a.session_id, a.qty::text as qty, a.out_at, a.due_back_at, e.number as event_number, s.name as session_name,
          coalesce((select sum(r.returned_qty) from ctr_equipment_returns r where r.allocation_id = a.id), 0)::text as returned,
          coalesce((select sum(r.damaged_qty) from ctr_equipment_returns r where r.allocation_id = a.id), 0)::text as damaged,
          coalesce((select sum(r.lost_qty) from ctr_equipment_returns r where r.allocation_id = a.id), 0)::text as lost
        from ctr_equipment_allocations a
        left join ctr_events e on e.id = a.event_id
        left join ctr_event_sessions s on s.id = a.session_id
        where a.status = 'active' and a.product_id = ${query.productId} and a.location_id = ${query.locationId}
          and ${query.variantId ? sql`a.variant_id = ${query.variantId}` : sql`a.variant_id is null`}
          and a.out_at < ${query.dueBackAt} and ${query.outAt} < a.due_back_at
          ${query.excludeAllocationId ? sql`and a.id <> ${query.excludeAllocationId}` : sql``}
        order by a.out_at`,
  );
  const holders: AvailabilityView["holders"] = [];
  const holds: AllocationHold[] = [];
  for (const row of rows) {
    const outAt = new Date(row.out_at as string | Date);
    const dueBackAt = new Date(row.due_back_at as string | Date);
    if (!windowsOverlap(outAt.getTime(), dueBackAt.getTime(), query.outAt.getTime(), query.dueBackAt.getTime())) continue;
    const hold: AllocationHold = { qty: num(row.qty), returned: num(row.returned), damaged: num(row.damaged), lost: num(row.lost) };
    const left = outstanding(hold);
    if (left <= 0) continue;
    holds.push(hold);
    holders.push({
      allocationId: String(row.id),
      eventId: String(row.event_id),
      eventNumber: row.event_number ? String(row.event_number) : null,
      sessionId: String(row.session_id),
      sessionName: row.session_name ? String(row.session_name) : null,
      outstanding: left,
      outAt: outAt.toISOString(),
      dueBackAt: dueBackAt.toISOString(),
    });
  }
  const available = availableQty(onHand, holds);
  return { productId: query.productId, variantId: query.variantId, locationId: query.locationId, onHand: round6(onHand), heldElsewhere: round6(Math.max(0, onHand - available)), available, holders };
}

function windowOf(outAt: unknown, dueBackAt: unknown, field = ""): { outAt: Date; dueBackAt: Date } {
  const { problems, add } = problemsBag();
  const out = typeof outAt === "string" ? new Date(outAt) : null;
  const back = typeof dueBackAt === "string" ? new Date(dueBackAt) : null;
  if (!out || Number.isNaN(out.getTime())) add(`${field}outAt`, "A date and time");
  if (!back || Number.isNaN(back.getTime())) add(`${field}dueBackAt`, "A date and time");
  if (out && back && !Number.isNaN(out.getTime()) && !Number.isNaN(back.getTime()) && back.getTime() <= out.getTime()) add(`${field}dueBackAt`, "After it goes out");
  failIf(problems);
  return { outAt: out!, dueBackAt: back! };
}

/** What can be taken of a product at a branch for a window (the allocate form's figure). */
export async function equipmentAvailability(query: AvailabilityQuery, actor: CateringActor): Promise<AvailabilityView> {
  requireCatering(actor, LOGISTICS_READERS);
  const productId = idOrNotFound(query.productId, "Product not found");
  const locationId = idOrNotFound(query.locationId, "Branch not found");
  if (actor.scope.locationIds !== null && !actor.scope.locationIds.includes(locationId)) throw new NotFoundError("Branch not found");
  const window = windowOf(query.outAt, query.dueBackAt);
  return availabilityIn(db, {
    productId,
    variantId: isId(query.variantId) ? query.variantId.toLowerCase() : null,
    locationId,
    ...window,
    excludeAllocationId: isId(query.excludeAllocationId) ? query.excludeAllocationId.toLowerCase() : null,
  });
}

// ── Allocating ───────────────────────────────────────────────────────────────────────────────

export interface AllocateInput {
  sessionId: string;
  productId: string;
  variantId?: string | null;
  qty: number;
  outAt?: string | null;
  dueBackAt?: string | null;
  /** More than available: catering.logistics and a reason. */
  overrideReason?: string | null;
  note?: string | null;
  requestKey?: string | null;
}

/** The session's default window: from its departure (else serving time, else its day's start) to a day later or its end. */
export function defaultWindow(session: SessionFacts): { outAt: string; dueBackAt: string } {
  const start = session.departAt ?? session.serveAt ?? `${session.serveDate}T00:00:00.000Z`;
  const startMs = Date.parse(start);
  const endMs = session.endsAt ? Math.max(Date.parse(session.endsAt) + 6 * 3_600_000, startMs + 3_600_000) : startMs + 24 * 3_600_000;
  return { outAt: new Date(startMs).toISOString(), dueBackAt: new Date(endMs).toISOString() };
}

async function lockProduct(tx: Tx, productId: string, locationId: string): Promise<void> {
  const [row] = await rowsOf(
    tx,
    sql`select pg_try_advisory_xact_lock(hashtext(${`ctr-equipment:${productId}:${locationId}`}), hashtext(current_setting('app.tenant_id', true))) as locked`,
  );
  // Another allocation of this product and branch is being written: start again once it is done, with a fresh snapshot.
  if (!row || row.locked !== true) throw new TransactionRetryError("Another allocation of this item is being written");
}

async function stockProduct(executor: Executor, productId: string, variantId: string | null): Promise<{ name: string }> {
  const [product] = await executor.select({ id: products._id, name: products.name, kind: products.kind, trackStock: products.trackStock, status: products.status }).from(products).where(eq(products._id, productId)).limit(1);
  if (!product || product.status === "archived") throw new ValidationError({ productId: ["Pick an item of the catalogue"] });
  if (product.kind !== "stock" || !product.trackStock) throw new ValidationError({ productId: ["Equipment is a stock item: pick one whose stock is kept"] });
  if (variantId) {
    const [variant] = await executor.select({ id: productVariants._id }).from(productVariants).where(and(eq(productVariants._id, variantId), eq(productVariants.productId, productId))).limit(1);
    if (!variant) throw new ValidationError({ variantId: ["No such variant"] });
  }
  return { name: product.name };
}

const auditOf = (actor: CateringActor) => actor.audit;
const userOf = (actor: CateringActor) => (isId(actor.operator.id) ? actor.operator.id.toLowerCase() : null);

/** Allocates equipment to a session (see the module comment). */
export async function allocateEquipment(input: AllocateInput, actor: CateringActor): Promise<AllocationView> {
  requireCatering(actor, ALLOCATORS);
  const { problems, add } = problemsBag();
  if (!isId(input.sessionId)) add("sessionId", "Session not found");
  if (!isId(input.productId)) add("productId", "Pick an item");
  if (input.variantId && !isId(input.variantId)) add("variantId", "No such variant");
  const qty = Number(input.qty);
  if (!Number.isFinite(qty) || qty <= 0 || qty > 1_000_000) add("qty", "A quantity above 0");
  else if (Math.abs(round6(qty) - qty) > 1e-9) add("qty", "At most six decimals");
  const overrideReason = textOrNull(input.overrideReason, 300);
  if (overrideReason && !mayCatering(actor, CATERING_LOGISTICS_KEYS.logistics)) add("overrideReason", "Only catering logistics may allocate more than is available");
  const requestKey = textOrNull(input.requestKey, 80);
  failIf(problems);

  if (requestKey) {
    const [done] = await db.select({ id: cateringEquipmentAllocations._id }).from(cateringEquipmentAllocations).where(eq(cateringEquipmentAllocations.requestKey, requestKey)).limit(1);
    if (done) return (await allocationViews(db, eq(cateringEquipmentAllocations._id, done.id)))[0]!;
  }

  const productId = input.productId.toLowerCase();
  const variantId = input.variantId ? input.variantId.toLowerCase() : null;
  try {
    const id = await withTransaction("catering.equipment.allocate", async (tx) => {
      const { session, event } = await sessionFor(tx, input.sessionId, actor);
      if (!isOpenEvent(event.status)) throw new ConflictError(`Event ${event.number} is ${event.status}`);
      if (session.status !== "planned") throw new ConflictError(`Session ${session.name} is ${session.status}`);
      const fallback = defaultWindow(session);
      const window = windowOf(input.outAt ?? fallback.outAt, input.dueBackAt ?? fallback.dueBackAt);
      const product = await stockProduct(tx, productId, variantId);
      await lockProduct(tx, productId, event.locationId);
      const availability = await availabilityIn(tx, { productId, variantId, locationId: event.locationId, ...window, excludeAllocationId: null });
      const over = qty > availability.available + 1e-9;
      if (over && !overrideReason) {
        const refusal = new ConflictError(`Only ${availability.available} of ${product.name} are free then (${availability.onHand} on hand, ${availability.heldElsewhere} with other events)`);
        (refusal as { details?: unknown }).details = { available: availability.available, onHand: availability.onHand, heldElsewhere: availability.heldElsewhere, holders: availability.holders };
        throw refusal;
      }
      const allocationId = newId();
      await tx.insert(cateringEquipmentAllocations).values({
        _id: allocationId,
        eventId: event.id,
        sessionId: session.id,
        locationId: event.locationId,
        productId,
        variantId,
        qty: round6(qty),
        outAt: window.outAt,
        dueBackAt: window.dueBackAt,
        status: "active",
        overrideReason: over ? overrideReason : null,
        note: textOrNull(input.note, 500),
        requestKey,
        createdBy: userOf(actor),
      });
      await audit(
        auditOf(actor),
        {
          action: "CREATE",
          resource: AUDIT_RESOURCE,
          resourceId: allocationId,
          resourceName: `${event.number} · ${session.name}`,
          changes: { after: { step: "allocated", product: product.name, qty: round6(qty), outAt: window.outAt.toISOString(), dueBackAt: window.dueBackAt.toISOString(), ...(over ? { override: overrideReason, available: availability.available } : {}) }, summary: `Equipment allocated: ${round6(qty)} × ${product.name} to ${event.number} ${session.name}` },
        },
        { tx },
      );
      return allocationId;
    });
    return (await allocationViews(db, eq(cateringEquipmentAllocations._id, id)))[0]!;
  } catch (error) {
    if (requestKey && isUniqueViolation(error)) {
      const [done] = await db.select({ id: cateringEquipmentAllocations._id }).from(cateringEquipmentAllocations).where(eq(cateringEquipmentAllocations.requestKey, requestKey)).limit(1);
      if (done) return (await allocationViews(db, eq(cateringEquipmentAllocations._id, done.id)))[0]!;
    }
    throw error;
  }
}

async function lockAllocation(tx: Tx, allocationId: string, actor: CateringActor): Promise<{ allocation: AllocationRow; event: EventFacts }> {
  const id = idOrNotFound(allocationId, "Allocation not found");
  const [allocation] = await tx.select().from(cateringEquipmentAllocations).where(eq(cateringEquipmentAllocations._id, id)).for("update").limit(1);
  if (!allocation) throw new NotFoundError("Allocation not found");
  const event = await eventFor(tx, String(allocation.eventId), actor).catch(() => {
    throw new NotFoundError("Allocation not found");
  });
  return { allocation, event };
}

/** Takes an allocation back before anything of it came back (a mistake, or the event no longer needs it). */
export async function releaseAllocation(allocationId: string, input: { reason?: string | null }, actor: CateringActor): Promise<AllocationView> {
  requireCatering(actor, ALLOCATORS);
  const id = await withTransaction("catering.equipment.release", async (tx) => {
    const { allocation, event } = await lockAllocation(tx, allocationId, actor);
    if (allocation.status === "released") return allocation._id;
    if (allocation.status !== "active") throw new ConflictError("Everything of this allocation is already accounted for");
    const [anyReturn] = await tx.select({ id: cateringEquipmentReturns._id }).from(cateringEquipmentReturns).where(eq(cateringEquipmentReturns.allocationId, allocation._id)).limit(1);
    if (anyReturn) throw new ConflictError("Some of it already came back: record the rest as returned");
    await tx.update(cateringEquipmentAllocations).set({ status: "released", releasedAt: new Date() }).where(eq(cateringEquipmentAllocations._id, allocation._id));
    await audit(auditOf(actor), { action: "UPDATE", resource: AUDIT_RESOURCE, resourceId: String(allocation._id), resourceName: event.number, changes: { after: { step: "released", reason: textOrNull(input.reason, 300) }, summary: `Equipment allocation released: ${event.number}` } }, { tx });
    return allocation._id;
  });
  return (await allocationViews(db, eq(cateringEquipmentAllocations._id, id)))[0]!;
}

// ── Returns ──────────────────────────────────────────────────────────────────────────────────

export interface ReturnInput {
  returnedQty?: number | null;
  damagedQty?: number | null;
  lostQty?: number | null;
  customerAtFault?: boolean | null;
  charge?: number | null;
  note?: string | null;
  requestKey?: string | null;
}

const RETURN_WORDS: Record<NonNullable<ReturnType<typeof returnProblem>>, [string, string]> = {
  nothing: ["returnedQty", "Say how many came back, were damaged or were lost"],
  negative: ["returnedQty", "Not below 0"],
  too_many: ["returnedQty", "More than is still out"],
  charge_without_fault: ["charge", "A charge only when the customer was at fault"],
  charge_negative: ["charge", "Not below 0"],
};

/** Records what came back of an allocation (see the module comment). */
export async function returnEquipment(allocationId: string, input: ReturnInput, actor: CateringActor): Promise<AllocationView> {
  requireCatering(actor, LOGISTICS_WRITERS);
  const returned = round6(Number(input.returnedQty ?? 0));
  const damaged = round6(Number(input.damagedQty ?? 0));
  const lost = round6(Number(input.lostQty ?? 0));
  const customerAtFault = input.customerAtFault === true;
  const charge = round4(Number(input.charge ?? 0));
  if (![returned, damaged, lost, charge].every(Number.isFinite)) throw new ValidationError({ returnedQty: ["Numbers only"] });
  const requestKey = textOrNull(input.requestKey, 80);
  const id = idOrNotFound(allocationId, "Allocation not found");

  if (requestKey) {
    const [done] = await db.select({ id: cateringEquipmentReturns._id }).from(cateringEquipmentReturns).where(eq(cateringEquipmentReturns.requestKey, requestKey)).limit(1);
    if (done) return (await allocationViews(db, eq(cateringEquipmentAllocations._id, id)))[0]!;
  }

  let ledgers: StockLedgerResult[] = [];
  let adjustments: string[] = [];
  await inStockTransaction("catering.equipment.return", async (tx) => {
    ledgers = [];
    adjustments = [];
    const { allocation, event } = await lockAllocation(tx, id, actor);
    if (allocation.status === "released") throw new ConflictError("This allocation was released");
    const previous = await tx.select().from(cateringEquipmentReturns).where(eq(cateringEquipmentReturns.allocationId, allocation._id));
    const hold = holdOf(num(allocation.qty), previous);
    const stillOut = outstanding(hold);
    const problem = returnProblem({ returned, damaged, lost, customerAtFault, charge }, stillOut);
    if (problem) {
      const [field, words] = RETURN_WORDS[problem];
      throw new ValidationError({ [field]: [problem === "too_many" ? `${words} (${stillOut})` : words] });
    }
    const [product] = await tx.select({ name: products.name }).from(products).where(eq(products._id, allocation.productId)).limit(1);
    const name = product?.name ?? "Equipment";
    const returnId = newId();
    let lossCost = 0;
    const writeOff = async (reason: "damaged" | "lost", units: number): Promise<string | null> => {
      if (units <= 0) return null;
      const recorded = await recordAppliedAdjustment(
        {
          locationId: String(allocation.locationId),
          reason,
          movementKind: "adjustment",
          note: `Catering ${event.number}: ${reason === "damaged" ? "damaged" : "lost"} ${name}`,
          lines: [{ productId: String(allocation.productId), variantId: allocation.variantId ? String(allocation.variantId) : null, qtyChange: -units }],
          source: { kind: "manual", id: returnId, number: event.number },
          actor: { userId: actor.operator.id, name: actor.operator.name },
        },
        tx,
      );
      ledgers.push(recorded.ledger);
      adjustments.push(String(recorded.adjustment._id));
      const line = recorded.adjustment.lines[0];
      const unitCost = line && line.unitCost !== null && line.unitCost !== undefined && Number.isFinite(Number(line.unitCost)) ? Number(line.unitCost) : 0;
      lossCost += roundQuantity(unitCost * units);
      return String(recorded.adjustment._id);
    };
    const damagedAdjustmentId = await writeOff("damaged", damaged);
    const lostAdjustmentId = await writeOff("lost", lost);
    lossCost = round4(lossCost);
    await tx.insert(cateringEquipmentReturns).values({
      _id: returnId,
      allocationId: allocation._id,
      eventId: allocation.eventId,
      sessionId: allocation.sessionId,
      returnedQty: returned,
      damagedQty: damaged,
      lostQty: lost,
      customerAtFault,
      charge: customerAtFault ? charge : 0,
      damagedAdjustmentId,
      lostAdjustmentId,
      lossCost,
      note: textOrNull(input.note, 500),
      requestKey,
      recordedBy: userOf(actor),
    });
    const after: AllocationHold = { qty: hold.qty, returned: hold.returned + returned, damaged: hold.damaged + damaged, lost: hold.lost + lost };
    if (fullyAccounted(after)) await tx.update(cateringEquipmentAllocations).set({ status: "closed", closedAt: new Date() }).where(eq(cateringEquipmentAllocations._id, allocation._id));
    if (event.projectId && lossCost > 0) {
      await addProjectCostOnceInTx(tx, {
        projectId: event.projectId,
        kind: "equipment",
        day: await shopToday(),
        description: `${event.number}: ${[damaged > 0 ? `${damaged} damaged` : "", lost > 0 ? `${lost} lost` : ""].filter(Boolean).join(", ")} ${name}`.slice(0, 300),
        amount: lossCost,
        sourceKind: LOSS_SOURCE,
        sourceId: returnId,
      });
    }
    await audit(
      auditOf(actor),
      {
        action: "UPDATE",
        resource: AUDIT_RESOURCE,
        resourceId: String(allocation._id),
        resourceName: event.number,
        changes: { after: { step: "returned", product: name, returned, damaged, lost, customerAtFault, charge: customerAtFault ? charge : 0, lossCost }, summary: `Equipment back for ${event.number}: ${returned} returned, ${damaged} damaged, ${lost} lost (${name})` },
      },
      { tx },
    );
  });
  for (const ledger of ledgers) await ledger.afterCommit();
  // accounting: stock_adjustment (the damaged and lost units' cost out of inventory), after the commit.
  for (const adjustmentId of adjustments) await postStockAdjustmentSafely(adjustmentId);
  return (await allocationViews(db, eq(cateringEquipmentAllocations._id, id)))[0]!;
}

// ── The equipment page ───────────────────────────────────────────────────────────────────────

export interface EquipmentOutRow extends AllocationView {
  eventNumber: string;
  eventStatus: string;
  customerName: string | null;
  sessionName: string;
  serveDate: string;
  locationName: string | null;
  overdue: boolean;
}

/** Equipment still out (or, with `all`, every active allocation), soonest due first: the equipment page and its report. */
export async function equipmentOut(query: { locationId?: string | null; overdueOnly?: boolean; limit?: number }, actor: CateringActor): Promise<EquipmentOutRow[]> {
  requireCatering(actor, [...LOGISTICS_READERS, CATERING_LOGISTICS_KEYS.reports]);
  return equipmentOutIn(query, actor);
}

/** equipmentOut without the key check, for the viewer's branches (the report catalog checked `catering.reports` already). */
export async function equipmentOutIn(query: { locationId?: string | null; overdueOnly?: boolean; limit?: number }, actor: Pick<CateringActor, "scope">): Promise<EquipmentOutRow[]> {
  const limit = Math.min(Math.max(Math.trunc(query.limit ?? 200), 1), 500);
  const locationId = isId(query.locationId) ? query.locationId.toLowerCase() : null;
  const rows = await rowsOf(
    db,
    sql`select a.id, e.number as event_number, e.status as event_status, c.name as customer_name, s.name as session_name, s.serve_date::text as serve_date, l.name as location_name
        from ctr_equipment_allocations a
        join ctr_events e on e.id = a.event_id
        left join customers c on c.id = e.customer_id
        left join ctr_event_sessions s on s.id = a.session_id
        left join locations l on l.id = a.location_id
        where a.status = 'active' and ${scopeSql(actor, "a.location_id")}
          ${locationId ? sql`and a.location_id = ${locationId}` : sql``}
          ${query.overdueOnly ? sql`and a.due_back_at < now()` : sql``}
        order by a.due_back_at, a.id
        limit ${limit}`,
  );
  if (rows.length === 0) return [];
  const facts = new Map(rows.map((row) => [String(row.id), row]));
  const views = await allocationViews(db, inArray(cateringEquipmentAllocations._id, [...facts.keys()]));
  const now = Date.now();
  return views
    .filter((view) => view.outstanding > 0)
    .map((view) => {
      const row = facts.get(view.id)!;
      return {
        ...view,
        eventNumber: String(row.event_number ?? ""),
        eventStatus: String(row.event_status ?? ""),
        customerName: row.customer_name ? String(row.customer_name) : null,
        sessionName: String(row.session_name ?? ""),
        serveDate: String(row.serve_date ?? "").slice(0, 10),
        locationName: row.location_name ? String(row.location_name) : null,
        overdue: Date.parse(view.dueBackAt) < now,
      };
    })
    .sort((a, b) => a.dueBackAt.localeCompare(b.dueBackAt));
}

/** Stock items of a branch to pick as equipment, with their on hand (the allocate form's search; at most 30). */
export async function equipmentPicker(query: { locationId: string; q?: string | null }, actor: CateringActor): Promise<Array<{ productId: string; variantId: string | null; name: string; sku: string | null; onHand: number }>> {
  requireCatering(actor, ALLOCATORS);
  const locationId = idOrNotFound(query.locationId, "Branch not found");
  if (actor.scope.locationIds !== null && !actor.scope.locationIds.includes(locationId)) throw new NotFoundError("Branch not found");
  const q = clean(query.q);
  const pattern = q ? `%${q.replace(/[%_\\]/g, (match) => `\\${match}`)}%` : null;
  const rows = await rowsOf(
    db,
    sql`select p.id as product_id, v.id as variant_id, p.name || coalesce(' · ' || v.name, '') as name, coalesce(v.sku, p.sku) as sku,
          coalesce((select sum(sl.on_hand) from stock_levels sl where sl.product_id = p.id and sl.location_id = ${locationId}
            and (sl.variant_id = v.id or (v.id is null and sl.variant_id is null))), 0)::text as on_hand
        from products p left join product_variants v on v.product_id = p.id
        where p.kind = 'stock' and p.track_stock and p.status <> 'archived'
          ${pattern ? sql`and (p.name ilike ${pattern} or p.sku ilike ${pattern} or v.sku ilike ${pattern})` : sql``}
        order by p.name, v.name nulls first
        limit 30`,
  );
  return rows.map((row) => ({ productId: String(row.product_id), variantId: row.variant_id ? String(row.variant_id) : null, name: String(row.name), sku: row.sku ? String(row.sku) : null, onHand: num(row.on_hand) }));
}
