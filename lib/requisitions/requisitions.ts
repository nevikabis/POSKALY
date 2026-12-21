import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { locations, productVariants, products, purchaseOrders, purchaseRequisitionLines, purchaseRequisitionOrders, purchaseRequisitions, type RequisitionStatus } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { AuthorizationError, ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "../api/errors";
import { hasPermission } from "../access/permissions";
import { canAccessLocation, type LocationScope } from "../access/scope";
import { audit, auditCreate, type AuditContext } from "../audit";
import { isValidId, newId } from "../ids";
import { nextDocumentNumber, prepareDocumentNumber } from "@/lib/port-shims/numbering";
import { createPurchaseOrder } from "../purchasing/purchase-orders";
import { normalizeInventorySettings } from "../settings/sections/inventory";
import { getSettingsLean } from "../settings/settings-store";
import {
  conversionProblems,
  deciderProblem,
  matchOrderLines,
  mayOrderFrom,
  remainingOf,
  requisitionInputProblems,
  roundQty,
  statusAfterOrdering,
  type RequisitionInput,
} from "./requisition-rules";

/**
 * BT W3 Wholesale (D-765; 00-shared "requisition"): a branch's purchase requisition, approved by someone else, then turned
 * into purchase orders, in part and into several. Settings → Inventory "Purchase requisitions" switches it (a shared
 * feature, on for wholesale; off: every write is 400).
 *
 *   raise          inventory.view, at a branch the person works at
 *   approve/reject purchasing.approve_requisition, never on one's own request
 *   order          purchasing.create (purchase-orders.ts makes the order and checks the rest: the supplier, the branch,
 *                  sending and its approval)
 *
 * Ordering reserves the quantities first (the requisition and its lines locked: two people ordering the same line cannot
 * both take it), then makes the purchase order with the conversion's key as its request key, then names the order and its
 * lines on the reservations. An order that could not be made gives the quantities back; a conversion retried with the same
 * key finds what the first made (the order's request key returns the same order).
 */

export const REQUISITIONS_OFF_MESSAGE = "Purchase requisitions are switched off in Settings → Inventory";
export const REQUISITION_RAISE_PERMISSION = "inventory.view";
export const REQUISITION_APPROVE_PERMISSION = "purchasing.approve_requisition";
const NUMBER_KIND = "requisition";
const NUMBER_PREFIX = "REQ-";

export interface RequisitionViewer {
  userId: string;
  name: string;
  permissions: readonly string[];
  scope: LocationScope;
}

export interface RequisitionActor extends RequisitionViewer {
  audit: AuditContext;
}

export interface RequisitionView {
  id: string;
  number: string;
  location: { id: string; name: string };
  status: RequisitionStatus;
  neededBy: string | null;
  reason: string | null;
  requestedBy: { id: string; name: string | null };
  decidedBy: { id: string; name: string | null } | null;
  decidedAt: string | null;
  decisionNote: string | null;
  lines: Array<{ id: string; productId: string; variantId: string | null; name: string; qty: number; orderedQty: number; remainingQty: number; note: string | null }>;
  orders: Array<{ purchaseOrderId: string; number: string; status: string; lines: Array<{ requisitionLineId: string; purchaseOrderLineId: string; qty: number }> }>;
  can: { approve: boolean; order: boolean; cancel: boolean };
  createdAt: string;
}

export async function requisitionsOn(): Promise<boolean> {
  return normalizeInventorySettings((await getSettingsLean()).inventory).requisitions;
}

async function separateApproverOn(): Promise<boolean> {
  return normalizeInventorySettings((await getSettingsLean()).inventory).separateApprover;
}

async function assertRequisitionsOn(): Promise<void> {
  if (!(await requisitionsOn())) throw new ValidationError(REQUISITIONS_OFF_MESSAGE);
}

type RequisitionRow = typeof purchaseRequisitions.$inferSelect;

async function requisitionRow(id: string, viewer: RequisitionViewer): Promise<RequisitionRow> {
  if (!isValidId(id)) throw new NotFoundError("Requisition");
  const [row] = await db.select().from(purchaseRequisitions).where(eq(purchaseRequisitions._id, id.toLowerCase())).limit(1);
  // Another branch's request is not found (not forbidden): its existence is not the viewer's to know.
  if (!row || !canAccessLocation(viewer.scope, row.locationId)) throw new NotFoundError("Requisition");
  return row;
}

async function viewOf(row: RequisitionRow, viewer: RequisitionViewer): Promise<RequisitionView> {
  const [lines, links, [location]] = await Promise.all([
    db
      .select({ line: purchaseRequisitionLines, productName: products.name, variantName: productVariants.name })
      .from(purchaseRequisitionLines)
      .innerJoin(products, eq(products._id, purchaseRequisitionLines.productId))
      .leftJoin(productVariants, eq(productVariants._id, purchaseRequisitionLines.variantId))
      .where(eq(purchaseRequisitionLines.requisitionId, row._id))
      .orderBy(asc(purchaseRequisitionLines.position)),
    db
      .select({ link: purchaseRequisitionOrders, number: purchaseOrders.number, status: purchaseOrders.status })
      .from(purchaseRequisitionOrders)
      .innerJoin(purchaseOrders, eq(purchaseOrders._id, purchaseRequisitionOrders.purchaseOrderId))
      .where(and(eq(purchaseRequisitionOrders.requisitionId, row._id), eq(purchaseRequisitionOrders.status, "linked")))
      .orderBy(asc(purchaseRequisitionOrders.createdAt)),
    db.select({ name: locations.name }).from(locations).where(eq(locations._id, row.locationId)).limit(1),
  ]);
  const orders = new Map<string, RequisitionView["orders"][number]>();
  for (const { link, number, status } of links) {
    const order = orders.get(link.purchaseOrderId!) ?? { purchaseOrderId: link.purchaseOrderId!, number, status, lines: [] };
    order.lines.push({ requisitionLineId: link.requisitionLineId, purchaseOrderLineId: link.purchaseOrderLineId!, qty: link.qty });
    orders.set(link.purchaseOrderId!, order);
  }
  const mine = viewer.userId.toLowerCase() === row.requestedBy;
  const approvalAllowed = !mine || !(await separateApproverOn());
  const nothingOrdered = lines.every(({ line }) => !(line.orderedQty > 0));
  return {
    id: row._id,
    number: row.number,
    location: { id: row.locationId, name: location?.name ?? "" },
    status: row.status,
    neededBy: row.neededBy ?? null,
    reason: row.reason ?? null,
    requestedBy: { id: row.requestedBy, name: row.requestedByName ?? null },
    decidedBy: row.decidedBy ? { id: row.decidedBy, name: row.decidedByName ?? null } : null,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    decisionNote: row.decisionNote ?? null,
    lines: lines.map(({ line, productName, variantName }) => ({
      id: line._id,
      productId: line.productId,
      variantId: line.variantId ?? null,
      name: variantName ? `${productName} (${variantName})` : productName,
      qty: line.qty,
      orderedQty: line.orderedQty,
      remainingQty: remainingOf(line),
      note: line.note ?? null,
    })),
    orders: [...orders.values()],
    can: {
      approve: row.status === "pending" && approvalAllowed && hasPermission(viewer.permissions, REQUISITION_APPROVE_PERMISSION),
      order: mayOrderFrom(row.status) && hasPermission(viewer.permissions, "purchasing.create"),
      cancel: (row.status === "pending" || (row.status === "approved" && nothingOrdered)) && (mine || hasPermission(viewer.permissions, REQUISITION_APPROVE_PERMISSION)),
    },
    createdAt: row.createdAt.toISOString(),
  };
}

const ownKey = (viewer: RequisitionViewer, key: string | null | undefined) => {
  const trimmed = key?.trim();
  return trimmed ? `${viewer.userId}:${trimmed}`.slice(0, 200) : null;
};

/** Raises a requisition at a branch. 400 for a bad line or a product not found; 403 at a branch the person does not work at. */
export async function createRequisition(input: RequisitionInput & { requestKey?: string | null }, actor: RequisitionActor): Promise<RequisitionView> {
  await assertRequisitionsOn();
  if (!hasPermission(actor.permissions, REQUISITION_RAISE_PERMISSION)) throw new AuthorizationError("You cannot raise requisitions");
  if (!isValidId(actor.userId)) throw new AuthorizationError("Sign in as a member of the team to raise a requisition");
  const errors = requisitionInputProblems(input);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const locationId = input.locationId.toLowerCase();
  if (!canAccessLocation(actor.scope, locationId)) throw new AuthorizationError("You do not work at this branch");
  const requestKey = ownKey(actor, input.requestKey);
  if (requestKey) {
    const [existing] = await db.select().from(purchaseRequisitions).where(eq(purchaseRequisitions.requestKey, requestKey)).limit(1);
    if (existing) return viewOf(existing, actor);
  }
  const [location] = await db.select({ id: locations._id }).from(locations).where(eq(locations._id, locationId)).limit(1);
  if (!location) throw new ValidationError({ locationId: ["Choose a branch"] });
  const productIds = [...new Set(input.lines.map((line) => line.productId.toLowerCase()))];
  const found = await db.select({ id: products._id }).from(products).where(inArray(products._id, productIds));
  if (found.length !== productIds.length) throw new ValidationError({ lines: ["A product was not found"] });
  await prepareDocumentNumber({ kind: NUMBER_KIND, prefix: NUMBER_PREFIX, seedFrom: { column: purchaseRequisitions.number } });
  const id = newId();
  let number = "";
  try {
    await withTransaction("requisition.create", async (tx) => {
      number = await nextDocumentNumber({ kind: NUMBER_KIND, prefix: NUMBER_PREFIX, seedFrom: { column: purchaseRequisitions.number }, tx });
      const now = new Date();
      await tx.insert(purchaseRequisitions).values({
        _id: id,
        number,
        locationId,
        status: "pending",
        neededBy: input.neededBy || null,
        reason: input.reason?.trim() || null,
        requestedBy: actor.userId.toLowerCase(),
        requestedByName: actor.name || null,
        requestKey,
        createdAt: now,
        updatedAt: now,
      });
      await tx.insert(purchaseRequisitionLines).values(
        input.lines.map((line, position) => ({
          _id: newId(),
          requisitionId: id,
          position,
          productId: line.productId.toLowerCase(),
          variantId: line.variantId ? line.variantId.toLowerCase() : null,
          qty: roundQty(line.qty),
          orderedQty: 0,
          note: line.note?.trim() || null,
          createdAt: now,
        })),
      );
    });
  } catch (error) {
    if (requestKey && isUniqueViolation(error)) {
      const [winner] = await db.select().from(purchaseRequisitions).where(eq(purchaseRequisitions.requestKey, requestKey)).limit(1);
      if (winner) return viewOf(winner, actor);
    }
    throw error;
  }
  await auditCreate(actor.audit, "purchase", id, { kind: "purchase_requisition", lines: input.lines.length, neededBy: input.neededBy ?? null }, number);
  return viewOf(await requisitionRow(id, actor), actor);
}

export async function listRequisitions(
  query: { status?: RequisitionStatus | "all" | "open"; locationId?: string },
  viewer: RequisitionViewer,
): Promise<{ requisitions: Array<Pick<RequisitionView, "id" | "number" | "location" | "status" | "neededBy" | "requestedBy" | "createdAt"> & { lines: number; remainingQty: number; remainingLines: number }> }> {
  // BT merge 2: reading stays open with the switch off (the history is kept); raising, deciding and ordering need it on.
  const status = query.status ?? "all";
  const scoped = viewer.scope.locationIds;
  const rows = await db
    .select({
      row: purchaseRequisitions,
      locationName: locations.name,
      lines: sql<number>`(select count(*)::int from ${purchaseRequisitionLines} l where l.requisition_id = ${purchaseRequisitions._id})`,
      remaining: sql<string>`(select coalesce(sum(l.qty - l.ordered_qty), 0) from ${purchaseRequisitionLines} l where l.requisition_id = ${purchaseRequisitions._id})`,
      remainingLines: sql<number>`(select count(*)::int from ${purchaseRequisitionLines} l where l.requisition_id = ${purchaseRequisitions._id} and l.qty > l.ordered_qty)`,
    })
    .from(purchaseRequisitions)
    .leftJoin(locations, eq(locations._id, purchaseRequisitions.locationId))
    .where(
      and(
        status === "open" ? inArray(purchaseRequisitions.status, ["pending", "approved", "partly_ordered"]) : status !== "all" ? eq(purchaseRequisitions.status, status) : undefined,
        query.locationId && isValidId(query.locationId) ? eq(purchaseRequisitions.locationId, query.locationId.toLowerCase()) : undefined,
        scoped ? inArray(purchaseRequisitions.locationId, scoped.length ? [...scoped] : ["-"]) : undefined,
      ),
    )
    .orderBy(desc(purchaseRequisitions.createdAt), desc(sql`${purchaseRequisitions._id} collate "C"`))
    .limit(500);
  return {
    requisitions: rows.map(({ row, locationName, lines, remaining, remainingLines }) => ({
      id: row._id,
      number: row.number,
      location: { id: row.locationId, name: locationName ?? "" },
      status: row.status,
      neededBy: row.neededBy ?? null,
      requestedBy: { id: row.requestedBy, name: row.requestedByName ?? null },
      createdAt: row.createdAt.toISOString(),
      lines: Number(lines) || 0,
      remainingQty: roundQty(Number(remaining) || 0),
      remainingLines,
    })),
  };
}

export async function getRequisition(id: string, viewer: RequisitionViewer): Promise<RequisitionView> {
  return viewOf(await requisitionRow(id, viewer), viewer);
}

/** Approves or rejects a pending requisition. 403 for one's own request or without the permission; 409 once decided. */
export async function decideRequisition(id: string, decision: "approve" | "reject", note: string | null | undefined, actor: RequisitionActor): Promise<RequisitionView> {
  await assertRequisitionsOn();
  if (!hasPermission(actor.permissions, REQUISITION_APPROVE_PERMISSION)) throw new AuthorizationError("You cannot approve requisitions");
  const row = await requisitionRow(id, actor);
  const refusal = deciderProblem(row.requestedBy, isValidId(actor.userId) ? actor.userId : null, await separateApproverOn());
  if (refusal) throw new AuthorizationError(refusal);
  if (row.status !== "pending") throw new ConflictError(`This requisition was already ${row.status.replace("_", " ")}`);
  if (note && note.length > 500) throw new ValidationError({ note: ["At most 500 characters"] });
  const to = decision === "approve" ? "approved" : "rejected";
  const now = new Date();
  const [moved] = await db
    .update(purchaseRequisitions)
    .set({ status: to, decidedBy: actor.userId.toLowerCase(), decidedByName: actor.name || null, decidedAt: now, decisionNote: note?.trim() || null, updatedAt: now })
    .where(and(eq(purchaseRequisitions._id, row._id), eq(purchaseRequisitions.status, "pending")))
    .returning({ id: purchaseRequisitions._id });
  if (!moved) throw new ConflictError("This requisition changed meanwhile");
  await audit(actor.audit, {
    action: decision === "approve" ? "APPROVAL" : "REJECTION",
    resource: "purchase",
    resourceId: row._id,
    resourceName: row.number,
    changes: { before: { status: row.status }, after: { status: to }, fields: ["status"], summary: `Requisition ${row.number} ${to}` },
  });
  return viewOf(await requisitionRow(row._id, actor), actor);
}

/** Cancels a pending requisition, or an approved one nothing was ordered from (its requester or an approver). */
export async function cancelRequisition(id: string, note: string | null | undefined, actor: RequisitionActor): Promise<RequisitionView> {
  await assertRequisitionsOn();
  const row = await requisitionRow(id, actor);
  const mine = actor.userId.toLowerCase() === row.requestedBy;
  if (!mine && !hasPermission(actor.permissions, REQUISITION_APPROVE_PERMISSION)) throw new AuthorizationError("Only its requester or an approver cancels a requisition");
  await withTransaction("requisition.cancel", async (tx) => {
    const [locked] = await tx.select().from(purchaseRequisitions).where(eq(purchaseRequisitions._id, row._id)).for("update");
    const lines = await tx.select({ orderedQty: purchaseRequisitionLines.orderedQty }).from(purchaseRequisitionLines).where(eq(purchaseRequisitionLines.requisitionId, row._id));
    const ordered = lines.some((line) => line.orderedQty > 0);
    if (!locked || !(locked.status === "pending" || (locked.status === "approved" && !ordered))) throw new ConflictError("Only a requisition nothing was ordered from can be cancelled");
    await tx.update(purchaseRequisitions).set({ status: "cancelled", decisionNote: note?.trim() || locked.decisionNote, updatedAt: new Date() }).where(eq(purchaseRequisitions._id, row._id));
  });
  await audit(actor.audit, { action: "STATUS_CHANGE", resource: "purchase", resourceId: row._id, resourceName: row.number, changes: { before: { status: row.status }, after: { status: "cancelled" }, fields: ["status"], summary: `Requisition ${row.number} cancelled` } });
  return viewOf(await requisitionRow(row._id, actor), actor);
}

export interface ConvertRequisitionInput {
  supplierId: string;
  lines: ReadonlyArray<{ lineId: string; qty: number; unitCost: number }>;
  expectedDate?: Date | null;
  send?: boolean;
  note?: string;
  /** The conversion's key: a retry with it returns what the first made. */
  conversionKey?: string | null;
}

async function release(conversionKey: string): Promise<void> {
  await withTransaction("requisition.convert.release", async (tx) => {
    const reserved = await tx
      .update(purchaseRequisitionOrders)
      .set({ status: "released", updatedAt: new Date() })
      .where(and(eq(purchaseRequisitionOrders.conversionKey, conversionKey), eq(purchaseRequisitionOrders.status, "reserved")))
      .returning();
    for (const link of reserved) {
      await tx
        .update(purchaseRequisitionLines)
        .set({ orderedQty: sql`greatest(0, ${purchaseRequisitionLines.orderedQty} - ${link.qty})` })
        .where(eq(purchaseRequisitionLines._id, link.requisitionLineId));
    }
    const requisitionId = reserved[0]?.requisitionId;
    if (requisitionId) {
      const lines = await tx.select().from(purchaseRequisitionLines).where(eq(purchaseRequisitionLines.requisitionId, requisitionId));
      await tx.update(purchaseRequisitions).set({ status: statusAfterOrdering(lines), updatedAt: new Date() }).where(eq(purchaseRequisitions._id, requisitionId));
    }
  });
}

/**
 * Turns part or all of an approved requisition into one purchase order with one supplier. Call it again (another
 * supplier, the rest of the lines) for more orders. 400 above what is left of a line; 409 while not approved.
 */
export async function convertRequisitionToOrder(
  id: string,
  input: ConvertRequisitionInput,
  actor: RequisitionActor,
): Promise<{ requisition: RequisitionView; purchaseOrder: { id: string; number: string; status: string } }> {
  await assertRequisitionsOn();
  if (!hasPermission(actor.permissions, "purchasing.create")) throw new AuthorizationError("You cannot create purchase orders");
  const row = await requisitionRow(id, actor);
  if (!isValidId(input.supplierId)) throw new ValidationError({ supplierId: ["Choose a supplier"] });
  const conversionKey = ownKey(actor, input.conversionKey) ?? `${actor.userId}:${newId()}`;
  const requested = input.lines.map((line) => ({ lineId: String(line.lineId).toLowerCase(), qty: roundQty(line.qty), unitCost: Number(line.unitCost) }));
  if (requested.some((line) => !Number.isFinite(line.unitCost) || line.unitCost < 0)) throw new ValidationError({ lines: ["Each line needs a unit cost of 0 or more"] });

  const existing = await db.select().from(purchaseRequisitionOrders).where(eq(purchaseRequisitionOrders.conversionKey, conversionKey));
  if (existing.length === 0) {
    await withTransaction("requisition.convert.reserve", async (tx) => {
      const [locked] = await tx.select().from(purchaseRequisitions).where(eq(purchaseRequisitions._id, row._id)).for("update");
      if (!locked || !mayOrderFrom(locked.status)) throw new ConflictError(locked?.status === "pending" ? "Approve the requisition before ordering it" : `This requisition is ${locked?.status ?? "gone"}`);
      const lines = await tx.select().from(purchaseRequisitionLines).where(eq(purchaseRequisitionLines.requisitionId, row._id)).for("update");
      const errors = conversionProblems(lines, requested);
      if (Object.keys(errors).length) throw new ValidationError(errors);
      const now = new Date();
      await tx.insert(purchaseRequisitionOrders).values(
        requested.map((line) => ({ _id: newId(), requisitionId: row._id, requisitionLineId: line.lineId, conversionKey, qty: line.qty, status: "reserved" as const, createdBy: actor.userId.toLowerCase(), createdAt: now, updatedAt: now })),
      );
      for (const line of requested) {
        await tx.update(purchaseRequisitionLines).set({ orderedQty: sql`${purchaseRequisitionLines.orderedQty} + ${line.qty}` }).where(eq(purchaseRequisitionLines._id, line.lineId));
      }
      const after = lines.map((line) => ({ ...line, orderedQty: roundQty(line.orderedQty + (requested.find((entry) => entry.lineId === line._id)?.qty ?? 0)) }));
      await tx.update(purchaseRequisitions).set({ status: statusAfterOrdering(after), updatedAt: now }).where(eq(purchaseRequisitions._id, row._id));
    });
  } else if (existing.some((link) => link.requisitionId !== row._id)) {
    throw new ConflictError("This key was used for another requisition");
  } else if (existing.every((link) => link.status === "released")) {
    throw new ConflictError("This conversion could not make its order; order again with a new key");
  }

  const links = await db.select().from(purchaseRequisitionOrders).where(eq(purchaseRequisitionOrders.conversionKey, conversionKey)).orderBy(asc(purchaseRequisitionOrders.createdAt), asc(purchaseRequisitionOrders._id));
  const lineRows = await db.select().from(purchaseRequisitionLines).where(eq(purchaseRequisitionLines.requisitionId, row._id));
  const costOf = new Map(requested.map((line) => [line.lineId, line.unitCost]));
  const wanted = links.map((link) => {
    const line = lineRows.find((entry) => entry._id === link.requisitionLineId)!;
    return { productId: line.productId, variantId: line.variantId ?? null, quantity: link.qty, unitCost: costOf.get(link.requisitionLineId) ?? 0 };
  });
  let order: Awaited<ReturnType<typeof createPurchaseOrder>>;
  try {
    order = await createPurchaseOrder(
      {
        supplierId: input.supplierId.toLowerCase(),
        locationId: row.locationId,
        expectedDate: input.expectedDate ?? (row.neededBy ? new Date(`${row.neededBy}T00:00:00.000Z`) : null),
        pricesIncludeTax: false,
        note: input.note?.trim() || `From requisition ${row.number}`,
        send: input.send === true,
        lines: wanted.map((line) => ({ productId: line.productId, variantId: line.variantId, quantity: line.quantity, unitCost: line.unitCost })),
        requestKey: `requisition:${conversionKey}`.slice(0, 200),
      },
      actor,
    );
  } catch (error) {
    if (links.some((link) => link.status === "reserved")) await release(conversionKey);
    throw error;
  }
  const matched = matchOrderLines(wanted, order.lines.map((line) => ({ id: line.id, productId: line.productId, variantId: line.variantId })));
  await withTransaction("requisition.convert.link", async (tx) => {
    for (const [index, link] of links.entries()) {
      if (link.status !== "reserved") continue;
      await tx
        .update(purchaseRequisitionOrders)
        .set({ status: matched[index] ? "linked" : "released", purchaseOrderId: order.id, purchaseOrderLineId: matched[index], updatedAt: new Date() })
        .where(and(eq(purchaseRequisitionOrders._id, link._id), eq(purchaseRequisitionOrders.status, "reserved")));
      if (!matched[index]) {
        await tx.update(purchaseRequisitionLines).set({ orderedQty: sql`greatest(0, ${purchaseRequisitionLines.orderedQty} - ${link.qty})` }).where(eq(purchaseRequisitionLines._id, link.requisitionLineId));
      }
    }
    const lines = await tx.select().from(purchaseRequisitionLines).where(eq(purchaseRequisitionLines.requisitionId, row._id));
    await tx.update(purchaseRequisitions).set({ status: statusAfterOrdering(lines), updatedAt: new Date() }).where(eq(purchaseRequisitions._id, row._id));
  });
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "purchase",
    resourceId: row._id,
    resourceName: row.number,
    changes: { after: { purchaseOrder: order.number, lines: links.length }, fields: ["orderedQty"], summary: `Requisition ${row.number} ordered on ${order.number}` },
  });
  return { requisition: await viewOf(await requisitionRow(row._id, actor), actor), purchaseOrder: { id: order.id, number: order.number, status: order.status } };
}
