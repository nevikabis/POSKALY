import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { voidApprovalNeeds } from "@/lib/access/role-limits";
import { canAccessLocation } from "@/lib/access/scope";
import { auditInTransaction } from "@/lib/audit";
import { isValidQuantity } from "@/lib/catalog/unit-rules";
import { customerPriceOf, customerPricingOf } from "@/lib/customers/group-pricing";
import { findCustomerForSale } from "@/lib/customers/customers";
import { newId } from "@/lib/ids";
import { db } from "@/lib/pg/client";
import { locations, rstTabSends, rstTables, rstTabs, saleDraftLines, saleDrafts } from "@/lib/pg/schema";
import { sqlState, withTransaction, type Tx } from "@/lib/pg/transaction";
import { approvalMetadata, requireManagerApproval, type ManagerApprovalInput } from "@/lib/pos/manager-approval";
import { readSellableItems } from "@/lib/products/product-read";
import { expandComboLines, type ComboSale } from "@/lib/sales/combo-lines";
import { markDeliverySent } from "./delivery-store";
import { fireTickets, ticketsOfSend, voidSentItems, type FireItem, type KitchenTicketView, type VoidedItem } from "./kitchen";
import { splitPartExtensions } from "./kitchen-lines";
import { chooseLineModifiers, loadLineModifierCatalog, modifiedUnitPrice, type ChosenModifier, type ModifierChoice } from "./line-modifiers";
import type { TabActor } from "./restaurant-actor";
import { assertRestaurantOn, holdRestaurantOn, restaurantSettings } from "./restaurant-switch";
import { MAX_COURSES, RESTAURANT_LIMITS, isTabKind, isTicketPriority, type TabKind, type TicketPriority } from "./restaurant-values";
import { assertNotSoldOut } from "./sold-out";
import { onceByKey, recordTabRequest, replayTabRequest, tabRequestKeyOf, type TabRequestKind } from "./tab-requests";
import { comboKitchenItems, comboLineExtensions } from "./tab-combos";
import { assertTableSeatable, tableTakenAgain } from "./table-state";
import {
  NO_TABS_RIGHT,
  TABS_RIGHT,
  TAB_SOURCE,
  assertMay,
  assertRegisterAt,
  assertRegisterNamed,
  assertTabWriteAccess,
  auditOwnerOverride,
  claimTab,
  currencyOfBusiness,
  emitTabUpdated,
  flagTableIfShared,
  isId,
  nextLinePosition,
  ownerOverrideOf,
  readTab,
  requireOwnedTabAt,
  requireWritableTab,
  scopeOfActor,
  sectionOfTable,
  textOrNull,
  versionOf,
  writerRegisterOf,
  type TabLineView,
  type TabView,
} from "./tab-store";

/**
 * A tab and its lines (Posmic RST3, D-328): opening one at a table (or for eating in, or a pickup), taking items with
 * their options, changing an item not yet sent, sending the new items to the kitchen, and voiding items. Each change
 * claims the tab at the version the caller read, in one transaction that also moves the branch's change counter.
 *
 * A line is priced as the sale will price it: the product's price at the branch (the customer's group price where it
 * applies) plus its options' changes, the options held to the product's groups as they stand. The sale that pays the tab
 * charges these prices (lib/sales/sale-drafts.ts `draftSaleLines`). An item sent to the kitchen is never changed or
 * deleted: it is voided, by someone with `pos.void` or with a colleague's PIN, with a reason, and the kitchen is told.
 *
 * v1.1 (docs/port-v1.1/PLAN.md D2): no price lists, contracts, packs, channels, menu windows or plan features, so
 * a line is priced from the catalogue and the customer's group alone. An item sold out at the branch (sold-out.ts) is not
 * taken on a new tab or as a new line (409, `details.soldOut`); the items already on a tab stay.
 */

const REQUEST_KEY = /^[A-Za-z0-9_-]{8,64}$/;

/** An item asked for on a tab. */
export interface TabLineInput {
  productId: string;
  variantId?: string | null;
  qty: number;
  modifiers?: readonly ModifierChoice[] | null;
  note?: string | null;
  /** The seat it is for (1 to the tab's guests); none: shared by the table. */
  seat?: number | null;
  /** The course it is in (1 is Settings → Restaurant's first); none: no course. */
  course?: number | null;
}

/** A line's seat as asked: none (shared), or a whole number from 1 to the tab's guests (500 without them). */
export function seatAsked(value: unknown, guests: number | null): number | null {
  if (value === undefined || value === null) return null;
  const max = guests ?? RESTAURANT_LIMITS.guests.max;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) throw new ValidationError({ seat: [`A seat is 1 to ${max}`] });
  return value;
}

/** A line's course as asked: none, or a whole number from 1 to the business's courses. */
export function courseAsked(value: unknown, courses: readonly string[]): number | null {
  if (value === undefined || value === null) return null;
  const max = Math.min(courses.length, MAX_COURSES);
  if (max === 0) throw new ValidationError({ course: ["Courses are not set up: Settings → Restaurant"] });
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) throw new ValidationError({ course: [`A course is 1 to ${max}`] });
  return value;
}

/** The business's courses (Settings → Restaurant). */
async function coursesOfBusiness(): Promise<string[]> {
  return (await restaurantSettings()).courses;
}

/** The lines' seats checked against the tab's guests and their courses against the business's, then written on their extensions. */
async function seatedLines(input: readonly TabLineInput[], priced: PricedLine[], guests: number | null): Promise<PricedLine[]> {
  const courses = input.some((line) => line?.course !== undefined && line?.course !== null) ? await coursesOfBusiness() : [];
  return priced.map((line, index) => {
    const seat = seatAsked(input[index]?.seat, guests);
    const course = courseAsked(input[index]?.course, courses);
    if (seat === null && course === null) return line;
    return { ...line, extensions: { ...line.extensions, ...(seat !== null ? { seat } : {}), ...(course !== null ? { course } : {}) } };
  });
}

