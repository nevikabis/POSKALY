import { documentSerials } from "../inventory/serials";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { products, stockSerialEvents, stockSerials, warrantyCards } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { isValidId, newId } from "@/lib/ids";
import { normalizeSerial, warrantyUntil } from "@/lib/inventory/serial-rules";
import { nextDocumentNumber } from "@/lib/numbering";
import { readSale, type SaleRecord } from "@/lib/sales/sale-record";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { isInWarranty, warrantyDaysLeft } from "./warranty-rules";
import { warrantyFromOf } from "@/lib/electronics/device-units";

/**
 * BT T1 Electronics (D-769; 00-shared-foundations.md "Warranty ও sale-time card"): the customer's warranty card.
 *
 * A sale's card is one per unit of a serial line (its serial and second IMEI on it) and one per other line, for every line
 * whose product carries a warranty (`products.warranty_months`): the item, the serial, the purchase day (the sale's
 * business day) and the last covered day (the serial's own, set when it was sold, else the purchase day plus the months,
 * as the serial's is worked out). Issued once (`issueWarrantyCards`, numbered `WCD-…` inside its transaction, a retry or a
 * second till takes the same cards) while Settings → POS "Warranty cards" is on; printed as often as asked through the
 * claim slip's A4 path (../inventory/stock-ops-print.ts), each print counted. A unit returned since reads as returned, a
 * voided sale's cards as void: worked out when read, the card itself never changes.
 *
 * Who: the till's cashier (`pos.access`) for the sale just made, or anyone who sees sales or warranty claims
 * (`sales.view`, `inventory.warranty`, `inventory.view`), at a branch they may work at.
 */

export const WARRANTY_CARD_PREFIX = "WCD-";
const KIND = "warrantyCard";
const SEE = ["pos.access", "sales.view", "inventory.warranty", "inventory.view"] as const;

export interface WarrantyCardActor {
  userId: string | null;
  permissions: readonly string[];
  scope: LocationScope;
}

export type WarrantyCardState = "active" | "returned" | "void";

export interface WarrantyCardView {
  id: string;
  number: string;
  saleId: string;
  saleNumber: string;
  saleLineId: string;
  productId: string;
  variantId: string | null;
  itemName: string;
  qty: number;
  serial: string | null;
  serial2: string | null;
  customer: { id: string | null; name: string | null };
  purchaseDay: string;
  warrantyMonths: number;
  /** BT T3 Electronics (D-771): the unit's activation day the warranty runs from; null: the purchase day. */
  warrantyFrom: string | null;
  expiresOn: string;
  inWarranty: boolean;
  daysLeft: number | null;
  state: WarrantyCardState;
  printCount: number;
  lastPrintedAt: string | null;
  issuedAt: string;
}

function requireSeeing(actor: Pick<WarrantyCardActor, "permissions">): void {
  if (!SEE.some((key) => hasPermission(actor.permissions, key))) throw new AuthorizationError("You cannot see warranty cards");
}

async function shopFacts(): Promise<{ on: boolean; timeZone: string }> {
  const settings = await getSettingsLean();
  return { on: normalizePosSettings((settings as { pos?: unknown }).pos).warrantyCards === true, timeZone: resolveTimeZone(settings.general?.timezone) };
}

async function saleFor(saleId: string, actor: WarrantyCardActor, executor: Executor = db): Promise<SaleRecord> {
  if (!isValidId(saleId)) throw new NotFoundError("Sale not found");
  const sale = await readSale(saleId.toLowerCase(), executor);
  if (!sale || !canAccessLocation(actor.scope, String(sale.locationId))) throw new NotFoundError("Sale not found");
  return sale;
}

interface CardUnit {
  saleLineId: string;
  unitKey: string;
  serialId: string | null;
  serial: string | null;
  serial2: string | null;
  productId: string;
  variantId: string | null;
  itemName: string;
  qty: number;
  warrantyMonths: number;
  warrantyFrom: string | null;
  expiresOn: string;
}

