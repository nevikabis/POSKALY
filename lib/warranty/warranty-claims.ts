import { and, desc, eq, ilike, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  customers,
  goodsReceiptLines,
  goodsReceipts,
  products,
  productVariants,
  saleReturnLines,
  saleReturns,
  sales,
  stockLevels,
  stockSerialEvents,
  stockSerials,
  suppliers,
  warrantyClaimEvents,
  warrantyClaims,
  type WarrantyClaimStatus,
  type WarrantyFaultyState,
} from "@/lib/pg/schema";
import { inStockTransaction, withTransaction, type Tx } from "@/lib/pg/transaction";
import { hasPermission } from "@/lib/access/permissions";
import { assertLocationAccess, canAccessLocation } from "@/lib/access/scope";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { likeContains } from "@/lib/api/validate";
import { audit, auditCreate } from "@/lib/audit";
import { postStockAdjustmentSafely } from "@/lib/accounting/post-events";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { isValidId, newId } from "@/lib/ids";
import { recordAppliedAdjustment } from "@/lib/inventory/adjustments";
import type { InventoryActor, InventoryViewer } from "@/lib/inventory/inventory-actor";
import { normalizeSerial } from "@/lib/inventory/serial-rules";
import type { SerialEventKind, SerialRefType, SerialStatus } from "@/lib/inventory/serial-values";
import { reserveStock, releaseStock } from "@/lib/inventory/stock-ledger-reservations";
import { idOf, locationNames } from "@/lib/inventory/stock-db";
import { applyStockMovements, type StockLedgerResult } from "@/lib/inventory/stock-ledger";
import { isKnownCost } from "@/lib/inventory/stock-math";
import { createPurchaseReturn } from "@/lib/purchasing/purchase-returns";
import { readSale, type SaleRecord } from "@/lib/sales/sale-record";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { canMoveClaim, claimWarrantyUntil, isInWarranty, OPEN_WARRANTY_STATUSES, warrantyDaysLeft } from "./warranty-rules";

/**
 * posify-cloud (CG-44, D-497): warranty claims. A customer brings back a unit
 * sold (found from its sale line, or its serial number): the claim says
 * whether it is in warranty from the sale's day, records the fault and the
 * unit's condition, and is numbered (`WC-…`, Settings → Numbering) in its own
 * transaction. Every step is a row of `warranty_claim_events` with its note,
 * and audited.
 *
 * - **With supplier**: the unit went to a supplier for repair (named).
 * - **Repaired / Rejected**: nothing moves; the unit then goes back to the
 *   customer (`returned`).
 * - **Replaced**: a new unit leaves stock through the single stock writer
 *   (`warranty`, at the branch's average cost, or under FIFO its layers'),
 *   the faulty unit comes in at that same cost (so the books hold the same
 *   value) and is reserved under
 *   the claim (holder `warranty_claim`: `available = on_hand − reserved`,
 *   reserved seam 3), never sold; a serial unit takes the status `faulty`, the
 *   new one is sold to the customer with the rest of the old one's warranty.
 *   The faulty unit later goes back to its supplier (a purchase return of the
 *   receipt line it came on, purchasing's own path, which books the credit),
 *   is written off (an applied stock adjustment, reason damaged, posted by the
 *   adjustment's own event), or is restocked once repaired.
 * - **Refunded**: through the sale's return (the existing return and refund
 *   path, its money and its stock): the claim names the return.
 *
 * A replacement or a refund of a claim out of warranty is goodwill and needs a
 * reason. A rejected claim moves nothing.
 */

export type WarrantyActor = InventoryActor;

export interface WarrantyClaimEventView {
  id: string;
  kind: "status" | "note" | "faulty";
  fromStatus: WarrantyClaimStatus | null;
  toStatus: WarrantyClaimStatus | null;
  faultyState: WarrantyFaultyState | null;
  note: string | null;
  byName: string | null;
  at: string;
}

export interface WarrantyClaimView {
  id: string;
  number: string;
  status: WarrantyClaimStatus;
  location: { id: string; name: string };
  customer: { id: string | null; name: string | null; phone: string | null };
  sale: { id: string; number: string | null; lineId: string | null; soldAt: string | null } | null;
  item: { productId: string; variantId: string | null; name: string; variantName: string | null; sku: string | null };
  serial: string | null;
  warrantyUntil: string | null;
  inWarranty: boolean;
  /** Days of warranty left today (negative: since it ended); null without a warranty. */
  daysLeft: number | null;
  fault: string;
  condition: string | null;
  supplier: { id: string; name: string } | null;
  goodwillNote: string | null;
  replacementSerial: string | null;
  faultyState: WarrantyFaultyState | null;
  purchaseReturnId: string | null;
  adjustmentId: string | null;
  saleReturnId: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  events: WarrantyClaimEventView[];
  can: { move: WarrantyClaimStatus[]; replace: boolean; refund: boolean; faulty: boolean; note: boolean };
}

export interface WarrantyClaimListRow {
  id: string;
  number: string;
  status: WarrantyClaimStatus;
  location: { id: string; name: string };
  customerName: string | null;
  itemName: string;
  serial: string | null;
  inWarranty: boolean;
  faultyState: WarrantyFaultyState | null;
  createdAt: string;
}

type ClaimRow = typeof warrantyClaims.$inferSelect;

const iso = (value: Date | null | undefined) => (value ? value.toISOString() : null);
const trimmed = (value: unknown, max: number) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null);

async function today(): Promise<{ day: string; timeZone: string }> {
  const timeZone = resolveTimeZone((await getSettingsLean()).general?.timezone);
  return { day: businessDay(new Date(), timeZone), timeZone };
}

function requireWarranty(actor: Pick<InventoryViewer, "permissions">): void {
  if (!hasPermission(actor.permissions, "inventory.warranty")) throw new AuthorizationError("You cannot handle warranty claims");
}

function requireSeeing(viewer: Pick<InventoryViewer, "permissions">): void {
  if (!hasPermission(viewer.permissions, "inventory.warranty") && !hasPermission(viewer.permissions, "inventory.view")) {
    throw new AuthorizationError("You cannot see warranty claims");
  }
}

