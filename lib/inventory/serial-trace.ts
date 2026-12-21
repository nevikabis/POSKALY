import { and, asc, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { unambiguousSerial } from "./serials";
import { db } from "@/lib/pg/client";
import { customers, goodsReceipts, locations, products, productVariants, sales, stockSerialEvents, stockSerials } from "@/lib/pg/schema";
import type { SerialEventKind, SerialRefType, SerialStatus } from "@/lib/inventory/serial-values";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation } from "@/lib/access/scope";
import { AuthorizationError, NotFoundError } from "@/lib/api/errors";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { isValidId } from "@/lib/ids";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { isInWarranty, warrantyDaysLeft } from "@/lib/warranty/warranty-rules";
import type { InventoryViewer } from "@/lib/inventory/inventory-actor";
import { normalizeSerial } from "@/lib/inventory/serial-rules";
import { itemGradePrices, unitFactsOf, type ActivationView, type GradeView, type UnitGrade } from "@/lib/electronics/device-units";
import { unitPhotoFilesOf } from "@/lib/electronics/unit-photos";

/**
 * BT T1 Electronics (D-769; 00-shared-foundations.md "Serial number ও unit trace"): one physical unit followed by its
 * serial or either IMEI: what it is, where it is now, every step it took (received, moved, sold, returned, …) with the
 * document's number, and, once sold, the sale and the customer with the warranty today. Also the units a customer holds
 * (bought and not returned), and the units in stock at a branch a till may pick from.
 *
 * Seeing a unit needs `inventory.view`, `inventory.warranty` or `sales.view`; the till's list needs `pos.access`. A unit at
 * a branch the person cannot work at is not named (its sale is shown only to someone who may see that branch).
 */

export interface SerialTraceEvent {
  kind: SerialEventKind;
  refType: SerialRefType;
  refId: string | null;
  /** The document's number when it has one (a sale's, a receipt's). */
  refNumber: string | null;
  at: string;
  receiptDay?: string | null;
  fromLocation: string | null;
  toLocation: string | null;
  note: string | null;
}

export interface SerialUnitView {
  id: string;
  serial: string;
  serial2: string | null;
  productId: string;
  name: string;
  status: SerialStatus;
  location: { id: string; name: string } | null;
  soldAt: string | null;
  warrantyUntil: string | null;
  inWarranty: boolean;
  daysLeft: number | null;
  /** The sale that holds it now (status sold), with its customer. */
  sale: { id: string; number: string; soldAt: string; customer: { id: string | null; name: string | null; phone: string | null } } | null;
  /** BT T3 Electronics (D-771): its first activation (and whether before its sale) and its grade; null: none recorded. */
  activation: ActivationView | null;
  grade: GradeView | null;
  events: SerialTraceEvent[];
}

const SEE = ["inventory.view", "inventory.warranty", "sales.view"] as const;

function requireSeeing(viewer: Pick<InventoryViewer, "permissions">): void {
  if (!SEE.some((key) => hasPermission(viewer.permissions, key))) throw new AuthorizationError("You cannot look up serial numbers");
}

type UnitRow = { id: string; serial: string; serial2: string | null; serialDisplay: string | null; serial2Display: string | null; productId: string; variantId: string | null; status: SerialStatus; locationId: string | null; soldAt: Date | null; warrantyUntil: string | null };