export interface PricedLine {
  productId: string;
  variantId: string | null;
  qty: number;
  unitPrice: number;
  modifiers: ChosenModifier[];
  note: string | null;
  extensions: Record<string, unknown>;
}

/**
 * The lines priced and checked as the sale will price them, in a few reads (items, options, the customer).
 *
 * A combo is priced from its parts at the branch as the sale prices one (`expandComboLines`), and its parts and pricing
 * are written on the line as they now stand (`comboParts`, `comboPricing`; tab-combos.ts): the server reads them, never
 * the request. Its price is one combo's (`priceSource` "combo"); it takes no options.
 */
export async function priceTabLines(
  input: readonly TabLineInput[],
  place: { locationId: string; customerId: string | null },
): Promise<PricedLine[]> {
  if (!Array.isArray(input) || input.length === 0) throw new ValidationError("Add at least one item");
  if (input.length > RESTAURANT_LIMITS.linesPerTab) throw new ValidationError(`A tab holds at most ${RESTAURANT_LIMITS.linesPerTab} items`);
  const currency = await currencyOfBusiness();
  const customer = place.customerId ? await findCustomerForSale(place.customerId) : null;
  const asked = input.map((line) => ({ productId: String(line?.productId ?? "").trim().toLowerCase(), variantId: line?.variantId ? String(line.variantId).toLowerCase() : null }));
  const items = await readSellableItems(asked, { locationId: place.locationId });
  const catalog = await loadLineModifierCatalog(input.map((line, index) => ({ productId: asked[index]!.productId, modifiers: line.modifiers ?? null })));
  const pricing = customerPricingOf(customer);
  for (const [index, line] of input.entries()) {
    const item = items[index]!;
    if (item.status !== "active") throw new ValidationError(`${item.name} is no longer sold`);
    if (item.soldHere === false) throw new ValidationError(`${item.name} is not sold at this branch`);
    if (item.kind === "gift_card") throw new ValidationError(`${item.name}: sell a gift card at the counter`);
    if (!isValidQuantity(line.qty, item.unit.decimals)) {
      throw new ValidationError(item.unit.decimals > 0 ? `${item.name}: the quantity must fit ${item.unit.decimals} decimals of ${item.unit.symbol}` : `${item.name}: the quantity must be a positive whole number`);
    }
    if (item.kind === "combo" && (line.modifiers?.length ?? 0) > 0) throw new ValidationError(`${item.name} takes no modifiers`);
  }
  // The combos, priced from their parts at the branch now (no group price: COMBO_PLAN P6), whole combos only.
  const combos: Map<number, ComboSale> = items.some((item) => item.kind === "combo")
    ? await expandComboLines(
        input.map((line, index) => ({ item: items[index]!, qty: line.qty })),
        { locationId: place.locationId, currency, offlineReplay: false },
      )
    : new Map<number, ComboSale>();
  return input.map((line, index): PricedLine => {
    const item = items[index]!;
    const combo = combos.get(index);
    if (combo) {
      return {
        productId: item.productId,
        variantId: item.variantId,
        qty: line.qty,
        unitPrice: combo.unitPrice,
        modifiers: [],
        note: textOrNull(line.note, RESTAURANT_LIMITS.lineNote),
        extensions: { name: item.name, tracksStock: false, ...comboLineExtensions(combo) },
      };
    }
    const { chosen } = chooseLineModifiers(catalog, { productId: item.productId, modifiers: line.modifiers ?? null }, item, { strict: true });
    const resolved = customerPriceOf({ listPrice: item.price, kind: item.kind, groupPrices: item.groupPrices, pricing, currency });
    const unitPrice = modifiedUnitPrice(resolved.price, chosen.map((choice) => choice.priceDelta), currency);
    if (unitPrice < 0) throw new ValidationError(`${item.name}: its options take the price below nothing`);
    return {
      productId: item.productId,
      variantId: item.variantId,
      qty: line.qty,
      unitPrice,
      modifiers: chosen,
      note: textOrNull(line.note, RESTAURANT_LIMITS.lineNote),
      extensions: { name: item.name, priceSource: resolved.source, tracksStock: item.tracksStock },
    };
  });
}

function lineRows(tabId: string, priced: readonly PricedLine[], from: number, now: Date): Array<typeof saleDraftLines.$inferInsert> {
  return priced.map((line, index) => ({
    _id: newId(),
    draftId: tabId,
    position: from + index,
    productId: line.productId,
    variantId: line.variantId,
    qty: line.qty,
    unitPrice: line.unitPrice,
    modifiers: line.modifiers as unknown as Array<Record<string, unknown>>,
    extensions: line.extensions,
    status: "open" as const,
    note: line.note,
    createdAt: now,
    updatedAt: now,
  }));
}

/** Priced lines written on a tab claimed in the caller's transaction, after its last line; their ids in the order given. */
export async function insertTabLinesIn(tx: Tx, tabId: string, priced: readonly PricedLine[], now: Date): Promise<string[]> {
  if (priced.length === 0) return [];
  const rows = lineRows(tabId, priced, await nextLinePosition(tx, tabId), now);
  await tx.insert(saleDraftLines).values(rows);
  return rows.map((row) => row._id!);
}