async function loadClaim(id: string, viewer: Pick<InventoryViewer, "scope">, executor: Pick<Tx, "select"> = db, lock = false): Promise<ClaimRow> {
  if (!isValidId(id)) throw new NotFoundError("Warranty claim");
  const query = executor.select().from(warrantyClaims).where(eq(warrantyClaims._id, idOf(id)));
  const [row] = lock ? await query.for("update").limit(1) : await query.limit(1);
  if (!row || !canAccessLocation(viewer.scope, row.locationId)) throw new NotFoundError("Warranty claim");
  return row;
}

async function addEvent(
  tx: Pick<Tx, "insert">,
  claimId: string,
  event: { kind: "status" | "note" | "faulty"; from?: WarrantyClaimStatus | null; to?: WarrantyClaimStatus | null; faultyState?: WarrantyFaultyState | null; note?: string | null },
  actor: { userId: string; name: string },
  at: Date,
): Promise<void> {
  await tx.insert(warrantyClaimEvents).values({
    _id: newId(),
    claimId,
    kind: event.kind,
    fromStatus: event.from ?? null,
    toStatus: event.to ?? null,
    faultyState: event.faultyState ?? null,
    note: event.note?.trim().slice(0, 1000) || null,
    byUserId: isValidId(actor.userId) ? actor.userId : null,
    byName: actor.name.slice(0, 120) || null,
    at,
  });
}

// ---------------------------------------------------------------------------
// Lookup: a unit's warranty before a claim is opened
// ---------------------------------------------------------------------------

export interface WarrantyLookupLine {
  saleId: string;
  saleNumber: string;
  saleLineId: string;
  soldAt: string;
  locationId: string;
  customer: { id: string | null; name: string | null };
  productId: string;
  variantId: string | null;
  name: string;
  qty: number;
  serial: string | null;
  warrantyUntil: string | null;
  inWarranty: boolean;
  daysLeft: number | null;
  openClaim: { id: string; number: string } | null;
}

async function productMonths(ids: readonly string[]): Promise<Map<string, number | null>> {
  if (ids.length === 0) return new Map();
  const rows = await db.select({ id: products._id, months: products.warrantyMonths }).from(products).where(inArray(products._id, [...new Set(ids)]));
  return new Map(rows.map((row) => [row.id, row.months]));
}