async function viewsOf(units: readonly UnitRow[], viewer: InventoryViewer): Promise<SerialUnitView[]> {
  if (units.length === 0) return [];
  const ids = units.map((unit) => unit.id);
  const [names, variantNames, events, places] = await Promise.all([
    db.select({ id: products._id, name: products.name }).from(products).where(inArray(products._id, [...new Set(units.map((unit) => unit.productId))])),
    units.some((unit) => unit.variantId)
      ? db.select({ id: productVariants._id, name: productVariants.name }).from(productVariants).where(inArray(productVariants._id, units.flatMap((unit) => (unit.variantId ? [unit.variantId] : []))))
      : Promise.resolve([] as Array<{ id: string; name: string }>),
    db.select().from(stockSerialEvents).where(inArray(stockSerialEvents.serialId, ids)).orderBy(asc(stockSerialEvents.at), asc(stockSerialEvents._id)),
    db.select({ id: locations._id, name: locations.name }).from(locations),
  ]);
  const place = new Map(places.map((row) => [String(row.id), row.name]));
  const saleIds = [...new Set(events.filter((event) => event.refId && ["sale", "sale_return", "void", "trade_in"].includes(event.refType)).map((event) => String(event.refId)))];
  const receiptIds = [...new Set(events.filter((event) => event.refId && event.refType === "receipt").map((event) => String(event.refId)))];
  const [saleRows, receiptRows] = await Promise.all([
    saleIds.length
      ? db.select({ id: sales._id, number: sales.number, soldAt: sales.soldAt, locationId: sales.locationId, customerId: sales.customerId, customerName: sales.customerName, phone: customers.phone })
          .from(sales)
          .leftJoin(customers, eq(customers._id, sales.customerId))
          .where(inArray(sales._id, saleIds))
      : Promise.resolve([]),
    receiptIds.length ? db.select({ id: goodsReceipts._id, number: goodsReceipts.number }).from(goodsReceipts).where(inArray(goodsReceipts._id, receiptIds)) : Promise.resolve([]),
  ]);
  const saleOf = new Map(saleRows.map((row) => [String(row.id), row]));
  const numberOf = new Map<string, string>([...saleRows.map((row) => [String(row.id), row.number] as const), ...receiptRows.map((row) => [String(row.id), row.number] as const)]);
  const productName = new Map(names.map((row) => [String(row.id), row.name]));
  const variantName = new Map(variantNames.map((row) => [String(row.id), row.name]));
  const timeZone = resolveTimeZone((await getSettingsLean()).general?.timezone);
  const day = businessDay(new Date(), timeZone);
  const facts = await unitFactsOf(units.map((unit) => ({ id: unit.id, status: unit.status, soldAt: unit.soldAt })));
  return units.map((unit) => {
    const mine = events.filter((event) => String(event.serialId) === unit.id);
    const lastSold = [...mine].reverse().find((event) => event.kind === "sold" && event.refType === "sale" && event.refId);
    const sale = unit.status === "sold" && lastSold ? saleOf.get(String(lastSold.refId)) : undefined;
    const seesSale = sale ? canAccessLocation(viewer.scope, String(sale.locationId)) : false;
    const until = unit.status === "sold" ? unit.warrantyUntil : null;
    const base = productName.get(unit.productId) ?? "";
    return {
      id: unit.id,
      serial: unit.serialDisplay ?? unit.serial,
      serial2: unit.serial2Display ?? unit.serial2,
      productId: unit.productId,
      name: unit.variantId && variantName.get(unit.variantId) ? `${base} / ${variantName.get(unit.variantId)}` : base,
      status: unit.status,
      location: unit.locationId ? { id: unit.locationId, name: place.get(unit.locationId) ?? "" } : null,
      soldAt: unit.soldAt ? unit.soldAt.toISOString() : null,
      warrantyUntil: until,
      inWarranty: isInWarranty(until, day),
      daysLeft: warrantyDaysLeft(until, day),
      sale:
        sale && seesSale
          ? { id: String(sale.id), number: sale.number, soldAt: sale.soldAt.toISOString(), customer: { id: sale.customerId ?? null, name: sale.customerName ?? null, phone: sale.phone ?? null } }
          : null,
      activation: facts.get(unit.id)?.activation ?? null,
      grade: facts.get(unit.id)?.grade ?? null,
      events: mine.map((event) => ({
        kind: event.kind,
        refType: event.refType,
        refId: event.refId ?? null,
        refNumber: event.refId ? (numberOf.get(String(event.refId)) ?? null) : null,
        at: event.at.toISOString(),
        receiptDay: event.receiptDay ?? (event.kind === "in_stock" && event.refType === "receipt" ? businessDay(event.at, timeZone) : null),
        fromLocation: event.fromLocationId ? (place.get(String(event.fromLocationId)) ?? null) : null,
        toLocation: event.toLocationId ? (place.get(String(event.toLocationId)) ?? null) : null,
        note: event.note ?? null,
      })),
    };
  });
}

const unitColumns = {
  id: stockSerials._id,
  serial: stockSerials.serial,
  serial2: stockSerials.serial2,
  serialDisplay: stockSerials.serialDisplay,
  serial2Display: stockSerials.serial2Display,
  productId: stockSerials.productId,
  variantId: stockSerials.variantId,
  status: stockSerials.status,
  locationId: stockSerials.locationId,
  soldAt: stockSerials.soldAt,
  warrantyUntil: stockSerials.warrantyUntil,
};

