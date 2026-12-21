import "server-only";

import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { kioskOrders, rstKitchenItemSales, rstKitchenTicketItems, rstKitchenTickets, rstTables, rstTabs, saleDraftLines, saleDrafts } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import type { SaleTable } from "@/lib/pos/sale-table";
import { registerSaleDetailExtra } from "@/lib/sales/sale-detail-extras";
import type { SaleRecord } from "@/lib/sales/sale-record";
import { registerSaleHooks, type SaleHookContext } from "@/lib/sales/sale-hooks";
import { businessMinuteOfDay, resolveTimeZone } from "@/lib/dates/business-time";
import { normalizeRestaurantSettings } from "@/lib/settings/sections/restaurant";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { fireTickets } from "./kitchen";
import { recordDeliverySale } from "./delivery-store";
import { kitchenLineKey } from "./kitchen-lines";
import { isLateTicketDue } from "./kitchen-routing";
import { RESTAURANT_LIMITS } from "./restaurant-values";
import { restaurantOn } from "./restaurant-switch";
import { depleteSaleRecipes } from "./sale-recipes";
import { markTablesLeft } from "./table-state";
import { emitTabUpdated, settleTableFlag } from "./tab-store";

/**
 * Where the restaurant keeps the table a tab was paid at, among its draft's own facts (`sale_drafts.extensions`): the
 * table's id and its name as the floor plan held it when the sale was made, so a table renamed later leaves the receipts
 * of the sales already made as they were. One sale pays a draft in v1.1 (`sales_draft_id_key`); when v1.2 lets a tab be
 * paid in parts this has to be kept for each sale.
 */
const PAID_TABLE = "paidTable";

/**
 * The restaurant's part in a sale (Posmic RST3, D-328), in the sale's own transaction. With the restaurant switched off
 * it does nothing and reads nothing past the settings (PLAN.md A-30); a sale that pays no tab reads nothing at all.
 *
 * A sale that pays a tab (its `draftId` is the tab's draft, claimed by createSale before this runs,
 * lib/sales/sale-drafts.ts `completeDraftForSale`): the items sent to the kitchen are sold, what it took of each kitchen
 * item is recorded by quantity (`rst_kitchen_item_sales`, through each sale line's draft line and that line's kitchen
 * reference), a ticket names the sale only when this sale took all of it, and the branch's screens hear the tab closed.
 * Its table, left with no open tab, is free again, and waits to be cleared when Settings → Restaurant says so. The
 * table's name is kept on the tab's draft as it is at this moment (`PAID_TABLE`), for the sale's receipts.
 *
 * rst-t4: a counter sale's items go to the kitchen (`onCounterSale`, posmic RST10) and a sale names its order number for
 * its receipt (`extras.orderNumber`, CG-KP). The sale's table for its receipt is the detail extra at the end of this file.
 */
async function onSale(context: SaleHookContext): Promise<void> {
  await depleteSaleRecipes(context); // rst-t2: cost of sales (every restaurant sale, tab or counter)
  const { sale, tx, now } = context;
  if (!(await restaurantOn())) return;
  if (!sale.draftId) return onCounterSale(context);
  const draftId = String(sale.draftId);
  const [tab] = await tx
    .select({ locationId: rstTabs.locationId, tableId: rstTabs.tableId, tableName: rstTables.name })
    .from(rstTabs)
    .leftJoin(rstTables, eq(rstTables._id, rstTabs.tableId))
    .where(eq(rstTabs.draftId, draftId))
    .limit(1);
  if (!tab) return;
  if (tab.tableId && tab.tableName) {
    const paidAt: SaleTable = { id: String(tab.tableId), name: tab.tableName };
    await tx.update(saleDrafts).set({ extensions: sql`${saleDrafts.extensions} || ${JSON.stringify({ [PAID_TABLE]: paidAt })}::jsonb` }).where(eq(saleDrafts._id, draftId));
  }
  await tx.update(saleDraftLines).set({ status: "fulfilled", updatedAt: now }).where(and(eq(saleDraftLines.draftId, draftId), eq(saleDraftLines.status, "sent")));
  await recordKitchenSales(tx, sale, now);
  // rst-t4 (posmic CG-35): a delivery's tab paid: its sale is the delivery's.
  await recordDeliverySale(tx, draftId, String(sale._id), now, { clientRequestId: sale.clientRequestId ?? null, registerId: sale.registerId ?? null, by: /^[0-9a-f]{24}$/.test(context.operator.id) ? context.operator.id : null });
  await tx.update(rstTabs).set({ updatedAt: now }).where(eq(rstTabs.draftId, draftId));
  // The table's last tab paid: it waits to be cleared (when the business clears tables), and a merge flag goes.
  await markTablesLeft(tx, [tab.tableId], now, [draftId]);
  await settleTableFlag(tx, tab.tableId ?? null, now);
  await emitTabUpdated(tx, tab, now);
}

