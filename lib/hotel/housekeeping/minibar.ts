import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  categories,
  hotelFolioLines,
  hotelHousekeepingTasks,
  hotelMinibarCounts,
  hotelReservations,
  hotelRooms,
  hotelRoomTypeMinibarItems,
  hotelRoomTypes,
  productVariants,
  products,
  HOTEL_MINIBAR_ITEM_KINDS,
  type HotelMinibarCountLine,
  type HotelMinibarCountSource,
  type HotelMinibarCountStatus,
  type HotelMinibarItemKind,
} from "@/lib/pg/schema";
import { inStockTransaction, withTransaction, type Executor } from "@/lib/pg/transaction";
import { hasPermission } from "../../access/permissions";
import { canAccessLocation } from "../../access/scope";
import { postStockAdjustmentSafely } from "../../accounting/post-events";
import { AuthorizationError, ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { newId } from "../../ids";
import { recordAppliedAdjustment } from "../../inventory/adjustments";
import type { StockLedgerResult } from "../../inventory/stock-ledger";
import { postCharge } from "../folio/folio-charges";
import { chargeFolioFor, prepareFolioNumber } from "../folio/folio-store";
import { actorIdOf, FRONT_DESK_KEYS, FRONT_DESK_READERS, requireDesk, type HotelActor } from "../front-desk/front-desk-access";
import { activeLinesOf, lockStay, roomsByLine } from "../front-desk/stay-store";
import { addDays, failIf, HOTEL_KEYS, idOrNotFound, isId, moneyOk, type HotelViewer } from "../hotel-access";
import { chargeDescription, chargedLines, countLines, countProblems, countTag, countTotal, isMinibarCategory, prefillFromStayOvers, type CountedQuantity, type MinibarItemFacts } from "./minibar-rules";
import { auditOf, HOUSEKEEPING_READERS, HOTEL_OPS_KEYS, requireOps, type HotelOpsActor } from "./ops-access";

/**
 * HC lane D (D-813, docs/hotel-complete-plan.md HC-14, Q16): the minibar and the free room supplies (pure rules in
 * minibar-rules.ts).
 *
 * - **A room type's items** (`hotel_room_type_minibar_items`, `hotel.setup`): `minibar` products (in the "Minibar" category,
 *   stock-tracked) with the guest's price (the product's own when none is set), and free `supply` products (soap, water).
 * - **Prepare check-out** (`confirmCheckOutMinibar`, the desk: `hotel.front_desk` and `hotel.folio`): the staff counts each
 *   room of the stay (the sheet starts from what the stay-over counts found) and confirms. In one stock transaction the count is
 *   recorded (one live check-out count per booking and room: `hotel_minibar_counts_check_out_key`) and everything used goes
 *   out of stock once, as internal use (`recordAppliedAdjustment`, the single stock writer; its accounting after commit). Then
 *   each minibar line goes on the guest's folio through lane B's `postCharge` (kind `extra`), tagged with the count's mark: a
 *   second confirm, a retry after a crash or a prepare run again finds the count and the lines already posted and charges
 *   nothing twice. A charge found after check-out goes on HC-34's supplemental invoice, not here.
 * - **Stay-over cleaning** (`recordStayOverCount`, `hotel.housekeeping`): the housekeeper counts the room at a stay-over task;
 *   the count shows on the task and starts the check-out sheet, its supplies go out of stock (internal use), and nothing is
 *   charged then (the minibar is charged at Prepare check-out). Once per task.
 * Audited (`hotelMinibar`). Another branch's stay or task is 404.
 */

export interface MinibarItemView {
  id: string;
  roomTypeId: string;
  productId: string;
  variantId: string | null;
  name: string;
  kind: HotelMinibarItemKind;
  parLevel: number;
  /** The guest's price for one (the item's, else the product's); 0 for a supply. */
  unitPrice: number;
  /** The price set on the item; null: the product's. */
  ownPrice: number | null;
  sortOrder: number;
}

export interface MinibarCountView {
  id: string;
  reservationId: string;
  roomId: string;
  source: HotelMinibarCountSource;
  taskId: string | null;
  status: HotelMinibarCountStatus;
  tag: string;
  lines: HotelMinibarCountLine[];
  total: number;
  folioId: string | null;
  postedAt: string | null;
  createdAt: string;
}

type CountRow = typeof hotelMinibarCounts.$inferSelect;

function countView(row: CountRow): MinibarCountView {
  return {
    id: String(row._id),
    reservationId: String(row.reservationId),
    roomId: String(row.roomId),
    source: row.source,
    taskId: row.taskId ? String(row.taskId) : null,
    status: row.status,
    tag: countTag(String(row._id)),
    lines: row.lines ?? [],
    total: Number(row.total),
    folioId: row.folioId ? String(row.folioId) : null,
    postedAt: row.postedAt ? row.postedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

const READ_KEYS = [...HOUSEKEEPING_READERS, ...FRONT_DESK_READERS];

function requireReader(viewer: Pick<HotelViewer, "permissions">): void {
  if (hasPermission(viewer.permissions, [...READ_KEYS])) return;
  const refusal = new AuthorizationError("You do not have permission to see the minibar");
  refusal.details = { permissions: [...new Set(READ_KEYS)] };
  throw refusal;
}

// ── A room type's items ─────────────────────────────────────────────────────────────────────

/** The active items of these room types, with their names and the guest's price. */
async function itemsOfTypes(executor: Executor, roomTypeIds: readonly string[]): Promise<Map<string, MinibarItemView[]>> {
  const out = new Map<string, MinibarItemView[]>();
  if (!roomTypeIds.length) return out;
  const rows = await executor
    .select({ item: hotelRoomTypeMinibarItems, productName: products.name, productPrice: products.price, variantName: productVariants.name, variantPrice: productVariants.price })
    .from(hotelRoomTypeMinibarItems)
    .innerJoin(products, eq(products._id, hotelRoomTypeMinibarItems.productId))
    .leftJoin(productVariants, eq(productVariants._id, hotelRoomTypeMinibarItems.variantId))
    .where(and(inArray(hotelRoomTypeMinibarItems.roomTypeId, [...roomTypeIds]), eq(hotelRoomTypeMinibarItems.status, "active")))
    .orderBy(asc(hotelRoomTypeMinibarItems.sortOrder), asc(hotelRoomTypeMinibarItems._id));
  for (const { item, productName, productPrice, variantName, variantPrice } of rows) {
    const ownPrice = item.unitPrice === null || item.unitPrice === undefined ? null : Number(item.unitPrice);
    const listPrice = Number(variantPrice ?? productPrice ?? 0);
    const view: MinibarItemView = {
      id: String(item._id),
      roomTypeId: String(item.roomTypeId),
      productId: String(item.productId),
      variantId: item.variantId ? String(item.variantId) : null,
      name: variantName ? `${productName} ${variantName}` : productName,
      kind: item.kind,
      parLevel: Number(item.parLevel),
      unitPrice: item.kind === "supply" ? 0 : (ownPrice ?? listPrice),
      ownPrice,
      sortOrder: item.sortOrder,
    };
    out.set(view.roomTypeId, [...(out.get(view.roomTypeId) ?? []), view]);
  }
  return out;
}

const facts = (items: readonly MinibarItemView[]): MinibarItemFacts[] => items.map((item) => ({ id: item.id, productId: item.productId, variantId: item.variantId, name: item.name, kind: item.kind, unitPrice: item.unitPrice }));

/** A room type's minibar and supply items (any housekeeping or front-desk reader). */
export async function roomTypeMinibar(roomTypeId: string, viewer: HotelViewer): Promise<MinibarItemView[]> {
  requireReader(viewer);
  const id = idOrNotFound(roomTypeId, "Room type not found");
  return (await itemsOfTypes(db, [id])).get(id) ?? [];
}

export interface MinibarItemInput {
  productId: string;
  variantId?: string | null;
  kind?: HotelMinibarItemKind;
  parLevel?: number;
  unitPrice?: number | null;
  sortOrder?: number;
}

/**
 * Adds an item to a room type (`hotel.setup`): a stock-tracked product, a `minibar` one in the "Minibar" category (or under
 * it). 409 when the type already lists it.
 */
export async function addMinibarItem(roomTypeId: string, input: MinibarItemInput, actor: HotelOpsActor): Promise<MinibarItemView[]> {
  requireOps(actor, HOTEL_KEYS.setup);
  const typeId = idOrNotFound(roomTypeId, "Room type not found");
  const kind = input.kind ?? "minibar";
  const problems: Record<string, string[]> = {};
  if (!(HOTEL_MINIBAR_ITEM_KINDS as readonly string[]).includes(kind)) problems.kind = ["Minibar or a free room supply"];
  if (!isId(input.productId)) problems.productId = ["Pick a product"];
  if (input.variantId !== undefined && input.variantId !== null && !isId(input.variantId)) problems.variantId = ["Pick a variant"];
  const parLevel = input.parLevel ?? 1;
  if (typeof parLevel !== "number" || !Number.isInteger(parLevel) || parLevel < 1 || parLevel > 1000) problems.parLevel = ["A whole number from 1 to 1,000"];
  if (input.unitPrice !== undefined && input.unitPrice !== null && !moneyOk(input.unitPrice)) problems.unitPrice = ["A price of 0 or more"];
  if (input.sortOrder !== undefined && (!Number.isInteger(input.sortOrder) || input.sortOrder < 0 || input.sortOrder > 999)) problems.sortOrder = ["0 to 999"];
  failIf(problems);
  const productId = input.productId.toLowerCase();
  const variantId = input.variantId ? input.variantId.toLowerCase() : null;
  const [type] = await db.select({ name: hotelRoomTypes.name }).from(hotelRoomTypes).where(eq(hotelRoomTypes._id, typeId)).limit(1);
  if (!type) throw new NotFoundError("Room type not found");
  const [product] = await db.select({ name: products.name, status: products.status, kind: products.kind, trackStock: products.trackStock, categoryId: products.categoryId }).from(products).where(eq(products._id, productId)).limit(1);
  if (!product || product.status !== "active") throw new ValidationError({ productId: ["No such active product"] });
  if (product.kind !== "stock" || !product.trackStock) throw new ValidationError({ productId: ["Pick a product whose stock is counted"] });
  if (variantId) {
    const [variant] = await db.select({ id: productVariants._id }).from(productVariants).where(and(eq(productVariants._id, variantId), eq(productVariants.productId, productId))).limit(1);
    if (!variant) throw new ValidationError({ variantId: ["No such variant of this product"] });
  }
  if (kind === "minibar") {
    const names: Array<string | null> = [];
    if (product.categoryId) {
      const [category] = await db.select({ name: categories.name, parentId: categories.parentId }).from(categories).where(eq(categories._id, product.categoryId)).limit(1);
      names.push(category?.name ?? null);
      if (category?.parentId) {
        const [parent] = await db.select({ name: categories.name }).from(categories).where(eq(categories._id, category.parentId)).limit(1);
        names.push(parent?.name ?? null);
      }
    }
    if (!isMinibarCategory(names)) throw new ValidationError({ productId: ["Put the product in the \"Minibar\" category first"] });
  }
  const itemId = newId();
  try {
    await withTransaction("hotel.minibar.item.add", async (tx) => {
      await tx.insert(hotelRoomTypeMinibarItems).values({ _id: itemId, roomTypeId: typeId, productId, variantId, kind, parLevel, unitPrice: kind === "supply" ? null : (input.unitPrice ?? null), sortOrder: input.sortOrder ?? 0, createdBy: isId(actor.userId) ? actor.userId.toLowerCase() : null });
      await audit(auditOf(actor), { action: "CREATE", resource: "hotelMinibar", resourceId: itemId, resourceName: `${type.name}: ${product.name}`, changes: { after: { kind, parLevel, unitPrice: input.unitPrice ?? null } } }, { tx });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError(`${type.name} already lists ${product.name}`);
    throw error;
  }
  return (await itemsOfTypes(db, [typeId])).get(typeId) ?? [];
}

/** Takes an item off its room type (`hotel.setup`); past counts keep its name and price. */
export async function archiveMinibarItem(itemId: string, actor: HotelOpsActor): Promise<MinibarItemView[]> {
  requireOps(actor, HOTEL_KEYS.setup);
  const id = idOrNotFound(itemId, "Item not found");
  const typeId = await withTransaction("hotel.minibar.item.archive", async (tx) => {
    const [row] = await tx.select().from(hotelRoomTypeMinibarItems).where(eq(hotelRoomTypeMinibarItems._id, id)).for("update").limit(1);
    if (!row || row.status !== "active") throw new NotFoundError("Item not found");
    await tx.update(hotelRoomTypeMinibarItems).set({ status: "archived", updatedAt: new Date() }).where(eq(hotelRoomTypeMinibarItems._id, id));
    await audit(auditOf(actor), { action: "DELETE", resource: "hotelMinibar", resourceId: id, resourceName: "Minibar item", changes: { before: { status: "active" }, after: { status: "archived" } } }, { tx });
    return String(row.roomTypeId);
  });
  return (await itemsOfTypes(db, [typeId])).get(typeId) ?? [];
}

// ── The check-out sheet ─────────────────────────────────────────────────────────────────────

export interface MinibarSheetRoom {
  roomId: string;
  roomNumber: string;
  roomType: string;
  reservationRoomId: string;
  items: Array<MinibarItemView & { prefill: number }>;
  /** The check-out count once confirmed (its charges posted, or still being posted). */
  checkOut: MinibarCountView | null;
  stayOvers: MinibarCountView[];
}

export interface MinibarSheet {
  reservationId: string;
  number: string;
  status: string;
  rooms: MinibarSheetRoom[];
}

/** The stay's rooms with their items, what the stay-over counts found and the check-out count (any front-desk or housekeeping reader). */
export async function minibarSheet(reservationId: string, viewer: HotelViewer): Promise<MinibarSheet> {
  requireReader(viewer);
  const id = idOrNotFound(reservationId, "Booking not found");
  const [row] = await db.select().from(hotelReservations).where(eq(hotelReservations._id, id)).limit(1);
  if (!row || !canAccessLocation(viewer.scope, row.locationId)) throw new NotFoundError("Booking not found");
  const lines = await activeLinesOf(db, row._id);
  const rooms = await roomsByLine(db, row._id, addDays(row.departure, -1));
  const typeIds = [...new Set([...rooms.values()].map((room) => String(room.roomTypeId)))];
  const items = await itemsOfTypes(db, typeIds);
  const types = typeIds.length ? await db.select({ id: hotelRoomTypes._id, name: hotelRoomTypes.name }).from(hotelRoomTypes).where(inArray(hotelRoomTypes._id, typeIds)) : [];
  const typeName = new Map(types.map((type) => [String(type.id), type.name]));
  const counts = await db.select().from(hotelMinibarCounts).where(and(eq(hotelMinibarCounts.reservationId, row._id), ne(hotelMinibarCounts.status, "void"))).orderBy(asc(hotelMinibarCounts.createdAt));
  const out: MinibarSheetRoom[] = [];
  for (const line of lines) {
    const room = rooms.get(line._id);
    if (!room) continue;
    const mine = counts.filter((count) => String(count.roomId) === String(room._id));
    const stayOvers = mine.filter((count) => count.source === "stay_over");
    const prefill = prefillFromStayOvers(stayOvers);
    out.push({
      roomId: String(room._id),
      roomNumber: room.number,
      roomType: typeName.get(String(room.roomTypeId)) ?? "",
      reservationRoomId: String(line._id),
      items: (items.get(String(room.roomTypeId)) ?? []).map((item) => ({ ...item, prefill: prefill.get(item.id) ?? 0 })),
      checkOut: (() => {
        const found = mine.find((count) => count.source === "check_out");
        return found ? countView(found) : null;
      })(),
      stayOvers: stayOvers.map(countView),
    });
  }
  return { reservationId: String(row._id), number: row.number, status: row.status, rooms: out };
}

// ── Prepare check-out: count, stock once, charge once ──────────────────────────────────────

/** A count still `counted` this long after it was made is taken for a crash between its stock and its charges, and finished. */
const POSTING_GRACE_MS = 60_000;

/**
 * The desk confirms a room's minibar count at Prepare check-out (see the module comment). Answers the count; a second confirm
 * answers the first count and posts nothing again.
 */
export async function confirmCheckOutMinibar(reservationId: string, input: { roomId: string; lines: CountedQuantity[]; requestKey?: string | null }, actor: HotelActor): Promise<MinibarCountView> {
  requireDesk(actor.viewer, FRONT_DESK_KEYS.frontDesk);
  requireDesk(actor.viewer, FRONT_DESK_KEYS.folio, "Charging the minibar needs the right to post folio charges");
  const roomId = idOrNotFound(input.roomId, "Room not found");
  const requestKey = typeof input.requestKey === "string" && input.requestKey.trim() ? input.requestKey.trim().slice(0, 100) : null;
  const actorId = actorIdOf(actor.viewer);
  let ledger: StockLedgerResult | null = null;
  let adjustmentId: string | null = null;
  const made = await inStockTransaction("hotel.minibar.checkOut", async (tx) => {
    ledger = null;
    adjustmentId = null;
    const row = await lockStay(tx, reservationId, actor.viewer);
    const [existing] = await tx
      .select()
      .from(hotelMinibarCounts)
      .where(and(eq(hotelMinibarCounts.reservationId, row._id), eq(hotelMinibarCounts.roomId, roomId), eq(hotelMinibarCounts.source, "check_out"), ne(hotelMinibarCounts.status, "void")))
      .limit(1);
    if (existing) return { id: String(existing._id), created: false };
    if (row.status !== "in_house") throw new ConflictError(row.status === "checked_out" ? "The guest has checked out: a charge found now goes on a supplemental invoice" : "The guest is not checked in");
    const lines = await activeLinesOf(tx, row._id);
    const rooms = await roomsByLine(tx, row._id, addDays(row.departure, -1));
    const line = lines.find((entry) => String(rooms.get(entry._id)?._id ?? "") === roomId);
    const room = line ? rooms.get(line._id) : undefined;
    if (!line || !room) throw new NotFoundError("This room is not one of the stay's");
    const items = (await itemsOfTypes(tx, [String(room.roomTypeId)])).get(String(room.roomTypeId)) ?? [];
    failIf(countProblems(facts(items), input.lines));
    const counted = countLines(facts(items), input.lines);
    const id = newId();
    try {
      await tx.insert(hotelMinibarCounts).values({ _id: id, reservationId: row._id, roomId, locationId: row.locationId, source: "check_out", status: "counted", lines: counted, total: countTotal(counted), countedBy: actorId, requestKey });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictError("This room was counted meanwhile: open the sheet again");
      throw error;
    }
    if (counted.length) {
      const recorded = await recordAppliedAdjustment(
        {
          locationId: row.locationId,
          reason: "internal_use",
          movementKind: "adjustment",
          note: `Hotel ${row.number}, room ${room.number}: minibar and room supplies used (${countTag(id)})`,
          lines: counted.map((entry) => ({ productId: entry.productId, variantId: entry.variantId, qtyChange: -entry.quantity })),
          source: { kind: "manual", id, number: countTag(id) },
          actor: { userId: actorId ?? undefined, name: undefined },
        },
        tx,
      );
      ledger = recorded.ledger;
      adjustmentId = String(recorded.adjustment._id);
      await tx.update(hotelMinibarCounts).set({ adjustmentId, updatedAt: new Date() }).where(eq(hotelMinibarCounts._id, id));
    }
    await audit(actor.audit, { action: "CREATE", resource: "hotelMinibar", resourceId: id, resourceName: `${row.number} · room ${room.number}`, metadata: { event: "check_out_count", lines: counted.length, total: countTotal(counted), tag: countTag(id) } }, { tx });
    return { id, created: true };
  });
  const done = ledger as StockLedgerResult | null;
  if (done) await done.afterCommit();
  if (adjustmentId) await postStockAdjustmentSafely(adjustmentId);
  const [count] = await db.select().from(hotelMinibarCounts).where(eq(hotelMinibarCounts._id, made.id)).limit(1);
  if (!count) throw new NotFoundError("Count not found");
  // Another confirm made it a moment ago and is posting its charges: it finishes them.
  if (!made.created && count.status === "counted" && Date.now() - count.createdAt.getTime() < POSTING_GRACE_MS) return countView(count);
  return postCountCharges(count, actor);
}

/** Puts a check-out count's minibar lines on the guest's folio (lane B's `postCharge`), each once (found again by its tag). */
async function postCountCharges(count: CountRow, actor: HotelActor): Promise<MinibarCountView> {
  if (count.status !== "counted") return countView(count);
  const charges = chargedLines(count.lines ?? []);
  let folioId = count.folioId ? String(count.folioId) : null;
  if (charges.length) {
    if (!folioId) {
      await prepareFolioNumber();
      folioId = await withTransaction("hotel.minibar.folio", async (tx) => {
        const [reservation] = await tx.select().from(hotelReservations).where(eq(hotelReservations._id, count.reservationId)).limit(1).for("update");
        if (!reservation) throw new NotFoundError("Booking not found");
        const lines = await activeLinesOf(tx, reservation._id);
        const rooms = await roomsByLine(tx, reservation._id, addDays(reservation.departure, -1));
        const line = lines.find((entry) => String(rooms.get(entry._id)?._id ?? "") === String(count.roomId));
        const folio = await chargeFolioFor(tx, reservation, line ? line._id : null, "extra", actorIdOf(actor.viewer));
        await tx.update(hotelMinibarCounts).set({ folioId: folio._id, updatedAt: new Date() }).where(eq(hotelMinibarCounts._id, count._id));
        return String(folio._id);
      });
    }
    const tag = countTag(String(count._id));
    const posted = await db.select({ description: hotelFolioLines.description }).from(hotelFolioLines).where(and(eq(hotelFolioLines.folioId, folioId), eq(hotelFolioLines.entry, "charge")));
    const already = new Set(posted.map((line) => line.description));
    for (const line of charges) {
      const description = chargeDescription(line, tag);
      if (already.has(description)) continue;
      await postCharge(folioId, { kind: "extra", description, quantity: line.quantity, unitPrice: line.unitPrice }, actor);
      already.add(description);
    }
  }
  const now = new Date();
  const [done] = await db
    .update(hotelMinibarCounts)
    .set({ status: "posted", postedAt: now, folioId, updatedAt: now })
    .where(and(eq(hotelMinibarCounts._id, count._id), eq(hotelMinibarCounts.status, "counted")))
    .returning();
  if (done) return countView(done);
  const [fresh] = await db.select().from(hotelMinibarCounts).where(eq(hotelMinibarCounts._id, count._id)).limit(1);
  return countView(fresh!);
}

// ── Stay-over cleaning ──────────────────────────────────────────────────────────────────────

/** A task's count (the stay-over count it took), or null. */
export async function minibarCountOfTask(taskId: string): Promise<MinibarCountView | null> {
  const [row] = await db.select().from(hotelMinibarCounts).where(and(eq(hotelMinibarCounts.taskId, taskId), ne(hotelMinibarCounts.status, "void"))).orderBy(desc(hotelMinibarCounts.createdAt)).limit(1);
  return row ? countView(row) : null;
}

/** The items a task's room is stocked with (its room type's), for the stay-over count. */
export async function minibarItemsOfTask(taskId: string, viewer: HotelOpsActor): Promise<MinibarItemView[]> {
  requireOps(viewer, HOUSEKEEPING_READERS);
  const id = idOrNotFound(taskId, "Task not found");
  const [task] = await db.select({ locationId: hotelHousekeepingTasks.locationId, roomTypeId: hotelRooms.roomTypeId }).from(hotelHousekeepingTasks).innerJoin(hotelRooms, eq(hotelRooms._id, hotelHousekeepingTasks.roomId)).where(eq(hotelHousekeepingTasks._id, id)).limit(1);
  if (!task || !canAccessLocation(viewer.scope, task.locationId)) throw new NotFoundError("Task not found");
  return (await itemsOfTypes(db, [String(task.roomTypeId)])).get(String(task.roomTypeId)) ?? [];
}

/**
 * The housekeeper's count at a stay-over cleaning (`hotel.housekeeping`; see the module comment): shown on the task, its
 * supplies out of stock, nothing charged. Once per task (a second count answers the first).
 */
export async function recordStayOverCount(taskId: string, input: { lines: CountedQuantity[] }, actor: HotelOpsActor): Promise<MinibarCountView> {
  requireOps(actor, HOTEL_OPS_KEYS.housekeeping);
  const id = idOrNotFound(taskId, "Task not found");
  const userId = isId(actor.userId) ? actor.userId.toLowerCase() : null;
  let ledger: StockLedgerResult | null = null;
  let adjustmentId: string | null = null;
  const countId = await inStockTransaction("hotel.minibar.stayOver", async (tx) => {
    ledger = null;
    adjustmentId = null;
    const [task] = await tx.select().from(hotelHousekeepingTasks).where(eq(hotelHousekeepingTasks._id, id)).for("update").limit(1);
    if (!task || !canAccessLocation(actor.scope, task.locationId)) throw new NotFoundError("Task not found");
    const [existing] = await tx.select({ id: hotelMinibarCounts._id }).from(hotelMinibarCounts).where(and(eq(hotelMinibarCounts.taskId, task._id), ne(hotelMinibarCounts.status, "void"))).limit(1);
    if (existing) return String(existing.id);
    if (task.kind !== "stay_over" || !task.reservationId) throw new ConflictError("Only a stay-over cleaning counts the minibar: the check-out counts it at the desk");
    if (task.status === "cancelled") throw new ConflictError("A cancelled task takes no count");
    const [room] = await tx.select({ number: hotelRooms.number, roomTypeId: hotelRooms.roomTypeId }).from(hotelRooms).where(eq(hotelRooms._id, task.roomId)).limit(1);
    const items = (await itemsOfTypes(tx, [String(room!.roomTypeId)])).get(String(room!.roomTypeId)) ?? [];
    failIf(countProblems(facts(items), input.lines));
    const counted = countLines(facts(items), input.lines);
    const madeId = newId();
    const now = new Date();
    // Nothing is charged at a stay-over: the count is finished (`posted`) when it is recorded.
    await tx.insert(hotelMinibarCounts).values({ _id: madeId, reservationId: task.reservationId, roomId: task.roomId, locationId: task.locationId, source: "stay_over", taskId: task._id, status: "posted", postedAt: now, lines: counted, total: countTotal(counted), countedBy: userId });
    const supplies = counted.filter((line) => line.kind === "supply");
    if (supplies.length) {
      const recorded = await recordAppliedAdjustment(
        {
          locationId: task.locationId,
          reason: "internal_use",
          movementKind: "adjustment",
          note: `Hotel room ${room!.number}: room supplies used at the stay-over cleaning (${countTag(madeId)})`,
          lines: supplies.map((line) => ({ productId: line.productId, variantId: line.variantId, qtyChange: -line.quantity })),
          source: { kind: "manual", id: madeId, number: countTag(madeId) },
          actor: { userId: userId ?? undefined, name: actor.name },
        },
        tx,
      );
      ledger = recorded.ledger;
      adjustmentId = String(recorded.adjustment._id);
      await tx.update(hotelMinibarCounts).set({ adjustmentId, updatedAt: now }).where(eq(hotelMinibarCounts._id, madeId));
    }
    await audit(auditOf(actor), { action: "CREATE", resource: "hotelMinibar", resourceId: madeId, resourceName: `Room ${room!.number}`, metadata: { event: "stay_over_count", lines: counted.length, tag: countTag(madeId) } }, { tx });
    return madeId;
  });
  const done = ledger as StockLedgerResult | null;
  if (done) await done.afterCommit();
  if (adjustmentId) await postStockAdjustmentSafely(adjustmentId);
  const [row] = await db.select().from(hotelMinibarCounts).where(eq(hotelMinibarCounts._id, countId)).limit(1);
  return countView(row!);
}