/** A unit (or the few that share a number across products) by its serial or either IMEI. */
export async function traceSerial(query: string, viewer: InventoryViewer): Promise<SerialUnitView[]> {
  requireSeeing(viewer);
  const serial = normalizeSerial(query);
  if (!serial) return [];
  const rows = (await db
    .select(unitColumns)
    .from(stockSerials)
    .where(or(eq(stockSerials.serial, serial), eq(stockSerials.serial2, serial)))
    .orderBy(desc(stockSerials.updatedAt))
    .limit(10)) as UnitRow[];
  // A unit in stock or moving at a branch the person cannot work at is not theirs to see; a sold one is named (its sale hides itself).
  const visible = rows.filter((row) => row.status === "sold" || !row.locationId || canAccessLocation(viewer.scope, row.locationId));
  return viewsOf(visible, viewer);
}

/** The units a customer bought and holds now (sold to them, not returned), newest first. */
export async function customerSerialUnits(customerId: string, viewer: InventoryViewer): Promise<SerialUnitView[]> {
  requireSeeing(viewer);
  if (!isValidId(customerId)) throw new NotFoundError("Customer not found");
  const rows = (await db
    .selectDistinct(unitColumns)
    .from(stockSerials)
    .innerJoin(stockSerialEvents, and(eq(stockSerialEvents.serialId, stockSerials._id), eq(stockSerialEvents.kind, "sold"), eq(stockSerialEvents.refType, "sale")))
    .innerJoin(sales, eq(sales._id, stockSerialEvents.refId))
    .where(and(eq(sales.customerId, customerId.toLowerCase()), eq(stockSerials.status, "sold")))
    .limit(200)) as UnitRow[];
  const views = await viewsOf(rows, viewer);
  return views.filter((view) => view.sale?.customer.id === customerId.toLowerCase()).sort((a, b) => (b.soldAt ?? "").localeCompare(a.soldAt ?? ""));
}

export interface AvailableSerial {
  serial: string;
  serial2: string | null;
  /** BT T3 Electronics (D-771): the unit's grade (and battery health), and whether it was activated before this sale. */
  grade: UnitGrade | null;
  batteryHealth: number | null;
  activated: boolean;
  /** The grade's price for this item, when the product has one. */
  gradePrice: number | null;
  /** BT E (D-775): the unit's condition photos (uploaded file ids, in order); empty: none. */
  photos: string[];
}

/** The units of an item in stock at a branch, for the till's pick (`pos.access`); at most 500, oldest first. */
export async function availableSerials(input: { productId: string; variantId?: string | null; locationId: string }, viewer: Pick<InventoryViewer, "permissions" | "scope">): Promise<AvailableSerial[]> {
  if (!hasPermission(viewer.permissions, "pos.access") && !SEE.some((key) => hasPermission(viewer.permissions, key))) throw new AuthorizationError("You cannot see this item's serial numbers");
  if (!isValidId(input.productId) || !isValidId(input.locationId)) throw new NotFoundError("Product not found");
  if (!canAccessLocation(viewer.scope, input.locationId.toLowerCase())) throw new NotFoundError("Branch not found");
  const rows = await db
    .select({ id: stockSerials._id, serial: stockSerials.serial, serial2: stockSerials.serial2, status: stockSerials.status, soldAt: stockSerials.soldAt })
    .from(stockSerials)
    .where(
      and(
        eq(stockSerials.productId, input.productId.toLowerCase()),
        input.variantId ? eq(stockSerials.variantId, input.variantId.toLowerCase()) : isNull(stockSerials.variantId),
        eq(stockSerials.locationId, input.locationId.toLowerCase()),
        eq(stockSerials.status, "in_stock"),
        unambiguousSerial(),
      ),
    )
    .orderBy(asc(stockSerials.createdAt), asc(stockSerials.serial))
    .limit(500);
  const facts = await unitFactsOf(rows.map((row) => ({ id: String(row.id), status: row.status, soldAt: row.soldAt })));
  const photos = await unitPhotoFilesOf(rows.map((row) => String(row.id)));
  const prices = facts.size > 0 ? await itemGradePrices(input.productId.toLowerCase(), input.variantId ? input.variantId.toLowerCase() : null) : {};
  return rows.map((row) => {
    const fact = facts.get(String(row.id));
    const grade = fact?.grade?.grade ?? null;
    return {
      serial: row.serial,
      serial2: row.serial2 ?? null,
      grade,
      batteryHealth: fact?.grade?.batteryHealth ?? null,
      activated: fact?.activation != null,
      gradePrice: grade ? (prices[grade] ?? null) : null,
      photos: photos.get(String(row.id)) ?? [],
    };
  });
}