/** After a tab write, in its transaction: the branch's screens told (its change counter). */
export async function finishTabWrite(tx: Tx, tabId: string, now: Date): Promise<void> {
  const [row] = await tx.select({ locationId: rstTabs.locationId }).from(rstTabs).where(eq(rstTabs.draftId, tabId)).limit(1);
  if (!row) throw new NotFoundError("Tab");
  await emitTabUpdated(tx, row, now);
}

/** A write's answer, read in its own transaction and kept under its key (if it has one), so a retry answers exactly this. */
async function answered<T>(tx: Tx, key: string | null, entry: { kind: TabRequestKind; tabId: string; writer: string | null }, answer: T): Promise<T> {
  await recordTabRequest(tx, key, { kind: entry.kind, tabId: entry.tabId, registerId: entry.writer, answer });
  return answer;
}

const tabIn = async (tx: Tx, tabId: string): Promise<TabView> => (await readTab(tabId, tx))!;

/** The tab's id as a request key is kept against it. */
export const tabIdOf = (tabId: unknown): string => String(tabId ?? "").toLowerCase();

/** The tab as it stands after a change (read after the commit). */
async function tabAfter(tabId: string): Promise<TabView> {
  return (await readTab(tabId))!;
}

/** The rights every tab write asks for: the restaurant switched on, and the right to take tables' orders. */
export async function assertTabWriter(actor: Pick<TabActor, "operator">): Promise<void> {
  assertMay(actor, TABS_RIGHT, NO_TABS_RIGHT);
  await assertRestaurantOn();
}

// ---------------------------------------------------------------------------------------------
// Open

export interface OpenTabInput {
  locationId: string;
  /** The register the tab is opened at, if any (a waiter's device stands at none). */
  registerId?: string | null;
  /** `table` with a table; else `dine_in` (the default) or `pickup`. */
  kind?: string | null;
  tableId?: string | null;
  /** What the floor and the kitchen call it; the table's name by default. */
  label?: string | null;
  guests?: number | null;
  /** The waiter serving it; the person opening it by default. */
  serverId?: string | null;
  customerId?: string | null;
  notes?: string | null;
  /** Items taken as it opens. */
  lines?: readonly TabLineInput[] | null;
  /** The device's key for this open: the same key again answers the tab it opened. */
  clientRequestId?: string | null;
}

function guestsOf(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const { min, max } = RESTAURANT_LIMITS.guests;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new ValidationError({ guests: [`Guests are ${min} to ${max}`] });
  return value;
}

async function tableAt(tableId: string, locationId: string): Promise<{ id: string; name: string }> {
  const [table] = isId(tableId)
    ? await db.select({ id: rstTables._id, name: rstTables.name, locationId: rstTables.locationId, isActive: rstTables.isActive }).from(rstTables).where(eq(rstTables._id, tableId)).limit(1)
    : [];
  if (!table || table.locationId !== locationId || !table.isActive) throw new ValidationError({ tableId: ["Choose a table of this branch"] });
  return { id: table.id, name: table.name };
}

async function openTabByKey(externalRef: string): Promise<TabView | null> {
  const [row] = await db
    .select({ id: saleDrafts._id })
    .from(saleDrafts)
    .where(and(eq(saleDrafts.source, TAB_SOURCE), eq(saleDrafts.externalRef, externalRef)))
    .limit(1);
  return row ? readTab(row.id) : null;
}

/** The tab a request key opened, if any. */
export async function tabOpenedBy(key: string): Promise<TabView | null> {
  return REQUEST_KEY.test(key) ? openTabByKey(`open:${key}`) : null;
}

/** A tab checked and priced, ready to be written. */
export interface PreparedTab {
  tabId: string;
  externalRef: string | null;
  locationId: string;
  registerId: string | null;
  kind: TabKind;
  tableId: string | null;
  label: string;
  guests: number | null;
  serverId: string | null;
  customerId: string | null;
  notes: string | null;
  priced: PricedLine[];
}

/** Checks and prices an open (the branch, the register, the table, the waiter, the customer, the items); writes nothing. */
/** rst-t4 (posmic CG-35): an order for later's items wait, held, until its time. */
function heldForLater(priced: PricedLine[]): PricedLine[] {
  return priced.map((line) => ({ ...line, extensions: { ...line.extensions, held: true } }));
}

