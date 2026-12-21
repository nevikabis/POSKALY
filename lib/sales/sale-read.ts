import "server-only";

import { getSettingsLean } from "../settings/settings-store";
import { normalizePosSettings } from "../settings/sections/pos";
import { documentSerials } from "../inventory/serials";

// The modules that register sale detail extras (L1) load with the tenders.
import "@/lib/sales/tender-modules";
import { and, count, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { idOf } from "@/lib/accounting/books-db";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { isValidId } from "@/lib/ids";
import { db } from "@/lib/pg/client";
import { customers, kioskOrders, locations, registers, saleReturnLines, saleReturns, sales, saleTenders, users } from "@/lib/pg/schema";
import { saleScopeCondition } from "@/lib/sales/sale-access";
import { containsIgnoringCase, customerIdsByPhoneDigits, customerIdsBySearch, startsWithIgnoringCase } from "@/lib/sales/sale-db";
import { collectSaleDetailExtras } from "@/lib/sales/sale-detail-extras";
import { saleReturnsOf, salesOf, type SaleRecord, type SaleReturnRecord } from "@/lib/sales/sale-record";
import { packageUsesOfSale, providerNamesOf } from "@/lib/sales/line-provider";
import type { ExchangeStatus, RefundMethod, ReturnCondition, SaleChannel, SalePaymentStatus, SaleStatus } from "@/lib/sales/sale-types";
import type { TenderKind } from "@/lib/settings/sections/tenders";

/**
 * Reading sales: the back-office list and detail, and the till's lookup of
 * a receipt (by number, by the provisional number an offline sale was printed
 * with, or by the customer's phone) for a return, a balance or a receipt sent
 * again. Every read takes the viewer's scope.
 */

export interface SaleRow {
  id: string;
  number: string;
  channel: SaleChannel;
  status: SaleStatus;
  paymentStatus: SalePaymentStatus;
  soldAt: string;
  locationId: string;
  locationName: string;
  registerId: string | null;
  registerName: string;
  cashierId: string;
  cashierName: string;
  /** G12: who made the sale on the floor; null when none was named. */
  salespersonId: string | null;
  salespersonName: string;
  customerId: string | null;
  customerName: string;
  currency: string;
  total: number;
  paidAmount: number;
  due: number;
  dueKind: SaleRecord["dueKind"];
  returnedTotal: number;
  lineCount: number;
  itemCount: number;
  localReceiptNumber?: string;
  offline: boolean;
  oversold: boolean;
}

export interface SaleListQuery {
  search?: string;
  channel?: SaleChannel;
  status?: SaleStatus | "open_due";
  locationId?: string;
  registerId?: string;
  cashierId?: string;
  customerId?: string;
  paymentStatus?: SalePaymentStatus;
  /** Only ordinary POS sales that settle a customer kiosk order. */
  kioskOnly?: boolean;
  /** A tender kind the sale was paid with, at least once. */
  method?: TenderKind;
  /** The sale's total, inclusive at both ends. */
  minTotal?: number;
  maxTotal?: number;
  from?: Date;
  to?: Date;
  page?: number;
  limit?: number;
}

export type NameMaps = {
  locations: Map<string, string>;
  registers: Map<string, string>;
  users: Map<string, string>;
};

/** What a list row reads of a sale: its own fields and its lines' quantities. */
export type SaleRowSource = Pick<
  SaleRecord,
  | "_id"
  | "number"
  | "channel"
  | "status"
  | "paymentStatus"
  | "soldAt"
  | "locationId"
  | "registerId"
  | "cashierId"
  | "salespersonId"
  | "customerId"
  | "customerName"
  | "currency"
  | "total"
  | "paidAmount"
  | "due"
  | "dueKind"
  | "returnedTotal"
  | "localReceiptNumber"
  | "syncedAt"
  | "oversoldLines"
> & { lines: ReadonlyArray<{ qty: number }> };

export async function namesFor(sales: ReadonlyArray<{ locationId: unknown; registerId?: unknown; cashierId: unknown; salespersonId?: unknown }>): Promise<NameMaps> {
  const ids = (values: unknown[]) => [...new Set(values.filter(Boolean).map(String))].filter((id) => isValidId(id)).map(idOf);
  const locationIds = ids(sales.map((sale) => sale.locationId));
  const registerIds = ids(sales.map((sale) => sale.registerId));
  const userIds = ids(sales.flatMap((sale) => [sale.cashierId, sale.salespersonId]));
  const [locationRows, registerRows, userRows] = await Promise.all([
    locationIds.length ? db.select({ _id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, locationIds)) : [],
    registerIds.length ? db.select({ _id: registers._id, name: registers.name }).from(registers).where(inArray(registers._id, registerIds)) : [],
    userIds.length ? db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, userIds)) : [],
  ]);
  return {
    locations: new Map(locationRows.map((row) => [row._id, row.name])),
    registers: new Map(registerRows.map((row) => [row._id, row.name])),
    users: new Map(userRows.map((row) => [row.id, row.name || row.email || ""])),
  };
}