/** "14:05": a time of day in the business's zone, as the kitchen reads it on a ticket's label. */
export function clockOf(instant: Date, timeZone: string): string {
  const minutes = businessMinuteOfDay(instant, timeZone);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** The label of an offline counter sale's late ticket: the till's own number, that it was sold offline, and when. */
export function lateTicketLabel(number: string, soldAt: Date, timeZone: string): string {
  const suffix = ` · offline · sold ${clockOf(soldAt, timeZone)}`;
  return `${number.trim().slice(0, Math.max(1, RESTAURANT_LIMITS.tabLabel - suffix.length))}${suffix}`;
}

/**
 * Posmic RST10 (D-348): a counter sale rung up at the till (not a tab, not a back-office sale): its items go to the
 * kitchen as tickets, as a tab's send does, by the one routing rule. A branch without kitchen stations makes none;
 * neither does one whose Settings → Restaurant switched counter tickets off. A sale replayed from an offline till goes
 * as a late ticket to the screen-only stations while the kitchen may still be waiting for it (30 minutes), else nothing.
 * A kiosk order settled at the till is called by its ticket ("A-042 · <number>").
 */
async function onCounterSale({ sale, tx, now, offlineReplay, operator }: SaleHookContext): Promise<void> {
  if (sale.channel !== "pos") return;
  const settings = await getSettingsLean();
  if (!normalizeRestaurantSettings((settings as { restaurant?: unknown }).restaurant).counterTickets) return;
  let label = sale.number;
  let outputs: readonly ["screen"] | undefined;
  if (sale.kioskOrderId) {
    const [kiosk] = await tx.select({ ticket: kioskOrders.ticket }).from(kioskOrders).where(eq(kioskOrders._id, String(sale.kioskOrderId))).limit(1);
    if (kiosk) label = `${kiosk.ticket} · ${sale.number}`;
  }
  if (offlineReplay) {
    if (sale.soldAt.getTime() === now.getTime() || !isLateTicketDue(sale.soldAt, now)) return;
    label = lateTicketLabel(sale.localReceiptNumber || sale.number, sale.soldAt, resolveTimeZone(settings.general?.timezone));
    outputs = ["screen"];
  }
  const items = sale.lines
    .filter((line) => line.kind !== "gift_card")
    .map((line) => ({
      productId: String(line.productId),
      variantId: line.variantId ? String(line.variantId) : null,
      name: line.name,
      qty: line.qty,
      modifiers: (line.modifiers ?? []).map((modifier) => modifier.name),
      note: line.note ?? null,
      saleLineId: String(line._id),
    }));
  await fireTickets(tx, { locationId: String(sale.locationId), label, saleId: String(sale._id), items, firedBy: operator.id, now, ...(outputs ? { outputs } : {}) });
}

/**
 * One row per sale line and kitchen item it sold (Posmic RST11, RG-04, D-374): the sale line's draft line, that line's
 * kitchen reference, the order tickets' items holding it (one per station). A combo's parts name the combo's line: its
 * first part records the combos sold. Then each order ticket this sale touched names the sale when this sale took all of
 * it: no item sold elsewhere, none unsold here, no part of its lines left unpaid on any tab.
 */
async function recordKitchenSales(tx: Tx, sale: SaleRecord, now: Date): Promise<void> {
  const saleId = String(sale._id);
  const sold = sale.lines.filter((line) => line.draftLineId);
  if (sold.length === 0) return;
  const draftLines = await tx
    .select({ id: saleDraftLines._id, reference: kitchenLineKey })
    .from(saleDraftLines)
    .where(inArray(saleDraftLines._id, [...new Set(sold.map((line) => String(line.draftLineId)))]));
  const referenceOf = new Map(draftLines.map((row) => [row.id, row.reference]));
  const references = [...new Set(draftLines.map((row) => row.reference))];
  if (references.length === 0) return;
  const items = await tx
    .select({ id: rstKitchenTicketItems._id, ticketId: rstKitchenTicketItems.ticketId, reference: rstKitchenTicketItems.draftLineId })
    .from(rstKitchenTicketItems)
    .innerJoin(rstKitchenTickets, eq(rstKitchenTickets._id, rstKitchenTicketItems.ticketId))
    .where(and(inArray(rstKitchenTicketItems.draftLineId, references), eq(rstKitchenTickets.kind, "order"), ne(rstKitchenTicketItems.status, "void")));
  if (items.length === 0) return;
  const rows: Array<typeof rstKitchenItemSales.$inferInsert> = [];
  const seen = new Set<string>();
  for (const line of sold) {
    const draftLineId = String(line.draftLineId);
    if (seen.has(draftLineId)) continue; // a combo's later parts
    seen.add(draftLineId);
    const reference = referenceOf.get(draftLineId);
    const qty = line.comboId && line.comboQtyEach ? line.qty / line.comboQtyEach : line.qty;
    for (const item of items) if (item.reference === reference && qty > 0) rows.push({ ticketItemId: item.id, saleId, saleLineId: String(line._id), qty, createdAt: now });
  }
  if (rows.length === 0) return;
  await tx.insert(rstKitchenItemSales).values(rows);
  const tickets = [...new Set(items.map((item) => item.ticketId))];
  await tx
    .update(rstKitchenTickets)
    .set({ saleId, updatedAt: now })
    .where(
      and(
        inArray(rstKitchenTickets._id, tickets),
        sql`not exists (
          select 1 from ${rstKitchenTicketItems} i
           where i.ticket_id = ${rstKitchenTickets._id} and i.status <> 'void'
             and (not exists (select 1 from ${rstKitchenItemSales} s where s.ticket_item_id = i.id and s.sale_id = ${saleId})
               or exists (select 1 from ${rstKitchenItemSales} s where s.ticket_item_id = i.id and s.sale_id <> ${saleId})
               or exists (select 1 from ${saleDraftLines} l
                           where coalesce(l.extensions ->> 'kitchenLineId', l.id::text) = i.draft_line_id and l.status in ('open', 'sent'))))`,
      ),
    );
}

registerSaleHooks({ name: "restaurant", onSale: { inTransaction: onSale } });

/**
 * CG-KP (D-473): the number a counter sale's customer watches for on the customers' order board: the kitchen's order
 * number for the day its tickets share, or a kiosk order's ticket ("A-042"). CG-47 (D-500): a pickup's or a delivery's tab
 * sale has its first send's number; RCP (D-676): with `tables` (Settings → Restaurant's `tableOrderNumber`), a table's
 * and a dine-in tab's too. None for a sale with nothing for the kitchen.
 */
export interface SaleOrderNumber {
  number: string;
  source: "kitchen" | "kiosk";
  businessDay: string | null;
}

export interface TabOrderNumberOptions {
  tables?: boolean;
}

const CALLED_TAB_KINDS = ["pickup", "delivery"] as const;
const SEATED_TAB_KINDS = ["table", "dine_in"] as const;

export async function saleOrderNumber(
  sale: Pick<SaleRecord, "_id" | "channel" | "draftId" | "kioskOrderId">,
  executor: Executor = db,
  options: TabOrderNumberOptions = {},
): Promise<SaleOrderNumber | null> {
  if (sale.draftId) return tabOrderNumber(String(sale.draftId), executor, options);
  if (sale.channel !== "pos") return null;
  if (sale.kioskOrderId) {
    const [kiosk] = await executor.select({ ticket: kioskOrders.ticket, businessDate: kioskOrders.businessDate }).from(kioskOrders).where(eq(kioskOrders._id, String(sale.kioskOrderId))).limit(1);
    if (kiosk) return { number: kiosk.ticket, source: "kiosk", businessDay: String(kiosk.businessDate) };
  }
  const [ticket] = await executor
    .select({ number: rstKitchenTickets.number, businessDay: rstKitchenTickets.businessDay })
    .from(rstKitchenTickets)
    .where(and(eq(rstKitchenTickets.saleId, String(sale._id)), isNull(rstKitchenTickets.draftId), eq(rstKitchenTickets.kind, "order")))
    .orderBy(asc(rstKitchenTickets.firedAt), asc(rstKitchenTickets.number))
    .limit(1);
  return ticket ? { number: String(ticket.number), source: "kitchen", businessDay: String(ticket.businessDay) } : null;
}

/** A pickup's or a delivery's first order ticket's number (with `tables`, a table's or dine-in's too); null otherwise. */
export async function tabOrderNumber(tabId: string, executor: Executor = db, options: TabOrderNumberOptions = {}): Promise<SaleOrderNumber | null> {
  const kinds: string[] = options.tables ? [...CALLED_TAB_KINDS, ...SEATED_TAB_KINDS] : [...CALLED_TAB_KINDS];
  const [ticket] = await executor
    .select({ number: rstKitchenTickets.number, businessDay: rstKitchenTickets.businessDay })
    .from(rstKitchenTickets)
    .innerJoin(saleDrafts, eq(saleDrafts._id, rstKitchenTickets.draftId))
    .where(and(eq(rstKitchenTickets.draftId, tabId), eq(rstKitchenTickets.kind, "order"), inArray(saleDrafts.fulfillmentKind, kinds as never[])))
    .orderBy(asc(rstKitchenTickets.firedAt), asc(rstKitchenTickets.number))
    .limit(1);
  return ticket ? { number: String(ticket.number), source: "kitchen", businessDay: String(ticket.businessDay) } : null;
}

/**
 * CG-KP (D-473): the sale's order number in its detail (`extras.orderNumber`), so the till's answer, a reprint and the
 * sale's page carry it, with whether Settings → Restaurant prints it on the receipt (`receiptOrderNumber`;
 * lib/pos/sale-order-number.ts reads it). Nothing while the restaurant is off.
 */
registerSaleDetailExtra("orderNumber", async (sale) => {
  const settings = await getSettingsLean();
  if (!(await restaurantOn(settings as { restaurant?: unknown }))) return null;
  const restaurant = normalizeRestaurantSettings((settings as { restaurant?: unknown }).restaurant);
  const found = await saleOrderNumber(sale, db, { tables: restaurant.tableOrderNumber });
  if (!found) return null;
  return { ...found, printOnReceipt: restaurant.receiptOrderNumber };
});

/** The table kept on a draft at payment; null when there is none or it cannot be read. */
function paidTableOf(kept: unknown): SaleTable | null {
  if (!kept || typeof kept !== "object") return null;
  const { id, name } = kept as Record<string, unknown>;
  return typeof id === "string" && typeof name === "string" && name !== "" ? { id, name } : null;
}

/**
 * The table of the tab a sale paid ("T4", what the receipt prints after "Table"; Posmic PR #83), by the name it had when
 * the sale was made (a tab moved to another table is paid at the new one). None for a counter sale (no draft), and for a
 * tab with no table. A tab whose draft kept no name reads its table's name of today. One read by the tab's key, made only
 * for a sale that paid a draft; it does not ask whether the restaurant is on, so a table sale reprinted after the
 * restaurant was switched off still names its table.
 */
export async function saleTable(sale: Pick<SaleRecord, "draftId">, executor: Executor = db): Promise<SaleTable | null> {
  if (!sale.draftId) return null;
  const [row] = await executor
    .select({ kept: sql<unknown>`${saleDrafts.extensions} -> ${PAID_TABLE}::text`, id: rstTables._id, name: rstTables.name })
    .from(rstTabs)
    .innerJoin(saleDrafts, eq(saleDrafts._id, rstTabs.draftId))
    .leftJoin(rstTables, eq(rstTables._id, rstTabs.tableId))
    .where(eq(rstTabs.draftId, String(sale.draftId)))
    .limit(1);
  if (!row) return null;
  return paidTableOf(row.kept) ?? (row.id && row.name ? { id: String(row.id), name: row.name } : null);
}

/**
 * The sale's table in its detail (`extras.table`), so the till's answer, a reprint, the sale's page, the receipt email and
 * the customer's receipt PDF all carry it (lib/pos/sale-table.ts reads it; Settings → Receipt decides whether it prints).
 */
registerSaleDetailExtra("table", (sale) => saleTable(sale));