/** The units a sale's cards are for, worked out from the sale, its products' months and the serials it sold. */
async function cardUnitsOf(sale: SaleRecord, timeZone: string, executor: Executor): Promise<CardUnit[]> {
  const lines = sale.lines.filter((line) => line.productId && line.qty > 0);
  const productIds = [...new Set(lines.map((line) => line.productId))];
  if (productIds.length === 0) return [];
  const months = new Map(
    (await executor.select({ id: products._id, months: products.warrantyMonths }).from(products).where(inArray(products._id, productIds))).map((row) => [String(row.id), row.months ?? 0]),
  );
  const [recorded, stillSold] = await Promise.all([
    documentSerials(executor, { type: "sale", id: String(sale._id) }),
    documentSerials(executor, { type: "sale", id: String(sale._id) }, undefined, true),
  ]);
  const soldIds = [...stillSold.values()].flatMap((units) => units.map((unit) => unit.id));
  const purchaseDay = businessDay(sale.soldAt, timeZone);
  // BT T3 Electronics (D-771): a unit whose warranty runs from its activation says from which day.
  const from = await warrantyFromOf(executor, soldIds);
  const units: CardUnit[] = [];
  for (const line of lines) {
    const monthsOf = months.get(line.productId) ?? 0;
    if (monthsOf <= 0) continue;
    const base = {
      saleLineId: String(line._id),
      productId: line.productId,
      variantId: line.variantId ?? null,
      itemName: (line.variantName ? `${line.productName} / ${line.variantName}` : line.productName || line.name).slice(0, 400),
      warrantyMonths: monthsOf,
    };
    const serials = stillSold.get(String(line._id)) ?? [];
    if (serials.length > 0) {
      for (const unit of serials) {
        units.push({ ...base, unitKey: String(unit.id), serialId: String(unit.id), serial: unit.serial, serial2: unit.serial2, qty: 1, warrantyFrom: from.get(String(unit.id)) ?? null, expiresOn: unit.warrantyUntil ?? warrantyUntil(purchaseDay, monthsOf)! });
      }
      continue;
    }
    if (recorded.has(String(line._id))) continue;
    units.push({ ...base, unitKey: "", serialId: null, serial: null, serial2: null, qty: line.qty, warrantyFrom: null, expiresOn: warrantyUntil(purchaseDay, monthsOf)! });
  }
  return units;
}

type CardRow = typeof warrantyCards.$inferSelect;

async function viewsOf(rows: readonly CardRow[], executor: Executor, timeZone: string): Promise<WarrantyCardView[]> {
  if (rows.length === 0) return [];
  const saleIds = [...new Set(rows.map((row) => String(row.saleId)))];
  const sales = new Map<string, SaleRecord>();
  for (const id of saleIds) {
    const sale = await readSale(id, executor);
    if (sale) sales.set(id, sale);
  }
  // A serial unit still on its card's sale: sold, and the last change of its status (not a flag or an edit) that sale's.
  const serialIds = rows.flatMap((row) => (row.serialId ? [String(row.serialId)] : []));
  const stillSold = new Set<string>();
  if (serialIds.length > 0) {
    const units = await executor.select({ id: stockSerials._id, status: stockSerials.status }).from(stockSerials).where(inArray(stockSerials._id, serialIds));
    const events = await executor
      .select({ serialId: stockSerialEvents.serialId, kind: stockSerialEvents.kind, refType: stockSerialEvents.refType, refId: stockSerialEvents.refId })
      .from(stockSerialEvents)
      .where(and(inArray(stockSerialEvents.serialId, serialIds), sql`${stockSerialEvents.kind} not in ('flagged', 'unflagged', 'edited')`))
      .orderBy(asc(stockSerialEvents.at), asc(stockSerialEvents._id));
    for (const unit of units) {
      const last = events.filter((event) => String(event.serialId) === String(unit.id)).at(-1);
      const card = rows.find((row) => String(row.serialId) === String(unit.id));
      if (unit.status === "sold" && last?.kind === "sold" && last.refType === "sale" && String(last.refId) === String(card?.saleId)) stillSold.add(String(unit.id));
    }
  }
  const day = businessDay(new Date(), timeZone);
  return rows.map((row) => {
    const sale = sales.get(String(row.saleId));
    const state: WarrantyCardState =
      row.status === "void" || sale?.status === "voided" ? "void" : row.serialId && !stillSold.has(String(row.serialId)) ? "returned" : "active";
    return {
      id: String(row._id),
      number: row.number,
      saleId: String(row.saleId),
      saleNumber: sale?.number ?? "",
      saleLineId: String(row.saleLineId),
      productId: String(row.productId),
      variantId: row.variantId ? String(row.variantId) : null,
      itemName: row.itemName,
      qty: Number(row.qty),
      serial: row.serial ?? null,
      serial2: row.serial2 ?? null,
      customer: { id: row.customerId ? String(row.customerId) : null, name: row.customerName ?? null },
      purchaseDay: row.purchaseDay,
      warrantyMonths: row.warrantyMonths,
      warrantyFrom: row.warrantyFrom ?? null,
      expiresOn: row.expiresOn,
      inWarranty: state === "active" && isInWarranty(row.expiresOn, day),
      daysLeft: state === "active" ? warrantyDaysLeft(row.expiresOn, day) : null,
      state,
      printCount: row.printCount,
      lastPrintedAt: row.lastPrintedAt ? row.lastPrintedAt.toISOString() : null,
      issuedAt: row.createdAt.toISOString(),
    };
  });
}

/**
 * Issue a sale's warranty cards: the ones it lacks are made and numbered, the ones it has are kept (a retry, a second
 * till or a reprint takes the same cards). 400 while Settings → POS "Warranty cards" is off, for a voided sale, or when
 * nothing on the sale carries a warranty.
 */