/**
 * The units a sale holds, a combo counted as the whole combos it was sold as
 * (docs/COMBO_PLAN.md §6 Phase 4A): one Family Pack is one item, not its
 * rice, oil and meat. Lines sold on their own count their units.
 */
export function itemsOn(lines: ReadonlyArray<{ qty: number; comboId?: string; comboQtyEach?: number }>): number {
  const combos = new Set<string>();
  let count = 0;
  for (const line of lines) {
    if (!line.comboId || !line.comboQtyEach) count += line.qty;
    else if (!combos.has(line.comboId)) {
      combos.add(line.comboId);
      count += Math.round(line.qty / line.comboQtyEach);
    }
  }
  return count;
}

export function toSaleRow(sale: SaleRowSource, names: NameMaps): SaleRow {
  return {
    id: String(sale._id),
    number: sale.number,
    channel: sale.channel,
    status: sale.status,
    paymentStatus: sale.paymentStatus,
    soldAt: new Date(sale.soldAt).toISOString(),
    locationId: String(sale.locationId),
    locationName: names.locations.get(String(sale.locationId)) ?? "",
    registerId: sale.registerId ? String(sale.registerId) : null,
    registerName: sale.registerId ? (names.registers.get(String(sale.registerId)) ?? "") : "",
    cashierId: String(sale.cashierId),
    cashierName: names.users.get(String(sale.cashierId)) ?? "",
    salespersonId: sale.salespersonId ? String(sale.salespersonId) : null,
    salespersonName: sale.salespersonId ? (names.users.get(String(sale.salespersonId)) ?? "") : "",
    customerId: sale.customerId ? String(sale.customerId) : null,
    customerName: sale.customerName ?? "",
    currency: sale.currency,
    total: sale.total,
    paidAmount: sale.paidAmount,
    due: sale.due,
    dueKind: sale.dueKind,
    returnedTotal: sale.returnedTotal,
    lineCount: sale.lines.length,
    itemCount: itemsOn(sale.lines),
    ...(sale.localReceiptNumber ? { localReceiptNumber: sale.localReceiptNumber } : {}),
    offline: Boolean(sale.syncedAt),
    oversold: Boolean(sale.oversoldLines?.length),
  };
}

/** The sales a typed term finds by the customer's phone: four digits or more (Mongo's `phoneKeys: { $in }`). */
async function customerPhoneCondition(term: string, column: typeof sales.customerId): Promise<SQL | null> {
  const digits = term.replace(/\D/g, "");
  if (digits.length < 4) return null;
  const ids = await customerIdsByPhoneDigits(digits);
  return ids.length ? inArray(column, ids) : null;
}

/**
 * The condition for the list's query inside the viewer's scope, or null when
 * the query names a branch the viewer cannot see (nothing can match). The
 * list and the export read the same condition, so a file holds exactly the
 * rows the screen filtered to.
 */