/** The sold units of a sale (each line; a serial line once per unit), or the one unit a serial number names, with their warranty today. */
export async function lookupWarranty(query: { saleNumber?: string; saleId?: string; serial?: string }, viewer: InventoryViewer): Promise<WarrantyLookupLine[]> {
  requireSeeing(viewer);
  const { day, timeZone } = await today();
  let sale: SaleRecord | null = null;
  let onlySerial: string | null = null;
  if (query.serial) {
    const serial = normalizeSerial(query.serial);
    const [event] = await db
      .select({ saleId: stockSerialEvents.refId, serial: stockSerials.serial })
      .from(stockSerials)
      .innerJoin(stockSerialEvents, and(eq(stockSerialEvents.serialId, stockSerials._id), eq(stockSerialEvents.kind, "sold"), eq(stockSerialEvents.refType, "sale")))
      .where(and(or(eq(stockSerials.serial, serial), eq(stockSerials.serial2, serial)), eq(stockSerials.status, "sold")))
      .orderBy(desc(stockSerialEvents.at))
      .limit(1);
    if (!event?.saleId) return [];
    sale = await readSale(event.saleId);
    onlySerial = event.serial;
  } else if (query.saleId && isValidId(query.saleId)) {
    sale = await readSale(idOf(query.saleId));
  } else if (query.saleNumber?.trim()) {
    const [row] = await db.select({ id: sales._id }).from(sales).where(eq(sales.number, query.saleNumber.trim().toUpperCase())).limit(1);
    sale = row ? await readSale(row.id) : null;
  }
  if (!sale || !canAccessLocation(viewer.scope, String(sale.locationId))) return [];
  if (sale.status === "voided") return [];

  const lines = sale.lines.filter((line) => line.productId && (line.kind === "stock" || line.kind === undefined));
  const months = await productMonths(lines.map((line) => line.productId));
  const serials = await db
    .select({ serial: stockSerials.serial, lineId: stockSerialEvents.refLineId, warrantyUntil: stockSerials.warrantyUntil, status: stockSerials.status })
    .from(stockSerials)
    .innerJoin(stockSerialEvents, and(eq(stockSerialEvents.serialId, stockSerials._id), eq(stockSerialEvents.kind, "sold"), eq(stockSerialEvents.refType, "sale"), eq(stockSerialEvents.refId, String(sale._id))))
    .where(eq(stockSerials.status, "sold"));
  const open = await db
    .select({ id: warrantyClaims._id, number: warrantyClaims.number, saleLineId: warrantyClaims.saleLineId, serial: warrantyClaims.serial })
    .from(warrantyClaims)
    .where(and(eq(warrantyClaims.saleId, String(sale._id)), inArray(warrantyClaims.status, [...OPEN_WARRANTY_STATUSES])));
  const soldDay = businessDay(sale.soldAt, timeZone);
  const out: WarrantyLookupLine[] = [];
  for (const line of lines) {
    const base = {
      saleId: String(sale._id),
      saleNumber: sale.number,
      saleLineId: String(line._id),
      soldAt: sale.soldAt.toISOString(),
      locationId: String(sale.locationId),
      customer: { id: sale.customerId ?? null, name: sale.customerName ?? null },
      productId: line.productId,
      variantId: line.variantId ?? null,
      name: line.variantName ? `${line.productName} / ${line.variantName}` : line.productName || line.name,
    };
    const units = serials.filter((unit) => unit.lineId === String(line._id) && (!onlySerial || unit.serial === onlySerial));
    if (units.length > 0) {
      for (const unit of units) {
        const until = claimWarrantyUntil({ serialWarrantyUntil: unit.warrantyUntil, soldDay, warrantyMonths: months.get(line.productId) });
        const claim = open.find((entry) => entry.serial === unit.serial);
        out.push({ ...base, qty: 1, serial: unit.serial, warrantyUntil: until, inWarranty: isInWarranty(until, day), daysLeft: warrantyDaysLeft(until, day), openClaim: claim ? { id: claim.id, number: claim.number } : null });
      }
      continue;
    }
    if (onlySerial) continue;
    const until = claimWarrantyUntil({ soldDay, warrantyMonths: months.get(line.productId) });
    const claim = open.find((entry) => entry.saleLineId === String(line._id) && !entry.serial);
    out.push({ ...base, qty: line.qty, serial: null, warrantyUntil: until, inWarranty: isInWarranty(until, day), daysLeft: warrantyDaysLeft(until, day), openClaim: claim ? { id: claim.id, number: claim.number } : null });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Open a claim
// ---------------------------------------------------------------------------

export interface OpenWarrantyClaimInput {
  saleId?: string | null;
  saleLineId?: string | null;
  serial?: string | null;
  /** A unit with no sale on record: the item alone (never in warranty). */
  productId?: string | null;
  variantId?: string | null;
  /** Where it is taken in; the sale's branch when absent. */
  locationId?: string | null;
  customerId?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  fault: string;
  condition?: string | null;
  requestKey?: string;
}

export async function openWarrantyClaim(input: OpenWarrantyClaimInput, actor: WarrantyActor): Promise<WarrantyClaimView> {
  requireWarranty(actor);
  const fault = trimmed(input.fault, 1000);
  if (!fault) throw new ValidationError({ fault: ["Say what is wrong with it"] });
  if (input.requestKey) {
    const [existing] = await db.select({ id: warrantyClaims._id }).from(warrantyClaims).where(eq(warrantyClaims.requestKey, input.requestKey)).limit(1);
    if (existing) return getWarrantyClaim(existing.id, actor);
  }
  const { day, timeZone } = await today();

  let sale: SaleRecord | null = null;
  let line: SaleRecord["lines"][number] | null = null;
  let serialRow: { id: string; serial: string; warrantyUntil: string | null; productId: string; variantId: string | null } | null = null;
  if (input.serial?.trim()) {
    const serial = normalizeSerial(input.serial);
    const [unit] = await db
      .select({ id: stockSerials._id, serial: stockSerials.serial, warrantyUntil: stockSerials.warrantyUntil, productId: stockSerials.productId, variantId: stockSerials.variantId, status: stockSerials.status })
      .from(stockSerials)
      .where(or(eq(stockSerials.serial, serial), eq(stockSerials.serial2, serial)))
      .limit(1);
    if (!unit) throw new ValidationError({ serial: ["No unit with this serial number was sold here"] });
    if (unit.status !== "sold") throw new ValidationError({ serial: ["This unit is not with a customer"] });
    serialRow = unit;
    const [event] = await db
      .select({ saleId: stockSerialEvents.refId, lineId: stockSerialEvents.refLineId })
      .from(stockSerialEvents)
      .where(and(eq(stockSerialEvents.serialId, unit.id), eq(stockSerialEvents.kind, "sold"), eq(stockSerialEvents.refType, "sale")))
      .orderBy(desc(stockSerialEvents.at))
      .limit(1);
    if (event?.saleId) {
      sale = await readSale(event.saleId);
      line = sale?.lines.find((entry) => String(entry._id) === event.lineId) ?? null;
    }
  } else if (input.saleId) {
    sale = isValidId(input.saleId) ? await readSale(idOf(input.saleId)) : null;
    if (!sale) throw new ValidationError({ saleId: ["Unknown sale"] });
    line = sale.lines.find((entry) => String(entry._id) === idOf(input.saleLineId ?? "")) ?? null;
    if (!line || !line.productId) throw new ValidationError({ saleLineId: ["Choose the item on the sale"] });
  }
  if (sale && !canAccessLocation(actor.scope, String(sale.locationId)) && !input.locationId) throw new NotFoundError("Sale");
  if (sale?.status === "voided") throw new ValidationError({ saleId: ["This sale was voided"] });

  const productId = serialRow?.productId ?? line?.productId ?? (input.productId && isValidId(input.productId) ? idOf(input.productId) : null);
  if (!productId) throw new ValidationError({ productId: ["Choose the item"] });
  const variantId = serialRow ? serialRow.variantId : line ? (line.variantId ?? null) : input.variantId ? idOf(input.variantId) : null;
  const [product] = await db.select({ name: products.name, sku: products.sku, months: products.warrantyMonths, trackSerials: products.trackSerials }).from(products).where(eq(products._id, productId)).limit(1);
  if (!product) throw new ValidationError({ productId: ["Unknown item"] });
  if (product.trackSerials && !serialRow && sale) throw new ValidationError({ serial: ["This item keeps serial numbers: scan the unit's"] });
  let variantName: string | null = null;
  let sku = product.sku;
  if (variantId) {
    const [variant] = await db.select({ name: productVariants.name, sku: productVariants.sku }).from(productVariants).where(and(eq(productVariants._id, variantId), eq(productVariants.productId, productId))).limit(1);
    if (!variant) throw new ValidationError({ variantId: ["Unknown variant"] });
    variantName = variant.name;
    sku = variant.sku ?? sku;
  }

  const locationId = input.locationId ? idOf(input.locationId) : sale ? String(sale.locationId) : null;
  if (!locationId) throw new ValidationError({ locationId: ["Choose the branch taking it in"] });
  assertLocationAccess(actor.scope, locationId);

  // One open claim per unit: a serial's, or a sale line's without one.
  if (serialRow) {
    const [open] = await db
      .select({ number: warrantyClaims.number })
      .from(warrantyClaims)
      .where(and(eq(warrantyClaims.serialId, serialRow.id), inArray(warrantyClaims.status, [...OPEN_WARRANTY_STATUSES])))
      .limit(1);
    if (open) throw new ConflictError(`This unit already has an open claim, ${open.number}`);
  }

  const soldDay = sale ? businessDay(sale.soldAt, timeZone) : null;
  const until = claimWarrantyUntil({ serialWarrantyUntil: serialRow?.warrantyUntil ?? null, soldDay, warrantyMonths: product.months });
  const inWarranty = isInWarranty(until, day);

  let customerId = input.customerId && isValidId(input.customerId) ? idOf(input.customerId) : (sale?.customerId ?? null);
  let customerName = trimmed(input.customerName, 200) ?? sale?.customerName ?? null;
  let customerPhone = trimmed(input.customerPhone, 40);
  if (customerId) {
    const [customer] = await db.select({ name: customers.name, phone: customers.phone }).from(customers).where(eq(customers._id, customerId)).limit(1);
    if (!customer) customerId = null;
    else {
      customerName = customerName ?? customer.name;
      customerPhone = customerPhone ?? customer.phone ?? null;
    }
  }

  const now = new Date();
  const id = newId();
  let number: string;
  try {
    number = await withTransaction("warranty.claim.open", async (tx) => {
      // The number inside the transaction: a claim that rolls back leaves no gap.
      const taken = await nextDocumentNumberFor("warrantyClaim", { seedFrom: { column: warrantyClaims.number }, locationId, tx });
      await tx.insert(warrantyClaims).values({
        _id: id,
        number: taken,
        status: "received",
        locationId,
        customerId,
        customerName,
        customerPhone,
        saleId: sale ? String(sale._id) : null,
        saleLineId: line ? String(line._id) : null,
        saleNumber: sale?.number ?? null,
        soldAt: sale?.soldAt ?? null,
        productId,
        variantId,
        productName: product.name.slice(0, 200),
        variantName: variantName?.slice(0, 200) ?? null,
        sku: sku?.slice(0, 80) ?? null,
        serialId: serialRow?.id ?? null,
        serial: serialRow?.serial ?? null,
        warrantyUntil: until,
        inWarranty,
        fault,
        condition: trimmed(input.condition, 500),
        createdByUserId: isValidId(actor.userId) ? actor.userId : null,
        createdByName: actor.name.slice(0, 120) || null,
        requestKey: input.requestKey ?? null,
        createdAt: now,
        updatedAt: now,
      });
      await addEvent(tx, id, { kind: "status", to: "received", note: fault }, actor, now);
      return taken;
    });
  } catch (error) {
    if (input.requestKey && (error as { code?: string })?.code === "23505") {
      const [existing] = await db.select({ id: warrantyClaims._id }).from(warrantyClaims).where(eq(warrantyClaims.requestKey, input.requestKey)).limit(1);
      if (existing) return getWarrantyClaim(existing.id, actor);
    }
    throw error;
  }
  await auditCreate(actor.audit, "warrantyClaim", id, { number, productId, serial: serialRow?.serial ?? null, saleNumber: sale?.number ?? null, inWarranty, warrantyUntil: until }, number);
  return getWarrantyClaim(id, actor);
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

async function claimAudit(actor: WarrantyActor, claim: { _id: string; number: string }, summary: string, after: Record<string, unknown>): Promise<void> {
  await audit(actor.audit, { action: "STATUS_CHANGE", resource: "warrantyClaim", resourceId: claim._id, resourceName: claim.number, changes: { summary, after } });
}

/** A plain step: sent to the supplier, repaired, rejected, or handed back to the customer. Nothing moves. */
export async function moveWarrantyClaim(
  id: string,
  input: { to: "with_supplier" | "repaired" | "rejected" | "returned"; note?: string | null; supplierId?: string | null },
  actor: WarrantyActor,
): Promise<WarrantyClaimView> {
  requireWarranty(actor);
  const note = trimmed(input.note, 1000);
  const now = new Date();
  const claim = await withTransaction("warranty.claim.move", async (tx) => {
    const row = await loadClaim(id, actor, tx, true);
    if (!canMoveClaim(row.status, input.to)) throw new ConflictError(`A claim that is ${row.status.replace("_", " ")} cannot be ${input.to.replace("_", " ")}`);
    let supplierId: string | null = row.supplierId;
    if (input.to === "with_supplier" && input.supplierId) {
      if (!isValidId(input.supplierId)) throw new ValidationError({ supplierId: ["Unknown supplier"] });
      const [supplier] = await tx.select({ id: suppliers._id }).from(suppliers).where(eq(suppliers._id, idOf(input.supplierId))).limit(1);
      if (!supplier) throw new ValidationError({ supplierId: ["Unknown supplier"] });
      supplierId = supplier.id;
    }
    if (input.to === "rejected" && !note) throw new ValidationError({ note: ["Say why the claim is rejected"] });
    await tx
      .update(warrantyClaims)
      .set({
        status: input.to,
        supplierId,
        ...(input.to === "repaired" || input.to === "rejected" ? { resolvedAt: now } : {}),
        ...(input.to === "returned" ? { closedAt: now } : {}),
        updatedAt: now,
      })
      .where(and(eq(warrantyClaims._id, row._id), eq(warrantyClaims.status, row.status)));
    await addEvent(tx, row._id, { kind: "status", from: row.status, to: input.to, note }, actor, now);
    return row;
  });
  await claimAudit(actor, claim, `${claim.number}: ${claim.status} → ${input.to}${note ? ` (${note})` : ""}`, { status: input.to });
  return getWarrantyClaim(claim._id, actor);
}

/** A note on the claim, any time. */
export async function noteWarrantyClaim(id: string, note: string, actor: WarrantyActor): Promise<WarrantyClaimView> {
  requireWarranty(actor);
  const text = trimmed(note, 1000);
  if (!text) throw new ValidationError({ note: ["Write the note"] });
  const claim = await loadClaim(id, actor);
  await withTransaction("warranty.claim.note", (tx) => addEvent(tx, claim._id, { kind: "note", note: text }, actor, new Date()));
  return getWarrantyClaim(claim._id, actor);
}

function goodwillOf(claim: ClaimRow, goodwill: string | null | undefined): string | null {
  const reason = trimmed(goodwill, 500);
  if (!claim.inWarranty && !reason) throw new ValidationError({ goodwillNote: ["This claim is out of warranty: say why it is replaced or refunded anyway"] });
  return claim.inWarranty ? null : reason;
}

const holderOf = (claimId: string) => ({ holderKind: "warranty_claim" as const, holderId: claimId });

/**
 * Replaced: a new unit leaves stock, the faulty one comes in at the same cost and is held under the claim.
 * One transaction; the ledger's key is the claim's, so a retry moves nothing twice.
 */
export async function replaceWarrantyClaim(
  id: string,
  input: { replacementSerial?: string | null; note?: string | null; goodwillNote?: string | null },
  actor: WarrantyActor,
): Promise<WarrantyClaimView> {
  requireWarranty(actor);
  const note = trimmed(input.note, 1000);
  const now = new Date();
  let ledger: StockLedgerResult | null = null;
  const claim = await inStockTransaction("warranty.claim.replace", async (tx) => {
    ledger = null;
    const row = await loadClaim(id, actor, tx, true);
    if (!canMoveClaim(row.status, "replaced")) throw new ConflictError(`A claim that is ${row.status.replace("_", " ")} cannot be replaced`);
    const goodwillNote = goodwillOf(row, input.goodwillNote);
    assertLocationAccess(actor.scope, row.locationId);
    const [product] = await tx.select({ trackSerials: products.trackSerials }).from(products).where(eq(products._id, row.productId)).limit(1);
    const replacementSerial = input.replacementSerial?.trim() ? normalizeSerial(input.replacementSerial) : null;
    if (product?.trackSerials && !replacementSerial) throw new ValidationError({ replacementSerial: ["Scan the serial number of the unit given"] });
    if (!product?.trackSerials && replacementSerial) throw new ValidationError({ replacementSerial: ["This item does not keep serial numbers"] });

    // The branch's average now: the new unit leaves at it (under FIFO at its layers' cost) and the faulty one comes in at that.
    const [level] = await tx
      .select({ avgCost: stockLevels.avgCost })
      .from(stockLevels)
      .where(and(eq(stockLevels.productId, row.productId), row.variantId ? eq(stockLevels.variantId, row.variantId) : sql`${stockLevels.variantId} is null`, eq(stockLevels.locationId, row.locationId)))
      .limit(1);
    const unitCost = isKnownCost(level?.avgCost) ? level!.avgCost! : null;
    const source = { kind: "warranty_claim" as const, id: row._id, number: row.number };
    const key = `warranty:${row._id}`;
    const by = { userId: actor.userId, name: actor.name };
    const given = await applyStockMovements(
      [{ productId: row.productId, variantId: row.variantId, locationId: row.locationId, qty: -1, kind: "warranty", ...(unitCost !== null ? { unitCost } : {}), ref: "replacement", source, reason: `Warranty replacement ${row.number}` }],
      { key, actor: by, tx },
    );
    if (given.skipped.length > 0) throw new ValidationError("This item keeps no stock: nothing to replace it from");
    // CG-40 (D-493): the faulty unit comes in at the cost the new one left at: the average, or under FIFO what the
    // layers it took cost (else a unit out of an old layer and one in at the average would move the stock's value
    // with no journal). Two calls under one key, so a retry replays each.
    const leftAt = given.lines[0]?.unitCost ?? unitCost;
    const held = await applyStockMovements(
      [{ productId: row.productId, variantId: row.variantId, locationId: row.locationId, qty: 1, kind: "warranty", ...(isKnownCost(leftAt) ? { unitCost: leftAt } : {}), ref: "faulty", source, reason: `Faulty unit held ${row.number}` }],
      { key, actor: by, tx },
    );
    ledger = {
      ...held,
      afterCommit: async () => {
        await given.afterCommit();
        await held.afterCommit();
      },
    };
    // The faulty unit is never available to sell while the claim holds it (seam 3).
    await reserveStock([{ productId: row.productId, variantId: row.variantId, locationId: row.locationId, qty: 1 }], { ...holderOf(row._id), allowShort: true, tx });

    let replacementSerialId: string | null = null;
    if (replacementSerial) {
      const [unit] = await tx
        .select({ id: stockSerials._id })
        .from(stockSerials)
        .where(and(eq(stockSerials.productId, row.productId), or(eq(stockSerials.serial, replacementSerial), eq(stockSerials.serial2, replacementSerial)), eq(stockSerials.status, "in_stock"), eq(stockSerials.locationId, row.locationId)))
        .limit(1);
      if (!unit) throw new ValidationError({ replacementSerial: ["That unit is not in stock at this branch"] });
      replacementSerialId = unit.id;
      await moveSerials(tx, { serialIds: [unit.id], fromLocationId: row.locationId, from: "in_stock", to: "sold", at: now, ref: { type: "warranty_claim", id: row._id, note: `Replacement for ${row.serial ?? row.number}` } }, { userId: actor.userId });
      // The new unit carries the rest of the old one's warranty.
      await tx.update(stockSerials).set({ warrantyUntil: row.warrantyUntil }).where(eq(stockSerials._id, unit.id));
    }
    if (row.serialId) {
      await moveSerials(tx, { serialIds: [row.serialId], toLocationId: row.locationId, from: "sold", to: "faulty", at: now, ref: { type: "warranty_claim", id: row._id, note: "Faulty unit taken in" } }, { userId: actor.userId });
      await tx.update(stockSerials).set({ soldAt: null, warrantyUntil: null }).where(eq(stockSerials._id, row.serialId));
    }
    await tx
      .update(warrantyClaims)
      .set({ status: "replaced", replacementSerialId, faultyState: "held", goodwillNote, resolvedAt: now, closedAt: now, updatedAt: now })
      .where(and(eq(warrantyClaims._id, row._id), eq(warrantyClaims.status, row.status)));
    await addEvent(tx, row._id, { kind: "status", from: row.status, to: "replaced", faultyState: "held", note: [note, goodwillNote ? `Goodwill: ${goodwillNote}` : null].filter(Boolean).join(" · ") || null }, actor, now);
    return row;
  });
  await (ledger as StockLedgerResult | null)?.afterCommit();
  await claimAudit(actor, claim, `${claim.number}: replaced${input.replacementSerial ? ` with ${normalizeSerial(input.replacementSerial)}` : ""}; the faulty unit is held`, { status: "replaced", faultyState: "held" });
  return getWarrantyClaim(claim._id, actor);
}

/** Refunded through the sale's return: the claim names the return, which carries the money and the stock. */
export async function refundWarrantyClaim(
  id: string,
  input: { saleReturnId: string; note?: string | null; goodwillNote?: string | null },
  actor: WarrantyActor,
): Promise<WarrantyClaimView> {
  requireWarranty(actor);
  const note = trimmed(input.note, 1000);
  const now = new Date();
  const claim = await withTransaction("warranty.claim.refund", async (tx) => {
    const row = await loadClaim(id, actor, tx, true);
    if (!canMoveClaim(row.status, "refunded")) throw new ConflictError(`A claim that is ${row.status.replace("_", " ")} cannot be refunded`);
    if (!row.saleId || !row.saleLineId) throw new ValidationError("A claim with no sale on record is refunded by hand, not through a return");
    const goodwillNote = goodwillOf(row, input.goodwillNote);
    if (!isValidId(input.saleReturnId)) throw new ValidationError({ saleReturnId: ["Unknown return"] });
    const [returned] = await tx
      .select({ id: saleReturns._id, number: saleReturns.number })
      .from(saleReturns)
      .innerJoin(saleReturnLines, eq(saleReturnLines.returnId, saleReturns._id))
      .where(and(eq(saleReturns._id, idOf(input.saleReturnId)), eq(saleReturns.saleId, row.saleId), eq(saleReturnLines.saleLineId, row.saleLineId)))
      .limit(1);
    if (!returned) throw new ValidationError({ saleReturnId: ["That return does not take this item back from the claim's sale"] });
    const [used] = await tx.select({ number: warrantyClaims.number }).from(warrantyClaims).where(and(eq(warrantyClaims.saleReturnId, returned.id), ne(warrantyClaims._id, row._id))).limit(1);
    if (used) throw new ConflictError(`Return ${returned.number} already refunded claim ${used.number}`);
    await tx
      .update(warrantyClaims)
      .set({ status: "refunded", saleReturnId: returned.id, goodwillNote, resolvedAt: now, closedAt: now, updatedAt: now })
      .where(and(eq(warrantyClaims._id, row._id), eq(warrantyClaims.status, row.status)));
    await addEvent(tx, row._id, { kind: "status", from: row.status, to: "refunded", note: [`Return ${returned.number}`, note, goodwillNote ? `Goodwill: ${goodwillNote}` : null].filter(Boolean).join(" · ") }, actor, now);
    return { ...row, returnNumber: returned.number };
  });
  await claimAudit(actor, claim, `${claim.number}: refunded through return ${claim.returnNumber}`, { status: "refunded", saleReturnId: input.saleReturnId });
  return getWarrantyClaim(claim._id, actor);
}

/**
 * The faulty unit a replacement holds: back to its supplier (a purchase return of the receipt line it came on),
 * written off (an applied adjustment, reason damaged), or restocked once repaired. Each releases the hold.
 */
export async function settleFaultyUnit(
  id: string,
  input: { outcome: "to_supplier" | "written_off" | "restocked"; goodsReceiptLineId?: string | null; reason?: "damaged" | "wrong_item" | "expired" | "excess" | "quality" | "other"; note?: string | null },
  actor: WarrantyActor,
): Promise<WarrantyClaimView> {
  requireWarranty(actor);
  const note = trimmed(input.note, 1000);
  const claim = await loadClaim(id, actor);
  if (claim.status !== "replaced" || claim.faultyState !== "held") throw new ConflictError("This claim holds no faulty unit");
  assertLocationAccess(actor.scope, claim.locationId);
  const serialEnd = (outcome: typeof input.outcome) => (outcome === "restocked" ? "in_stock" : outcome === "to_supplier" ? "returned_to_supplier" : "written_off") as "in_stock" | "returned_to_supplier" | "written_off";

  const finish = async (tx: Tx, extra: { purchaseReturnId?: string; adjustmentId?: string }, now: Date) => {
    if (claim.serialId) {
      await moveSerials(tx, { serialIds: [claim.serialId], fromLocationId: claim.locationId, from: "faulty", to: serialEnd(input.outcome), at: now, ref: { type: "warranty_claim", id: claim._id, note: note ?? null } }, { userId: actor.userId });
    }
    const updated = await tx
      .update(warrantyClaims)
      .set({ faultyState: input.outcome, ...extra, updatedAt: now })
      .where(and(eq(warrantyClaims._id, claim._id), eq(warrantyClaims.faultyState, "held")))
      .returning({ id: warrantyClaims._id });
    if (updated.length !== 1) throw new ConflictError("The faulty unit was dealt with a moment ago");
    await addEvent(tx, claim._id, { kind: "faulty", faultyState: input.outcome, note }, actor, now);
  };

  if (input.outcome === "restocked") {
    await inStockTransaction("warranty.faulty.restock", async (tx) => {
      await releaseStock({ ...holderOf(claim._id), tx });
      await finish(tx, {}, new Date());
    });
  } else if (input.outcome === "written_off") {
    if (!hasPermission(actor.permissions, "inventory.approve")) throw new AuthorizationError("Writing the faulty unit off needs someone who approves stock adjustments");
    let adjustment: { id: string; ledger: StockLedgerResult } | null = null;
    await inStockTransaction("warranty.faulty.write_off", async (tx) => {
      adjustment = null;
      await releaseStock({ ...holderOf(claim._id), tx });
      const recorded = await recordAppliedAdjustment(
        {
          locationId: claim.locationId,
          reason: "damaged",
          movementKind: "adjustment",
          note: `Warranty claim ${claim.number}: faulty unit written off${note ? ` (${note})` : ""}`,
          lines: [{ productId: claim.productId, variantId: claim.variantId, qtyChange: -1 }],
          source: { kind: "manual", id: claim._id, number: claim.number },
          actor: { userId: actor.userId, name: actor.name },
        },
        tx,
      );
      adjustment = { id: recorded.adjustment._id, ledger: recorded.ledger };
      await finish(tx, { adjustmentId: recorded.adjustment._id }, new Date());
    });
    const done = adjustment as { id: string; ledger: StockLedgerResult } | null;
    await done?.ledger.afterCommit();
    // accounting: stock_adjustment (the write-off's loss, by the adjustment's own event)
    if (done) await postStockAdjustmentSafely(done.id);
  } else {
    if (!hasPermission(actor.permissions, "purchasing.return")) throw new AuthorizationError("Sending the faulty unit back needs someone who returns goods to suppliers");
    if (!input.goodsReceiptLineId || !isValidId(input.goodsReceiptLineId)) throw new ValidationError({ goodsReceiptLineId: ["Choose the receipt line the unit came on"] });
    const [receiptLine] = await db
      .select({ id: goodsReceiptLines._id, receiptId: goodsReceiptLines.goodsReceiptId, productId: goodsReceiptLines.productId, variantId: goodsReceiptLines.variantId, locationId: goodsReceipts.locationId })
      .from(goodsReceiptLines)
      .innerJoin(goodsReceipts, eq(goodsReceipts._id, goodsReceiptLines.goodsReceiptId))
      .where(eq(goodsReceiptLines._id, idOf(input.goodsReceiptLineId)))
      .limit(1);
    if (!receiptLine || receiptLine.productId !== claim.productId || (receiptLine.variantId ?? null) !== (claim.variantId ?? null) || receiptLine.locationId !== claim.locationId) {
      throw new ValidationError({ goodsReceiptLineId: ["That receipt line did not bring this item to this branch"] });
    }
    // The hold lets go first, so purchasing's return finds the unit free; put back if the return is refused.
    await releaseStock(holderOf(claim._id));
    let purchaseReturnId: string;
    try {
      const made = await createPurchaseReturn(
        {
          goodsReceiptId: receiptLine.receiptId,
          reason: input.reason ?? "damaged",
          note: `Warranty claim ${claim.number}: faulty unit${note ? ` (${note})` : ""}`,
          lines: [{ goodsReceiptLineId: receiptLine.id, quantity: 1 }],
          requestKey: `warranty:${claim._id}:supplier`,
        },
        actor,
      );
      purchaseReturnId = made.id;
    } catch (error) {
      await reserveStock([{ productId: claim.productId, variantId: claim.variantId, locationId: claim.locationId, qty: 1 }], { ...holderOf(claim._id), allowShort: true });
      throw error;
    }
    await inStockTransaction("warranty.faulty.supplier", (tx) => finish(tx, { purchaseReturnId }, new Date()));
  }
  await claimAudit(actor, claim, `${claim.number}: the faulty unit ${input.outcome === "to_supplier" ? "went back to the supplier" : input.outcome === "written_off" ? "was written off" : "was restocked"}`, { faultyState: input.outcome });
  return getWarrantyClaim(claim._id, actor);
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function getWarrantyClaim(id: string, viewer: InventoryViewer): Promise<WarrantyClaimView> {
  requireSeeing(viewer);
  const row = await loadClaim(id, viewer);
  const [events, names, supplier, replacement] = await Promise.all([
    db.select().from(warrantyClaimEvents).where(eq(warrantyClaimEvents.claimId, row._id)).orderBy(warrantyClaimEvents.at, warrantyClaimEvents._id),
    locationNames([row.locationId]),
    row.supplierId ? db.select({ id: suppliers._id, name: suppliers.name }).from(suppliers).where(eq(suppliers._id, row.supplierId)).limit(1) : Promise.resolve([]),
    row.replacementSerialId ? db.select({ serial: stockSerials.serial }).from(stockSerials).where(eq(stockSerials._id, row.replacementSerialId)).limit(1) : Promise.resolve([]),
  ]);
  const { day } = await today();
  const may = hasPermission(viewer.permissions, "inventory.warranty") && canAccessLocation(viewer.scope, row.locationId);
  const moves = (["with_supplier", "repaired", "rejected", "returned"] as const).filter((to) => canMoveClaim(row.status, to));
  return {
    id: row._id,
    number: row.number,
    status: row.status,
    location: { id: row.locationId, name: names.get(row.locationId) ?? "" },
    customer: { id: row.customerId, name: row.customerName, phone: row.customerPhone },
    sale: row.saleId ? { id: row.saleId, number: row.saleNumber, lineId: row.saleLineId, soldAt: iso(row.soldAt) } : null,
    item: { productId: row.productId, variantId: row.variantId, name: row.productName, variantName: row.variantName, sku: row.sku },
    serial: row.serial,
    warrantyUntil: row.warrantyUntil,
    inWarranty: row.inWarranty,
    daysLeft: warrantyDaysLeft(row.warrantyUntil, day),
    fault: row.fault,
    condition: row.condition,
    supplier: supplier[0] ? { id: supplier[0].id, name: supplier[0].name } : null,
    goodwillNote: row.goodwillNote,
    replacementSerial: replacement[0]?.serial ?? null,
    faultyState: row.faultyState,
    purchaseReturnId: row.purchaseReturnId,
    adjustmentId: row.adjustmentId,
    saleReturnId: row.saleReturnId,
    resolvedAt: iso(row.resolvedAt),
    closedAt: iso(row.closedAt),
    createdBy: row.createdByName,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    events: events.map((event) => ({
      id: event._id,
      kind: event.kind,
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      faultyState: event.faultyState,
      note: event.note,
      byName: event.byName,
      at: event.at.toISOString(),
    })),
    can: {
      move: may ? [...moves] : [],
      replace: may && canMoveClaim(row.status, "replaced"),
      refund: may && canMoveClaim(row.status, "refunded") && Boolean(row.saleId),
      faulty: may && row.status === "replaced" && row.faultyState === "held",
      note: may,
    },
  };
}

export interface WarrantyClaimListQuery {
  page: number;
  limit: number;
  status?: WarrantyClaimStatus | "open" | "all";
  search?: string;
  location?: string;
}

export async function listWarrantyClaims(query: WarrantyClaimListQuery, viewer: InventoryViewer): Promise<ListResult<WarrantyClaimListRow>> {
  requireSeeing(viewer);
  const conditions: Array<SQL | undefined> = [];
  const ids = viewer.scope.locationIds;
  if (ids !== null) conditions.push(ids.length ? inArray(warrantyClaims.locationId, ids.map(idOf)) : sql`false`);
  if (query.location) {
    if (!canAccessLocation(viewer.scope, query.location)) return listResult([], query.page, query.limit, 0);
    conditions.push(eq(warrantyClaims.locationId, idOf(query.location)));
  }
  if (query.status === "open") conditions.push(inArray(warrantyClaims.status, [...OPEN_WARRANTY_STATUSES]));
  else if (query.status && query.status !== "all") conditions.push(eq(warrantyClaims.status, query.status));
  if (query.search?.trim()) {
    const pattern = likeContains(query.search);
    conditions.push(
      or(
        ilike(warrantyClaims.number, pattern),
        ilike(warrantyClaims.productName, pattern),
        ilike(warrantyClaims.customerName, pattern),
        ilike(warrantyClaims.serial, pattern),
        ilike(warrantyClaims.saleNumber, pattern),
      ),
    );
  }
  const where = and(...conditions);
  const [rows, counted] = await Promise.all([
    db
      .select()
      .from(warrantyClaims)
      .where(where)
      .orderBy(desc(warrantyClaims.createdAt), desc(warrantyClaims._id))
      .offset((query.page - 1) * query.limit)
      .limit(query.limit),
    db.select({ count: sql<number>`count(*)::int` }).from(warrantyClaims).where(where),
  ]);
  const names = await locationNames(rows.map((row) => row.locationId));
  return listResult(
    rows.map((row) => ({
      id: row._id,
      number: row.number,
      status: row.status,
      location: { id: row.locationId, name: names.get(row.locationId) ?? "" },
      customerName: row.customerName,
      itemName: row.variantName ? `${row.productName} / ${row.variantName}` : row.productName,
      serial: row.serial,
      inWarranty: row.inWarranty,
      faultyState: row.faultyState,
      createdAt: row.createdAt.toISOString(),
    })),
    query.page,
    query.limit,
    counted[0]?.count ?? 0,
  );
}

/** The receipt lines that brought this claim's item to its branch, newest first: where the faulty unit can go back on. */
export async function faultyReturnOptions(id: string, viewer: InventoryViewer): Promise<Array<{ goodsReceiptLineId: string; receiptNumber: string; supplierName: string; receivedAt: string; quantity: number }>> {
  requireSeeing(viewer);
  const claim = await loadClaim(id, viewer);
  const rows = await db
    .select({ id: goodsReceiptLines._id, number: goodsReceipts.number, supplierName: suppliers.name, receivedAt: goodsReceipts.receivedAt, quantity: goodsReceiptLines.quantity })
    .from(goodsReceiptLines)
    .innerJoin(goodsReceipts, eq(goodsReceipts._id, goodsReceiptLines.goodsReceiptId))
    .innerJoin(suppliers, eq(suppliers._id, goodsReceipts.supplierId))
    .where(
      and(
        eq(goodsReceiptLines.productId, claim.productId),
        claim.variantId ? eq(goodsReceiptLines.variantId, claim.variantId) : sql`${goodsReceiptLines.variantId} is null`,
        eq(goodsReceipts.locationId, claim.locationId),
        ne(goodsReceipts.status, "reversed"),
      ),
    )
    .orderBy(desc(goodsReceipts.receivedAt))
    .limit(20);
  return rows.map((row) => ({ goodsReceiptLineId: row.id, receiptNumber: row.number, supplierName: row.supplierName, receivedAt: row.receivedAt.toISOString(), quantity: row.quantity }));
}

/** The sale's returns that take this claim's item back: what a refund may name. */
export async function claimRefundOptions(id: string, viewer: InventoryViewer): Promise<Array<{ saleReturnId: string; number: string; qty: number; returnedAt: string }>> {
  requireSeeing(viewer);
  const claim = await loadClaim(id, viewer);
  if (!claim.saleId || !claim.saleLineId) return [];
  const rows = await db
    .select({ id: saleReturns._id, number: saleReturns.number, qty: saleReturnLines.qty, returnedAt: saleReturns.returnedAt })
    .from(saleReturns)
    .innerJoin(saleReturnLines, eq(saleReturnLines.returnId, saleReturns._id))
    .where(and(eq(saleReturns.saleId, claim.saleId), eq(saleReturnLines.saleLineId, claim.saleLineId)))
    .orderBy(desc(saleReturns.returnedAt));
  return rows.map((row) => ({ saleReturnId: row.id, number: row.number, qty: row.qty, returnedAt: row.returnedAt.toISOString() }));
}

/**
 * posmic inventory/serials `moveSerials` (BT port wave 4, kept here: Posify's serials module has no general mover).
 * Changes the selected units' status and place, each guarded by its former status and branch, and logs the move.
 */
async function moveSerials(
  tx: Tx,
  input: { serialIds: readonly string[]; fromLocationId?: string | null; toLocationId?: string | null; from: SerialStatus; to: SerialStatus; at?: Date; ref: { type: SerialRefType; id?: string | null; lineId?: string | null; note?: string | null } },
  actor: { userId?: string | null } = {},
): Promise<void> {
  const ids = [...new Set(input.serialIds)];
  if (ids.length === 0) return;
  const now = input.at ?? new Date();
  const rows = await Promise.all(
    ids.map((id) =>
      tx
        .update(stockSerials)
        .set({ status: input.to, locationId: input.toLocationId ?? input.fromLocationId ?? null, ...(input.to === "sold" ? { soldAt: now } : {}) })
        .where(and(eq(stockSerials._id, id), eq(stockSerials.status, input.from), input.fromLocationId ? eq(stockSerials.locationId, input.fromLocationId) : undefined))
        .returning({ id: stockSerials._id }),
    ),
  );
  if (rows.some((row) => row.length !== 1)) throw new ConflictError("One or more serials changed location or status. Reload and try again.");
  await tx.insert(stockSerialEvents).values(
    ids.map((serialId) => ({
      _id: newId(),
      serialId,
      kind: input.to as SerialEventKind,
      refType: input.ref.type,
      refId: input.ref.id ?? null,
      refLineId: input.ref.lineId ?? null,
      fromLocationId: input.fromLocationId ?? null,
      toLocationId: input.toLocationId ?? null,
      byUserId: actor.userId ?? null,
      note: input.ref.note ?? null,
      at: now,
    })),
  );
}