export async function issueWarrantyCards(saleId: string, actor: WarrantyCardActor, serialId?: string): Promise<{ cards: WarrantyCardView[]; issued: number }> {
  requireSeeing(actor);
  const facts = await shopFacts();
  if (!facts.on) throw new ValidationError("Warranty cards are switched off in Settings → POS");
  const sale = await saleFor(saleId, actor);
  if (sale.status === "voided") throw new ValidationError("This sale was voided: it has no warranty cards");
  return withTransaction("warranty.cards.issue", async (tx: Tx) => {
    // One issuer per sale at a time: the second waits and then finds the first's cards.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`warranty-cards:${String(sale._id)}`}))`);
    const candidates = await cardUnitsOf(sale, facts.timeZone, tx);
    const units = serialId ? candidates.filter((unit) => unit.serialId === serialId) : candidates;
    if (units.length === 0) throw new ValidationError("Nothing on this sale carries a warranty: set a product's warranty in months on its page");
    const existing = await tx.select().from(warrantyCards).where(eq(warrantyCards.saleId, String(sale._id)));
    const have = new Set(existing.map((row) => `${row.saleLineId}:${row.unitKey}`));
    const purchaseDay = businessDay(sale.soldAt, facts.timeZone);
    let issued = 0;
    for (const unit of units) {
      if (have.has(`${unit.saleLineId}:${unit.unitKey}`)) continue;
      // The number inside the transaction: a card that rolls back leaves no gap.
      const number = await nextDocumentNumber({ kind: KIND, prefix: WARRANTY_CARD_PREFIX, seedFrom: { column: warrantyCards.number }, tx });
      await tx.insert(warrantyCards).values({
        _id: newId(),
        number,
        saleId: String(sale._id),
        saleLineId: unit.saleLineId,
        unitKey: unit.unitKey,
        serialId: unit.serialId,
        serial: unit.serial,
        serial2: unit.serial2,
        productId: unit.productId,
        variantId: unit.variantId,
        itemName: unit.itemName,
        qty: unit.qty,
        locationId: String(sale.locationId),
        customerId: sale.customerId ?? null,
        customerName: sale.customerName ?? null,
        purchaseDay,
        warrantyMonths: unit.warrantyMonths,
        warrantyFrom: unit.warrantyFrom,
        expiresOn: unit.expiresOn < purchaseDay ? purchaseDay : unit.expiresOn,
        issuedBy: actor.userId,
      });
      issued += 1;
    }
    const rows = await tx.select().from(warrantyCards).where(eq(warrantyCards.saleId, String(sale._id))).orderBy(asc(warrantyCards.number));
    return { cards: await viewsOf(rows, tx, facts.timeZone), issued };
  });
}

/** A sale's cards (`saleId`), or the cards of a serial or IMEI (`serial`), or one card by its number (`number`). */
export async function listWarrantyCards(query: { saleId?: string; serial?: string; number?: string }, actor: WarrantyCardActor): Promise<WarrantyCardView[]> {
  requireSeeing(actor);
  const { timeZone } = await shopFacts();
  let rows: CardRow[] = [];
  if (query.saleId) {
    const sale = await saleFor(query.saleId, actor);
    rows = await db.select().from(warrantyCards).where(eq(warrantyCards.saleId, String(sale._id))).orderBy(asc(warrantyCards.number));
  } else if (query.serial?.trim()) {
    const serial = normalizeSerial(query.serial);
    rows = await db.select().from(warrantyCards).where(or(eq(warrantyCards.serial, serial), eq(warrantyCards.serial2, serial))).orderBy(asc(warrantyCards.number)).limit(20);
  } else if (query.number?.trim()) {
    rows = await db.select().from(warrantyCards).where(eq(warrantyCards.number, query.number.trim().toUpperCase())).limit(1);
  }
  return viewsOf(rows.filter((row) => canAccessLocation(actor.scope, String(row.locationId))), db, timeZone);
}

/**
 * Count a print of a sale's cards (all of them, or the ones named) and answer them: the caller prints what it gets. A
 * sale without cards yet is issued first (the switch must be on for that, not for a reprint of cards already issued).
 */
export async function printWarrantyCards(input: { saleId: string; cardIds?: readonly string[]; serialId?: string }, actor: WarrantyCardActor): Promise<WarrantyCardView[]> {
  requireSeeing(actor);
  const sale = await saleFor(input.saleId, actor);
  const target = and(eq(warrantyCards.saleId, String(sale._id)), input.serialId ? eq(warrantyCards.serialId, input.serialId) : undefined);
  const [first] = await db.select({ id: warrantyCards._id }).from(warrantyCards).where(target).limit(1);
  if (!first) await issueWarrantyCards(String(sale._id), actor, input.serialId);
  const { timeZone } = await shopFacts();
  return withTransaction("warranty.cards.print", async (tx: Tx) => {
    const named = (input.cardIds ?? []).map((id) => id.toLowerCase());
    const where = named.length > 0 ? and(target, inArray(warrantyCards._id, named)) : target;
    const rows = await tx
      .update(warrantyCards)
      .set({ printCount: sql`${warrantyCards.printCount} + 1`, lastPrintedAt: new Date(), updatedAt: new Date() })
      .where(where)
      .returning();
    if (named.length > 0 && rows.length !== new Set(named).size) throw new NotFoundError("Warranty card not found");
    return viewsOf([...rows].sort((a, b) => a.number.localeCompare(b.number)), tx, timeZone);
  });
}