export async function saleListFilter(query: Omit<SaleListQuery, "page" | "limit">, scope: LocationScope): Promise<SQL | null> {
  const conditions: Array<SQL | undefined> = [saleScopeCondition(scope)];
  if (query.channel) conditions.push(eq(sales.channel, query.channel));
  if (query.status === "open_due") conditions.push(gt(sales.due, 0), ne(sales.status, "voided"));
  else if (query.status) conditions.push(eq(sales.status, query.status));
  if (query.locationId && isValidId(query.locationId)) {
    if (!canAccessLocation(scope, query.locationId)) return null;
    conditions.push(eq(sales.locationId, idOf(query.locationId)));
  }
  if (query.registerId && isValidId(query.registerId)) conditions.push(eq(sales.registerId, idOf(query.registerId)));
  if (query.cashierId && isValidId(query.cashierId)) conditions.push(eq(sales.cashierId, idOf(query.cashierId)));
  if (query.customerId && isValidId(query.customerId)) conditions.push(eq(sales.customerId, idOf(query.customerId)));
  if (query.paymentStatus) conditions.push(eq(sales.paymentStatus, query.paymentStatus));
  if (query.kioskOnly) conditions.push(isNotNull(sales.kioskOrderId));
  if (query.method) {
    conditions.push(sql`exists (select 1 from ${saleTenders} where ${saleTenders.saleId} = ${sales._id} and ${saleTenders.method} = ${query.method})`);
  }
  if (query.minTotal !== undefined) conditions.push(gte(sales.total, query.minTotal));
  if (query.maxTotal !== undefined) conditions.push(lte(sales.total, query.maxTotal));
  if (query.from) conditions.push(gte(sales.soldAt, query.from));
  if (query.to) conditions.push(lt(sales.soldAt, query.to));
  const term = String(query.search || "").trim();
  if (term) {
    const branches: Array<SQL | null> = [
      startsWithIgnoringCase(sales.number, term),
      startsWithIgnoringCase(sales.localReceiptNumber, term),
      containsIgnoringCase(sales.customerName, term),
      await customerPhoneCondition(term, sales.customerId),
    ];
    conditions.push(or(...branches.filter((branch): branch is SQL => branch !== null)));
  }
  return and(...conditions) ?? sql`true`;
}

export async function listSales(
  query: SaleListQuery,
  scope: LocationScope,
): Promise<{ rows: SaleRow[]; total: number; page: number; limit: number }> {
  const filter = await saleListFilter(query, scope);
  if (!filter) return { rows: [], total: 0, page: 1, limit: query.limit ?? 20 };
  const page = Math.max(1, Math.trunc(query.page ?? 1));
  const limit = Math.min(100, Math.max(1, Math.trunc(query.limit ?? 20)));
  const [rows, [counted]] = await Promise.all([
    db
      .select()
      .from(sales)
      .where(filter)
      .orderBy(desc(sales.soldAt), desc(sales._id))
      .offset((page - 1) * limit)
      .limit(limit),
    db.select({ total: count() }).from(sales).where(filter),
  ]);
  const found = await salesOf(rows);
  const names = await namesFor(found);
  return { rows: found.map((sale) => toSaleRow(sale, names)), total: counted?.total ?? 0, page, limit };
}

/**
 * A sale with its names and its returns, for the detail page and the till's dialogs. The
 * lines' cost leaves the server only for `products.view_cost` (`canViewCost`), as every
 * other cost does: `sales.view` alone (a cashier) never reads the margin.
 */