/** rst-t4 (posmic CG-35, D-469): a delivery tab only for a delivery order (`options.delivery`, deliveries.ts), its items held when it is for later. */
export async function prepareTabOpen(actor: TabActor, input: OpenTabInput, options: { delivery?: boolean; holdLines?: boolean } = {}): Promise<PreparedTab> {
  const key = textOrNull(input.clientRequestId, 64);
  if (key && !REQUEST_KEY.test(key)) throw new ValidationError({ clientRequestId: ["The request key is malformed"] });
  const locationId = String(input.locationId ?? "").trim().toLowerCase();
  if (!isId(locationId)) throw new ValidationError({ locationId: ["Choose the branch"] });
  if (!canAccessLocation(scopeOfActor(actor), locationId)) throw new AuthorizationError("You do not work at this branch");
  const [branch] = await db.select({ isActive: locations.isActive }).from(locations).where(eq(locations._id, locationId)).limit(1);
  if (!branch || branch.isActive === false) throw new NotFoundError("Branch");
  // The register opening it owns it: the till's own (X-Register-Id); a manager at no till may name one, or none.
  assertRegisterNamed(actor);
  const named = input.registerId ? String(input.registerId).trim().toLowerCase() : null;
  if (actor.registerId && named && named !== actor.registerId) throw new ValidationError({ registerId: ["A till opens a tab at its own register"] });
  const registerId = writerRegisterOf(actor, named);
  if (registerId) await assertRegisterAt(actor, registerId, locationId);
  const table = input.tableId ? await tableAt(String(input.tableId).toLowerCase(), locationId) : null;
  const asked = input.kind ?? (table ? "table" : "dine_in");
  // Deliveries are not in v1.1 (PLAN.md D2): a tab is at a table, eaten in or taken away.
  if (!isTabKind(asked) || (asked === "delivery" && !options.delivery)) throw new ValidationError({ kind: [asked === "delivery" ? "Take a delivery order from Deliveries" : "Choose table, dine-in or pickup"] });
  const kind: TabKind = asked;
  if ((kind === "table") !== Boolean(table)) throw new ValidationError({ tableId: [kind === "table" ? "Choose the table" : "Only a table tab sits at a table"] });
  const label = textOrNull(input.label, RESTAURANT_LIMITS.tabLabel) ?? table?.name ?? (kind === "pickup" ? "Pickup" : "Dine-in");
  const guests = guestsOf(input.guests);
  const serverId = input.serverId === undefined ? actor.operator.id : input.serverId ? String(input.serverId).toLowerCase() : null;
  const customerId = input.customerId ? String(input.customerId).toLowerCase() : null;
  if (customerId && !(await findCustomerForSale(customerId))) throw new ValidationError({ customerId: ["Customer not found"] });
  const seated = input.lines && input.lines.length > 0 ? await seatedLines(input.lines, await priceTabLines(input.lines, { locationId, customerId }), guests) : [];
  const priced = options.holdLines ? heldForLater(seated) : seated;
  // An item sold out at the branch is not taken on a new tab.
  await assertNotSoldOut(locationId, priced);
  return {
    tabId: newId(),
    externalRef: key ? `open:${key}` : null,
    locationId,
    registerId,
    kind,
    tableId: table?.id ?? null,
    label,
    guests,
    serverId,
    customerId,
    notes: textOrNull(input.notes, 4000),
    priced,
  };
}

/**
 * Writes a prepared tab in the caller's transaction: its draft, its restaurant row and its items; a table waiting to be
 * cleared is taken again; the branch's screens hear it.
 */
export async function writeTabOpen(tx: Tx, prepared: PreparedTab, actor: TabActor, now: Date): Promise<void> {
  // O4: no order opens while the restaurant is being switched off, and a switch-off counts this one (restaurant-switch.ts).
  await holdRestaurantOn(tx);
  if (prepared.tableId) await assertTableSeatable(tx, prepared.tableId, now);
  await tx.insert(saleDrafts).values({
    _id: prepared.tabId,
    source: TAB_SOURCE,
    customerId: prepared.customerId,
    fulfillmentKind: prepared.kind,
    status: "open",
    externalRef: prepared.externalRef,
    locationId: prepared.locationId,
    registerId: prepared.registerId,
    version: 1,
    notes: prepared.notes,
    actorKind: actor.actor.kind,
    actorId: actor.actor.id,
    createdAt: now,
    updatedAt: now,
  });
  await tx.insert(rstTabs).values({
    draftId: prepared.tabId,
    locationId: prepared.locationId,
    tableId: prepared.tableId,
    label: prepared.label,
    guests: prepared.guests,
    serverId: prepared.serverId,
    // The register opening it owns it.
    ownerRegisterId: prepared.registerId,
    sectionId: await sectionOfTable(tx, prepared.tableId),
    createdAt: now,
    updatedAt: now,
  });
  if (prepared.priced.length > 0) await tx.insert(saleDraftLines).values(lineRows(prepared.tabId, prepared.priced, 0, now));
  if (prepared.tableId) {
    await tableTakenAgain(tx, prepared.tableId, now);
    // Another till's tab already on this table: both are kept, the table flagged.
    await flagTableIfShared(tx, prepared.tableId, prepared.tabId, prepared.registerId, now);
  }
  await finishTabWrite(tx, prepared.tabId, now);
}

/** Opens a tab, with or without items; the same request key again answers the tab it opened. */
export async function openTab(actor: TabActor, input: OpenTabInput, options: { now?: Date } = {}): Promise<{ tab: TabView; replayed: boolean }> {
  await assertTabWriter(actor);
  const now = options.now ?? new Date();
  const key = textOrNull(input.clientRequestId, 64);
  if (key && !REQUEST_KEY.test(key)) throw new ValidationError({ clientRequestId: ["The request key is malformed"] });
  const externalRef = key ? `open:${key}` : null;
  // The tab a key opened is answered only to who may write to it now (its branch, the writer's till, its owner).
  const replayOf = async (existing: TabView) => {
    if (!canAccessLocation(scopeOfActor(actor), existing.locationId)) throw new NotFoundError("Tab");
    await assertTabWriteAccess(actor, existing);
    return { tab: existing, replayed: true };
  };
  if (externalRef) {
    const existing = await openTabByKey(externalRef);
    if (existing) return replayOf(existing);
  }
  const prepared = await prepareTabOpen(actor, input);

  try {
    await withTransaction("restaurant.tab.open", (tx) => writeTabOpen(tx, prepared, actor, now));
  } catch (error) {
    // The same open sent twice at once: the first one stands.
    if (sqlState(error) === "23505" && externalRef) {
      const existing = await openTabByKey(externalRef);
      if (existing) return replayOf(existing);
    }
    if (sqlState(error) === "23503") throw new ValidationError({ serverId: ["Choose a member of staff"] });
    throw error;
  }
  return { tab: await tabAfter(prepared.tabId), replayed: false };
}

// ---------------------------------------------------------------------------------------------
// Items