export async function saleDetail(sale: SaleRecord, options: { canViewCost?: boolean } = {}) {
  const [names, returns, serials, settings, kioskOrder, providers, packageUses] = await Promise.all([
    namesFor([sale]),
    db
      .select()
      .from(saleReturns)
      .where(eq(saleReturns.saleId, sale._id))
      .orderBy(desc(saleReturns.returnedAt))
      .then((rows) => saleReturnsOf(rows)),
    documentSerials(db, { type: "sale", id: String(sale._id) }),
    getSettingsLean(),
    sale.kioskOrderId
      ? db
          .select({ id: kioskOrders._id, ticket: kioskOrders.ticket, number: kioskOrders.number })
          .from(kioskOrders)
          .where(and(eq(kioskOrders._id, sale.kioskOrderId), eq(kioskOrders.saleId, sale._id)))
          .limit(1)
          .then(([row]) => row ?? null)
      : null,
    // The stylists the lines name.
    providerNamesOf(sale.lines),
    // The lines a package's use paid.
    packageUsesOfSale(String(sale._id)),
  ]);
  const warrantyCardsEnabled = normalizePosSettings(settings.pos).warrantyCards;
  const stillSold = warrantyCardsEnabled && sale.status !== "voided" && sale.status !== "returned" && serials.size > 0 ? await documentSerials(db, { type: "sale", id: String(sale._id) }, undefined, true) : null;
  const [customer] = sale.customerId
    ? await db.select({ name: customers.name, phone: customers.phone, email: customers.email }).from(customers).where(eq(customers._id, sale.customerId)).limit(1)
    : [];
  return {
    ...toSaleRow(sale, names),
    kioskOrder: kioskOrder ? { id: String(kioskOrder.id), ticket: kioskOrder.ticket, number: kioskOrder.number } : undefined,
    customerPhone: customer?.phone ?? "",
    customerEmail: customer?.email ?? "",
    /** G2: the customer's tax ID as it stood at the sale. */
    customerTaxId: sale.customerTaxId ?? "",
    warrantyCardsEnabled,
    lines: sale.lines.map((line) => ({
      id: String(line._id),
      ...(serials.has(String(line._id)) ? {
        serials: serials.get(String(line._id))!.map((unit) => ({
          id: unit.id,
          serial: unit.serialDisplay ?? unit.serial,
          serial2: unit.serial2Display ?? unit.serial2,
          warrantyUntil: unit.soldOn === String(sale._id) ? unit.warrantyUntil : null,
          canIssueWarranty: stillSold?.get(String(line._id))?.some((sold) => sold.id === unit.id && sold.warrantyUntil !== null) ?? false,
        })),
      } : {}),
      productId: String(line.productId),
      variantId: line.variantId ? String(line.variantId) : null,
      kind: line.kind,
      name: line.name,
      productName: line.productName,
      variantName: line.variantName,
      sku: line.sku,
      barcode: line.barcode,
      image: line.image,
      unit: line.unit.symbol,
      decimals: line.unit.decimals,
      qty: line.qty,
      // BT port wave 1 (grocery weights): gross and tare beside the net `qty`, for the receipt.
      ...(line.weight ? { weight: line.weight } : {}),
      unitPrice: line.unitPrice,
      ...(options.canViewCost && line.unitCost !== undefined ? { unitCost: line.unitCost } : {}),
      lineDiscount: line.lineDiscount,
      saleDiscount: line.saleDiscount,
      amount: line.amount,
      // G11/G18: the rates as charged, for the receipt's lines by rate (a fixed rate's amount per unit, G4).
      tax: line.tax
        ? {
            rate: line.tax.rate,
            tax: line.tax.tax,
            components: line.tax.components.map((component) => ({
              rateId: component.rateId,
              name: component.name,
              rate: component.rate,
              compound: component.compound,
              ...(typeof component.fixed === "number" ? { fixed: component.fixed } : {}),
              taxable: component.taxable,
              tax: component.tax,
            })),
          }
        : null,
      note: line.note,
      // Who did the service (the receipt's "Stylist: <name>").
      ...(line.providerEmployeeId && providers.has(line.providerEmployeeId) ? { provider: { employeeId: line.providerEmployeeId, name: providers.get(line.providerEmployeeId)! } } : {}),
      // A package's use paid the line (the till's Sales list says "Package" for a sale it paid whole).
      ...(packageUses.has(String(line._id)) ? { packageUse: { packageId: packageUses.get(String(line._id))! } } : {}),
      returnedQty: line.returnedQty,
      oversold: Boolean(line.oversold),
      // G11: the batches the units came from (an item kept by batch).
      batches: (line.batches ?? []).map((batch) => ({
        number: batch.number,
        expiry: batch.expiry ?? null,
        ...(batch.manufactured ? { manufactured: batch.manufactured } : {}),
        qty: batch.qty,
      })),
      // A combo's part (docs/COMBO_PLAN.md §4.2): the combo it was sold in, and how much of it one holds.
      ...(line.comboId ? { comboId: String(line.comboId), comboQtyEach: line.comboQtyEach ?? null } : {}),
      // Posmic CG-37 (D-490): sold in a pack: how many and which (`qty` and `unitPrice` stay the base unit's).
      ...(line.pack ? { pack: { packUnitId: line.pack.packUnitId, name: line.pack.name, symbol: line.pack.symbol, factor: line.pack.factor, qty: line.pack.qty } } : {}),
      // L1: the cards a gift card line sold or reloaded (never their codes).
      giftCard: line.giftCard
        ? {
            reload: Boolean(line.giftCard.reloadCardId),
            cards: (line.giftCard.cards ?? []).map((card) => ({ giftCardId: String(card.giftCardId), number: card.number, last4: card.last4, amount: card.amount })),
          }
        : undefined,
    })),
    /** The combos sold, in the order rung up; their parts are the lines naming them (docs/COMBO_PLAN.md §4.2). */
    combos: (sale.combos ?? []).map((combo) => ({
      id: String(combo._id),
      productId: String(combo.productId),
      name: combo.name,
      sku: combo.sku,
      barcode: combo.barcode,
      qty: combo.qty,
      unitPrice: combo.unitPrice,
      listTotal: combo.listTotal,
      priceMode: combo.priceMode,
      percentOff: combo.percentOff,
      extraDiscount: combo.extraDiscount,
      returnedQty: combo.returnedQty,
    })),
    subtotal: sale.subtotal,
    discount: sale.discount,
    discountMeta: sale.discountMeta,
    tax: sale.tax,
    pricesIncludeTax: sale.pricesIncludeTax,
    taxExemption: sale.taxExemption ? { reason: sale.taxExemption.reason, reference: sale.taxExemption.reference, source: sale.taxExemption.source } : undefined,
    rounding: sale.rounding,
    tenders: sale.tenders.map((tender) => ({
      method: tender.method,
      amount: tender.amount,
      tendered: tender.tendered,
      change: tender.change,
      reference: tender.reference,
      kind: tender.kind,
      collectedAt: new Date(tender.collectedAt).toISOString(),
      meta: tender.meta,
      // What the kind's settle recorded (L1: a card's balance after, the points spent).
      settlement: tender.settlement,
    })),
    note: sale.note,
    voidedAt: sale.voidedAt ? new Date(sale.voidedAt).toISOString() : undefined,
    voidReason: sale.voidReason,
    /** Roles review 10: who approved what the cashier could not do alone (a discount, a price, credit, the void). */
    approvals: (sale.approvals ?? []).map((approval) => ({ byName: approval.byName, actions: [...approval.actions], at: new Date(approval.at).toISOString() })),
    registerSessionId: sale.registerSessionId ? String(sale.registerSessionId) : null,
    syncedAt: sale.syncedAt ? new Date(sale.syncedAt).toISOString() : undefined,
    oversoldLines: sale.oversoldLines?.map((line) => ({ name: line.name, requested: line.requested, available: line.available })) ?? [],
    returns: returns.map(toReturnRow),
    /** Other modules' additions (lib/sales/sale-detail-extras.ts): L1's `loyalty`. */
    extras: await collectSaleDetailExtras(sale),
  };
}

export type SaleDetail = Awaited<ReturnType<typeof saleDetail>>;

export interface ReturnRow {
  id: string;
  number: string;
  saleId: string;
  saleNumber: string;
  returnedAt: string;
  locationId: string;
  currency: string;
  total: number;
  refund: { method: string; amount: number; reference?: string; balances?: Array<{ method: string; amount: number; points?: number; cardNumber?: string; balanceAfter?: number }> };
  exchangeSaleId: string | null;
  /** `saleLineId`: the sale line taken back, so a combo's parts print under it. */
  lines: Array<{ saleLineId?: string; name: string; qty: number; amount: number; tax: number; condition: string; restocked: boolean }>;
  reason: string;
  note?: string;
  /** Roles review 10: the manager who approved it. */
  approvedBy?: string;
  /** The list's columns (listReturns): who took it back, for whom, where; "" for a walk-in. */
  cashierName?: string;
  customerName?: string;
  locationName?: string;
}

export function toReturnRow(saleReturn: SaleReturnRecord): ReturnRow {
  return {
    id: String(saleReturn._id),
    number: saleReturn.number,
    saleId: String(saleReturn.saleId),
    saleNumber: saleReturn.saleNumber,
    returnedAt: new Date(saleReturn.returnedAt).toISOString(),
    locationId: String(saleReturn.locationId),
    currency: saleReturn.currency,
    total: saleReturn.total,
    refund: {
      method: saleReturn.refund.method,
      amount: saleReturn.refund.amount,
      ...(saleReturn.refund.reference ? { reference: saleReturn.refund.reference } : {}),
      ...(saleReturn.refund.balances?.length
        ? { balances: saleReturn.refund.balances.map(({ method, amount, points, cardNumber, balanceAfter }) => ({ method, amount, points, cardNumber, balanceAfter })) }
        : {}),
    },
    exchangeSaleId: saleReturn.exchangeSaleId ? String(saleReturn.exchangeSaleId) : null,
    lines: saleReturn.lines.map((line) => ({ saleLineId: String(line.saleLineId), name: line.name, qty: line.qty, amount: line.amount, tax: line.tax, condition: line.condition, restocked: line.restocked })),
    reason: saleReturn.reason,
    ...(saleReturn.note ? { note: saleReturn.note } : {}),
    ...(saleReturn.approval?.byName ? { approvedBy: saleReturn.approval.byName } : {}),
  };
}