/** Takes more items on an open tab. */
export async function addTabLines(
  actor: TabActor,
  tabId: string,
  input: { version: unknown; lines: readonly TabLineInput[]; clientRequestId?: string | null },
  options: { now?: Date } = {},
): Promise<TabView> {
  await assertTabWriter(actor);
  const key = tabRequestKeyOf(input.clientRequestId);
  return onceByKey(key, "lines", tabIdOf(tabId), () => requireWritableTab(actor, tabId), async () => {
    const now = options.now ?? new Date();
    const version = versionOf(input.version);
    const tab = await requireOwnedTabAt(actor, tabId, version);
    if (tab.lines.length + (input.lines?.length ?? 0) > RESTAURANT_LIMITS.linesPerTab) throw new ValidationError(`A tab holds at most ${RESTAURANT_LIMITS.linesPerTab} items`);
    const priced = await seatedLines(input.lines, await priceTabLines(input.lines, { locationId: tab.locationId, customerId: tab.customerId }), tab.guests);
    // An item sold out at the branch is not taken again; the items already on the tab stay.
    await assertNotSoldOut(tab.locationId, priced, { now });
    return withTransaction("restaurant.tab.add", async (tx) => {
      await claimTab(tx, tab.id, version, actor, now);
      await tx.insert(saleDraftLines).values(lineRows(tab.id, priced, await nextLinePosition(tx, tab.id), now));
      await finishTabWrite(tx, tab.id, now);
      await auditOwnerOverride(tx, actor, tab, "lines");
      return answered(tx, key, { kind: "lines", tabId: tab.id, writer: writerRegisterOf(actor) }, await tabIn(tx, tab.id));
    });
  });
}

/**
 * Changes an item not yet sent: how many, its options, its note (priced again); `held` marks it to send later (Send
 * skips it until it is named, "send now") or clears the mark; `course` moves it to a course (null: none).
 */
export async function changeTabLine(
  actor: TabActor,
  tabId: string,
  lineId: string,
  input: { version: unknown; qty?: number; modifiers?: readonly ModifierChoice[] | null; note?: string | null; held?: boolean | null; course?: number | null; clientRequestId?: string | null },
  options: { now?: Date } = {},
): Promise<TabView> {
  await assertTabWriter(actor);
  const key = tabRequestKeyOf(input.clientRequestId);
  return onceByKey(key, "change_line", tabIdOf(tabId), () => requireWritableTab(actor, tabId), async () => {
    const course = input.course === undefined ? undefined : courseAsked(input.course, input.course === null ? [] : await coursesOfBusiness());
    const now = options.now ?? new Date();
    const version = versionOf(input.version);
    // Only the register that owns the tab writes it.
    const tab = await requireOwnedTabAt(actor, tabId, version);
    const line = tab.lines.find((candidate) => candidate.id === String(lineId).toLowerCase());
    if (!line) throw new NotFoundError("Item");
    if (line.status !== "open") throw new ConflictError(line.status === "sent" ? "This item went to the kitchen: void it instead" : `This item is already ${line.status}`, { status: line.status });
    if (input.held !== undefined && input.held !== null && typeof input.held !== "boolean") throw new ValidationError({ held: ["Send true or false"] });
    const held = typeof input.held === "boolean" ? input.held : undefined;
    const repriced =
      input.qty !== undefined || input.modifiers !== undefined
        ? (
            await priceTabLines(
              [
                {
                  productId: line.productId,
                  variantId: line.variantId,
                  qty: input.qty ?? line.qty,
                  modifiers: input.modifiers === undefined ? line.modifiers.map((choice) => ({ optionId: choice.optionId })) : input.modifiers,
                  note: line.note,
                },
              ],
              { locationId: tab.locationId, customerId: tab.customerId },
            )
          )[0]!
        : null;
    return withTransaction("restaurant.tab.change", async (tx) => {
      await claimTab(tx, tab.id, version, actor, now);
      const [changed] = await tx
        .update(saleDraftLines)
        .set({
          ...(repriced ? { qty: repriced.qty, unitPrice: repriced.unitPrice, modifiers: repriced.modifiers as unknown as Array<Record<string, unknown>> } : {}),
          ...(repriced || held !== undefined || course !== undefined ? { extensions: lineExtensionsChange(repriced?.extensions, held, course) } : {}),
          ...(input.note !== undefined ? { note: textOrNull(input.note, RESTAURANT_LIMITS.lineNote) } : {}),
          updatedAt: now,
        })
        .where(and(eq(saleDraftLines._id, line.id), eq(saleDraftLines.draftId, tab.id), eq(saleDraftLines.status, "open")))
        .returning({ id: saleDraftLines._id });
      if (!changed) throw new ConflictError("This item changed meanwhile: load the tab again");
      await finishTabWrite(tx, tab.id, now);
      await auditOwnerOverride(tx, actor, tab, "change_line");
      return answered(tx, key, { kind: "change_line", tabId: tab.id, writer: writerRegisterOf(actor) }, await tabIn(tx, tab.id));
    });
  });
}

/**
 * A line's extensions changed in place: its price's source when priced again (a combo takes its parts and pricing as
 * they now stand), the "send later" mark set or cleared, its course set or taken off.
 */
function lineExtensionsChange(repriced: Record<string, unknown> | undefined, held: boolean | undefined, course?: number | null) {
  const removed = [...(held === false ? ["held"] : []), ...(course === null ? ["course"] : [])];
  const base = removed.reduce((value, name) => sql`(${value} - ${name}::text)`, sql`${saleDraftLines.extensions}`);
  const priced = repriced ? Object.fromEntries((["priceSource", "comboParts", "comboPricing"] as const).filter((name) => repriced[name] !== undefined).map((name) => [name, repriced[name]])) : {};
  const added: Record<string, unknown> = { ...priced, ...(held === true ? { held: true } : {}), ...(typeof course === "number" ? { course } : {}) };
  return sql`${base} || ${JSON.stringify(added)}::jsonb`;
}

/** Items to void or move: a line, whole or some of it. */
export interface LineQtyInput {
  lineId: string;
  /** How many; the whole line by default. */
  qty?: number | null;
}

/** The approval a void of sent items takes: the person's own `pos.void`, else a colleague's PIN (as a sale's void at the till). */
export async function approveSentVoid(actor: TabActor, tab: Pick<TabView, "locationId" | "registerId">, approval: ManagerApprovalInput | null | undefined, now: Date) {
  return requireManagerApproval({
    needs: voidApprovalNeeds(actor.operator),
    approval: approval ?? null,
    operator: actor.operator,
    place: { locationId: tab.locationId, registerId: tab.registerId },
    canApprove: true,
    defaults: { discountCapPercent: 100 },
    now,
  });
}

/**
 * Voids lines inside the caller's transaction (after the tab was claimed): an item not yet sent is simply void (or
 * fewer); a sent one is void with its reason (or fewer, the voided part a void line of its own), and the kitchen is
 * told. Answers what went to the kitchen.
 */
export async function voidLinesIn(
  tx: Tx,
  tab: TabView,
  asked: ReadonlyArray<{ lineId: string; qty: number }>,
  context: { actor: TabActor; reason: string | null; now: Date },
): Promise<{ voidedSent: VoidedItem[]; tickets: KitchenTicketView[] }> {
  const voidedSent: VoidedItem[] = [];
  let position = await nextLinePosition(tx, tab.id);
  const stamp = { voidReason: context.reason, voidedBy: context.actor.operator.id, voidedAt: context.now.toISOString() };
  for (const { lineId, qty } of asked) {
    const line = tab.lines.find((candidate) => candidate.id === lineId)!;
    const whole = qty >= line.qty;
    if (whole) {
      const [voided] = await tx
        .update(saleDraftLines)
        .set({ status: "void", extensions: sql`${saleDraftLines.extensions} || ${JSON.stringify(stamp)}::jsonb`, updatedAt: context.now })
        .where(and(eq(saleDraftLines._id, line.id), eq(saleDraftLines.status, line.status)))
        .returning({ id: saleDraftLines._id });
      if (!voided) throw new ConflictError("This item changed meanwhile: load the tab again");
    } else {
      await tx.update(saleDraftLines).set({ qty: line.qty - qty, updatedAt: context.now }).where(eq(saleDraftLines._id, line.id));
      if (line.status === "sent") {
        // The voided part stays on the tab as a void line of its own, so the record shows it.
        const [original] = await tx.select().from(saleDraftLines).where(eq(saleDraftLines._id, line.id)).limit(1);
        await tx.insert(saleDraftLines).values({
          ...original!,
          _id: newId(),
          position: position++,
          qty,
          status: "void",
          // The voided part keeps the line's kitchen reference.
          extensions: { ...splitPartExtensions(original!), ...stamp, voidOf: line.id },
          createdAt: context.now,
          updatedAt: context.now,
        });
      }
    }
    if (line.status === "sent") {
      voidedSent.push({
        lineId: line.id,
        draftLineId: line.kitchenLineId ?? line.id,
        qty,
        whole,
        name: line.name,
        modifiers: line.modifiers.map((choice) => choice.name),
        // A combo's void names its parts, each station the parts it made.
        ...(line.combo ? { parts: comboKitchenItems(line.name, line.combo, qty).map((part) => ({ name: part.name, qty: part.qty })) } : {}),
      });
    }
  }
  const tickets = await voidSentItems(tx, {
    locationId: tab.locationId,
    label: tab.label,
    draftId: tab.id,
    voided: voidedSent,
    reason: context.reason ?? "Void",
    firedBy: context.actor.operator.id,
    now: context.now,
  });
  return { voidedSent, tickets };
}

/** The lines asked for, checked against the tab: each once, open or sent, a quantity within the line. */
export function lineRequestOf(tab: TabView, lines: readonly LineQtyInput[], verb: "void" | "move"): Array<{ lineId: string; qty: number }> {
  if (!Array.isArray(lines) || lines.length === 0) throw new ValidationError(`Choose the items to ${verb}`);
  const seen = new Set<string>();
  return lines.map((asked) => {
    const lineId = String(asked?.lineId ?? "").toLowerCase();
    const line = tab.lines.find((candidate) => candidate.id === lineId);
    if (!line) throw new NotFoundError("Item");
    if (seen.has(lineId)) throw new ValidationError("An item is named twice");
    seen.add(lineId);
    if (line.status !== "open" && line.status !== "sent") throw new ConflictError(`${line.name} is already ${line.status}`, { status: line.status });
    const qty = asked.qty === undefined || asked.qty === null ? line.qty : Number(asked.qty);
    if (!Number.isFinite(qty) || qty <= 0 || qty > line.qty) throw new ValidationError(`${line.name}: ${verb} more than 0 and at most ${line.qty}`);
    // A combo goes whole, as it is sold.
    if (line.combo && !Number.isInteger(qty)) throw new ValidationError(`${line.name}: ${verb} whole combos`);
    return { lineId, qty };
  });
}

/**
 * Voids items: one not yet sent needs only the right to take orders; a sent one needs a reason and `pos.void` (or a
 * colleague's PIN), goes to the Activity log, and the kitchen is told.
 */