export interface ReturnListFilterQuery {
  /** A return or sale number, the customer's name or phone, or a returned product's name or SKU. */
  search?: string;
  locationId?: string;
  from?: Date;
  /** Exclusive: the start of the day after the last one asked for. */
  to?: Date;
  method?: RefundMethod;
  reason?: string;
  /** Returns with at least one line that came back in this state. */
  condition?: ReturnCondition;
  /** Exchange credit only; see `EXCHANGE_STATUSES`. */
  exchange?: ExchangeStatus;
  cashierId?: string;
  /** What was refunded, inclusive at both ends. */
  minAmount?: number;
  maxAmount?: number;
}

/** What each exchange status asks of a return; a `settled` one has had credit paid out or turned into store credit. */
function exchangeCondition(status: ExchangeStatus): SQL {
  if (status === "pending") {
    return and(
      eq(saleReturns.refundMethod, "exchange"),
      isNull(saleReturns.exchangeSaleId),
      sql`coalesce(${saleReturns.exchangeSettled}, 0) < ${saleReturns.refundAmount}`,
    )!;
  }
  if (status === "used") return isNotNull(saleReturns.exchangeSaleId);
  return gt(saleReturns.exchangeSettled, 0);
}

/** A return line matching `condition` exists. */
function hasLine(condition: SQL): SQL {
  return sql`exists (select 1 from ${saleReturnLines} where ${saleReturnLines.returnId} = ${saleReturns._id} and ${condition})`;
}

/**
 * What the returns list and its export both read: the viewer's branches, then
 * the branch, date range, refund, reason, condition, exchange, cashier and
 * search. `null` when the branch asked for is outside the viewer's scope, so
 * nothing can match.
 */
export async function returnListFilter(query: ReturnListFilterQuery, scope: LocationScope): Promise<SQL | null> {
  const conditions: Array<SQL | undefined> = [saleScopeCondition(scope, saleReturns.locationId)];
  if (query.locationId && isValidId(query.locationId)) {
    if (!canAccessLocation(scope, query.locationId)) return null;
    conditions.push(eq(saleReturns.locationId, idOf(query.locationId)));
  }
  if (query.cashierId && isValidId(query.cashierId)) conditions.push(eq(saleReturns.cashierId, idOf(query.cashierId)));
  if (query.from) conditions.push(gte(saleReturns.returnedAt, query.from));
  if (query.to) conditions.push(lt(saleReturns.returnedAt, query.to));
  if (query.minAmount !== undefined) conditions.push(gte(saleReturns.refundAmount, query.minAmount));
  if (query.maxAmount !== undefined) conditions.push(lte(saleReturns.refundAmount, query.maxAmount));
  if (query.method) conditions.push(eq(saleReturns.refundMethod, query.method));
  if (query.reason) conditions.push(eq(saleReturns.reason, query.reason));
  if (query.condition) conditions.push(hasLine(eq(saleReturnLines.condition, query.condition)));
  if (query.exchange) conditions.push(exchangeCondition(query.exchange));
  const term = String(query.search || "").trim();
  if (term) {
    const branches: SQL[] = [
      startsWithIgnoringCase(saleReturns.number, term),
      startsWithIgnoringCase(saleReturns.saleNumber, term),
      hasLine(containsIgnoringCase(saleReturnLines.name, term)),
      hasLine(startsWithIgnoringCase(saleReturnLines.sku, term)),
    ];
    if (term.length >= 2) {
      const customerIds = await customerIdsBySearch(term);
      if (customerIds.length) branches.push(inArray(saleReturns.customerId, customerIds));
    }
    conditions.push(or(...branches));
  }
  return and(...conditions) ?? sql`true`;
}

export async function listReturns(
  query: ReturnListFilterQuery & { page?: number; limit?: number },
  scope: LocationScope,
): Promise<{ rows: ReturnRow[]; total: number; page: number; limit: number }> {
  const filter = await returnListFilter(query, scope);
  if (!filter) return { rows: [], total: 0, page: 1, limit: query.limit ?? 20 };
  const page = Math.max(1, Math.trunc(query.page ?? 1));
  const limit = Math.min(100, Math.max(1, Math.trunc(query.limit ?? 20)));
  const [rows, [counted]] = await Promise.all([
    db
      .select()
      .from(saleReturns)
      .where(filter)
      .orderBy(desc(saleReturns.returnedAt), desc(saleReturns._id))
      .offset((page - 1) * limit)
      .limit(limit),
    db.select({ total: count() }).from(saleReturns).where(filter),
  ]);
  const records = await saleReturnsOf(rows);
  // The list names its cashier, customer and branch, as the sales list does.
  const customerIds = [...new Set(records.map((row) => row.customerId).filter((id): id is string => Boolean(id) && isValidId(String(id))))].map(idOf);
  const [names, customerRows] = await Promise.all([
    namesFor(records),
    customerIds.length ? db.select({ _id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, customerIds)) : [],
  ]);
  const customerNames = new Map(customerRows.map((row) => [String(row._id), row.name ?? ""]));
  return {
    rows: records.map((record) => ({
      ...toReturnRow(record),
      cashierName: names.users.get(String(record.cashierId)) ?? "",
      customerName: record.customerId ? (customerNames.get(String(record.customerId)) ?? "") : "",
      locationName: names.locations.get(String(record.locationId)) ?? "",
    })),
    total: counted?.total ?? 0,
    page,
    limit,
  };
}

/**
 * The till's receipt lookup (main-app's `searchPOSSales`): by number, by
 * the provisional offline number, or by the customer's phone; with nothing
 * typed, the latest sales at this register. Only inside the scope.
 */
export async function searchSalesForTill(params: {
  scope: LocationScope;
  search?: string;
  registerId?: string;
  locationId?: string;
  dueOnly?: boolean;
  limit?: number;
}): Promise<SaleRow[]> {
  const conditions: Array<SQL | undefined> = [saleScopeCondition(params.scope), ne(sales.status, "voided")];
  const term = String(params.search || "").trim();
  if (term) {
    const branches: Array<SQL | null> = [
      startsWithIgnoringCase(sales.number, term),
      startsWithIgnoringCase(sales.localReceiptNumber, term),
      await customerPhoneCondition(term, sales.customerId),
    ];
    conditions.push(or(...branches.filter((branch): branch is SQL => branch !== null)));
  } else if (params.registerId && isValidId(params.registerId)) {
    conditions.push(eq(sales.registerId, idOf(params.registerId)));
  } else if (params.locationId && isValidId(params.locationId)) {
    conditions.push(eq(sales.locationId, idOf(params.locationId)));
  }
  if (params.dueOnly) conditions.push(gt(sales.due, 0), eq(sales.dueKind, "deposit"));
  const rows = await db
    .select()
    .from(sales)
    .where(and(...conditions))
    .orderBy(desc(sales.soldAt))
    .limit(Math.min(50, params.limit ?? 20));
  const found = await salesOf(rows);
  const names = await namesFor(found);
  return found.map((sale) => toSaleRow(sale, names));
}