export async function voidTabLines(
  actor: TabActor,
  tabId: string,
  input: { version: unknown; lines: readonly LineQtyInput[]; reason?: string | null; approval?: ManagerApprovalInput | null; clientRequestId?: string | null },
  options: { now?: Date } = {},
): Promise<{ tab: TabView; tickets: KitchenTicketView[] }> {
  await assertTabWriter(actor);
  const key = tabRequestKeyOf(input.clientRequestId);
  return onceByKey(key, "void", tabIdOf(tabId), () => requireWritableTab(actor, tabId), async () => {
    const now = options.now ?? new Date();
    const version = versionOf(input.version);
    // Only the register that owns the tab writes it.
    const tab = await requireOwnedTabAt(actor, tabId, version);
    const asked = lineRequestOf(tab, input.lines, "void");
    const reason = textOrNull(input.reason, RESTAURANT_LIMITS.reason);
    const sent = asked.filter(({ lineId }) => tab.lines.find((line) => line.id === lineId)!.status === "sent");
    if (sent.length > 0 && !reason) throw new ValidationError({ reason: ["Say why the item is voided"] });
    const approval = sent.length > 0 ? await approveSentVoid(actor, tab, input.approval, now) : null;
    return withTransaction("restaurant.tab.void", async (tx) => {
      await claimTab(tx, tab.id, version, actor, now);
      const result = await voidLinesIn(tx, tab, asked, { actor, reason, now });
      await finishTabWrite(tx, tab.id, now);
      // A sent item's void, and whose PIN approved it, commit with the void (a keyed replay answers above and logs nothing).
      if (result.voidedSent.length > 0) {
        await auditInTransaction(tx, actor.audit, {
          action: "UPDATE",
          resource: "restaurantTab",
          resourceId: tab.id,
          resourceName: tab.label,
          metadata: { voided: result.voidedSent.map((item) => ({ lineId: item.lineId, name: item.name, qty: item.qty })), reason, ...approvalMetadata(approval), ...ownerOverrideOf(actor, tab) },
        });
      } else {
        await auditOwnerOverride(tx, actor, tab, "void");
      }
      return answered(tx, key, { kind: "void", tabId: tab.id, writer: writerRegisterOf(actor) }, { tab: await tabIn(tx, tab.id), tickets: result.tickets });
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Send

/**
 * What a line sends the kitchen: the item with its options and note; a combo sends each part ("Family Combo › Burger",
 * its units for the line's combos) to its own category's stations, every part naming the combo line, so the kitchen's
 * readiness and voids follow the line as one.
 */
export function sentItemsOf(line: TabLineView): FireItem[] {
  const reference = line.kitchenLineId ?? line.id;
  if (!line.combo) return [{ productId: line.productId, variantId: line.variantId, name: line.name, qty: line.qty, modifiers: line.modifiers.map((choice) => choice.name), note: line.note, draftLineId: reference, seat: line.seat, course: line.course }];
  return comboKitchenItems(line.name, line.combo, line.qty).map((part) => ({ ...part, modifiers: [], note: line.note, draftLineId: reference, seat: line.seat, course: line.course }));
}

/** The send a request key already made on this tab, answered as it was: the tab now and that send's tickets. */
async function sendByKey(actor: TabActor, tabId: string, key: string): Promise<{ tab: TabView; tickets: KitchenTicketView[]; replayed: true } | null> {
  if (!isId(tabId)) return null;
  const [sent] = await db
    .select({ id: rstTabSends._id })
    .from(rstTabSends)
    .where(and(eq(rstTabSends.draftId, tabId), eq(rstTabSends.clientRequestId, key)))
    .limit(1);
  if (!sent) return null;
  const tab = await requireWritableTab(actor, tabId);
  return { tab, tickets: await ticketsOfSend(sent.id), replayed: true };
}

/**
 * Sends the tab's new items (all, or those named) to the kitchen: they are `sent`, and one ticket per station carries
 * them under the branch's next order number (kitchen.ts).
 *
 * A send of "all" skips the items held to send later; naming them sends them ("send now") and clears the mark. Each
 * line sent is stamped with its kitchen reference (its own id; kitchen-lines.ts).
 *
 * Every send is a row of `rst_tab_sends` (the device's request key, the tab's version after it) its tickets name. The
 * same key again is looked up before the version is checked and answers the tab and that send's tickets without making
 * new ones, so a till whose answer was lost sends again with the same key and prints what comes back.
 */
export async function sendTab(
  actor: TabActor,
  tabId: string,
  input: SendTabInput,
  options: { now?: Date } = {},
): Promise<{ tab: TabView; tickets: KitchenTicketView[]; replayed: boolean }> {
  await assertTabWriter(actor);
  if (input.priority != null && !isTicketPriority(input.priority)) throw new ValidationError({ priority: ["Choose normal or rush"] });
  const now = options.now ?? new Date();
  const id = String(tabId ?? "").toLowerCase();
  const key = textOrNull(input.clientRequestId, 64);
  if (key && !REQUEST_KEY.test(key)) throw new ValidationError({ clientRequestId: ["The request key is malformed"] });
  if (key) {
    // A key another tab write or another tab holds is refused (409); a send's own replays below.
    await replayTabRequest(key, "send", isId(id) ? id : "", () => requireWritableTab(actor, id));
    const replay = await sendByKey(actor, id, key);
    if (replay) return replay;
  }
  try {
    return await sendOnce(actor, id, input, key, now);
  } catch (error) {
    // The same send twice at once: the first one stands; the second is answered as its replay.
    if (key) {
      const replay = await sendByKey(actor, id, key);
      if (replay) return replay;
    }
    throw error;
  }
}

/**
 * What a send takes. `course` fires that course ("call away"): its items not yet sent, held or not.
 * `holdLaterCourses` sends the first course among the items not held (with the items in no course) and holds the later
 * courses' items to be fired later; without either, every item not held goes, whatever its course.
 */
export interface SendTabInput {
  version: unknown;
  lineIds?: readonly string[] | null;
  clientRequestId?: string | null;
  priority?: unknown;
  course?: number | null;
  holdLaterCourses?: boolean | null;
}

/** The lines a send takes and those it holds for later courses. */
async function linesOfSend(tab: TabView, input: SendTabInput): Promise<{ lines: TabLineView[]; hold: TabLineView[] }> {
  const named = input.lineIds && input.lineIds.length > 0 ? new Set(input.lineIds.map((lineId) => String(lineId).toLowerCase())) : null;
  const fire = input.course === undefined || input.course === null ? null : courseAsked(input.course, await coursesOfBusiness());
  if (named && (fire !== null || input.holdLaterCourses)) throw new ValidationError("Send items by name, or by course, not both");
  const open = tab.lines.filter((line) => line.status === "open");
  if (fire !== null) {
    const lines = open.filter((line) => line.course === fire);
    if (lines.length === 0) throw new ValidationError(`Nothing in course ${fire} is waiting to be sent`);
    return { lines, hold: [] };
  }
  const lines = open.filter((line) => (named ? named.has(line.id) : !line.held));
  if (named && lines.length !== named.size) throw new ValidationError("Only items not yet sent can be sent");
  if (lines.length === 0) throw new ValidationError(open.some((line) => line.held) ? "Only items held to send later are left: send them now by name" : "Nothing new to send");
  if (!input.holdLaterCourses) return { lines, hold: [] };
  const coursed = lines.filter((line) => line.course !== null).map((line) => line.course!);
  if (coursed.length === 0) return { lines, hold: [] };
  const first = Math.min(...coursed);
  return { lines: lines.filter((line) => line.course === null || line.course === first), hold: lines.filter((line) => line.course !== null && line.course > first) };
}

async function sendOnce(
  actor: TabActor,
  tabId: string,
  input: SendTabInput,
  key: string | null,
  now: Date,
): Promise<{ tab: TabView; tickets: KitchenTicketView[]; replayed: false }> {
  const priority: TicketPriority = isTicketPriority(input.priority) ? input.priority : "normal";
  const version = versionOf(input.version);
  // Only the register that owns the tab sends it.
  const tab = await requireOwnedTabAt(actor, tabId, version);
  const { lines, hold } = await linesOfSend(tab, input);
  const tickets = await withTransaction("restaurant.tab.send", async (tx) => {
    const claimed = await claimTab(tx, tab.id, version, actor, now);
    // The later courses wait, held, to be fired by course.
    if (hold.length > 0) {
      await tx
        .update(saleDraftLines)
        .set({ extensions: sql`${saleDraftLines.extensions} || '{"held": true}'::jsonb`, updatedAt: now })
        .where(and(eq(saleDraftLines.draftId, tab.id), eq(saleDraftLines.status, "open"), inArray(saleDraftLines._id, hold.map((line) => line.id))));
    }
    const sent = await sendLinesIn(tx, tab, lines, { by: actor.operator.id, writer: writerRegisterOf(actor), key, version: claimed.version, now, priority });
    await finishTabWrite(tx, tab.id, now);
    await auditOwnerOverride(tx, actor, tab, "send");
    return sent.tickets;
  });
  return { tab: await tabAfter(tab.id), tickets, replayed: false };
}

/**
 * A tab's send inside the caller's transaction, once the tab is claimed (the caller finishes it): the lines marked sent
 * with their kitchen reference, the send's row with its key and the tab's version after it, the key held among the tab
 * writes' keys, and one ticket per station by the kitchen's routing. `by` is null when nobody sent them.
 */
export async function sendLinesIn(
  tx: Tx,
  tab: Pick<TabView, "id" | "locationId" | "label">,
  lines: readonly TabLineView[],
  context: { by: string | null; writer: string | null; key: string | null; version: number; now: Date; priority: TicketPriority },
): Promise<{ sendId: string; tickets: KitchenTicketView[] }> {
  const { now } = context;
  const marked = await tx
    .update(saleDraftLines)
    .set({
      status: "sent",
      extensions: sql`(${saleDraftLines.extensions} - 'held') || ${JSON.stringify({ sentAt: now.toISOString(), sentBy: context.by })}::jsonb || jsonb_build_object('kitchenLineId', coalesce(${saleDraftLines.extensions} ->> 'kitchenLineId', ${saleDraftLines._id}::text))`,
      updatedAt: now,
    })
    .where(and(eq(saleDraftLines.draftId, tab.id), eq(saleDraftLines.status, "open"), inArray(saleDraftLines._id, lines.map((line) => line.id))))
    .returning({ id: saleDraftLines._id });
  if (marked.length !== lines.length) throw new ConflictError("The tab changed meanwhile: load it again");
  const [send] = await tx
    .insert(rstTabSends)
    .values({ draftId: tab.id, clientRequestId: context.key, version: context.version, sentBy: context.by, sentAt: now })
    .returning({ id: rstTabSends._id });
  // The key is held for this send among the tab writes' keys, so no other write takes it.
  await recordTabRequest(tx, context.key, { kind: "send", tabId: tab.id, registerId: context.writer, answer: { sendId: send!.id } });
  const tickets = await fireTickets(tx, {
    locationId: tab.locationId,
    label: tab.label,
    draftId: tab.id,
    sendId: send!.id,
    items: lines.flatMap((line) => sentItemsOf(line)),
    firedBy: context.by,
    now,
    priority: context.priority,
  });
  // rst-t4 (posmic CG-35): a delivery order's items in the kitchen: it is being prepared.
  await markDeliverySent(tx, tab.id, now);
  return { sendId: send!.id, tickets };
}
