import "server-only";

import { and, asc, eq, gt, inArray, or, sql } from "drizzle-orm";
import { ApiError, AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation, canAccessRegister, scopeOf, type LocationScope } from "@/lib/access/scope";
import { auditInTransaction } from "@/lib/audit";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { customers, registers, rstTables, rstTabs, saleDraftLines, saleDrafts, users } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { NO_KITCHEN, kitchenLineIdOf, kitchenOfReferences, kitchenSummaryOf, type LineKitchen, type TabKitchenSummary } from "./kitchen-lines";
import type { ChosenModifier } from "./line-modifiers";
import { bumpBranchChanges } from "./notify";
import type { TabActor } from "./restaurant-actor";
import { courseOfExtensions, isTabKind, seatOfExtensions, type TabKind, type TabLineStatus } from "./restaurant-values";
import { kitchenRouterAt } from "./stations";
import { TAB_BILL_STALE, TAB_HAS_UNSENT, TAB_OWNED_ELSEWHERE } from "./tab-refusals";
import { kitchenProductIdsOf, orderedComboOf, type OrderedCombo } from "./tab-combos";
import type { SaleDraftLineRecord, SaleDraftRecord } from "@/lib/sales/sale-drafts";

/**
 * A restaurant's tabs as stored (Posmic RST3, D-328): a tab is a sale draft (`source` `restaurant`, its fulfilment kind
 * the tab's) with its `rst_tabs` row beside it under the same id. The tab services (tab-lines, tab-moves) share what is
 * here: reading tabs, claiming one at the version the caller read, and telling the branch's screens it changed.
 *
 * A tab opens empty and keeps a line's state (sent, voided) across changes, so the tab services write a tab's draft and
 * lines themselves (lib/sales/sale-drafts.ts reads drafts and completes one for its sale), with one version claim per
 * change.
 *
 * (docs/port-v1.1/PLAN.md §2, D2): one business, so no tenant; the waiter is a `users` row. Not in v1.1, and not
 * on the tab here: deliveries, tab parts, the service charge and channel fees, and stock holds (this app keeps no stock
 * reservations: a tab's items leave the shelf when its sale is written, as every sale's do). The kitchen's routing
 * counts (which items go to a station, Posmic RST9, D-375) and a line's kitchen status are read with the tab.
 */

export const TAB_SOURCE = "restaurant";

/** A tab's line as the till shows it. */
export interface TabLineView {
  id: string;
  position: number;
  productId: string;
  variantId: string | null;
  name: string;
  qty: number;
  /** A unit's price when the line was taken, its options' changes included (a combo: one combo's); the bill charges it. */
  unitPrice: number;
  amount: number;
  modifiers: ChosenModifier[];
  note: string | null;
  status: TabLineStatus;
  /** When it went to the kitchen. */
  sentAt: string | null;
  /** A voided line: why. */
  voidReason: string | null;
  /** The item goes to at least one kitchen station by the routing rule as it stands (a voided line: false). */
  toKitchen: boolean;
  /** The kitchen reference (the line sent, a split part's root); null while never sent. */
  kitchenLineId: string | null;
  /** An item not yet sent held to send later ("send later"): Send skips it. */
  held: boolean;
  /** Where it stands in the kitchen (in the kitchen, ready, served); null when not sent or no station took it. */
  kitchen: LineKitchen | null;
  /** Who priced the line (`extensions.priceSource`). Server-side only. */
  priceSource: string | null;
  /** A combo's parts and pricing as taken; null for any other line. Server-side only. */
  combo: OrderedCombo | null;
  /** The seat it is for (1 to the guests); null: the table shares it. */
  seat: number | null;
  /** The course it is in (1 is Settings → Restaurant's first); null: none. */
  course: number | null;
}

export type TabStatus = "open" | "completed" | "cancelled" | "expired";

export interface TabView {
  id: string;
  locationId: string;
  registerId: string | null;
  /** The register that owns the tab; only it writes (`assertTabOwner`). */
  ownerRegisterId: string | null;
  kind: TabKind;
  tableId: string | null;
  tableName: string | null;
  label: string;
  guests: number | null;
  serverId: string | null;
  /** The waiter's name, for the tab's header; null without one. */
  serverName: string | null;
  customerId: string | null;
  /** The customer's name, for the tab's chip; null without one. */
  customerName: string | null;
  status: TabStatus;
  version: number;
  notes: string | null;
  lines: TabLineView[];
  /** Items not yet sent, held ones apart. */
  unsentCount: number;
  heldCount: number;
  /** Items not yet sent that go to a kitchen station (an item no station takes is not counted; a held one is not): the Send count. */
  kitchenUnsentCount: number;
  /** Items for the kitchen held to send later. */
  kitchenHeldCount: number;
  /** The sent items still being made, those ready at the pass, and the ready lines. */
  kitchen: TabKitchenSummary;
  /** The lines not voided, at their prices as taken. */
  subtotal: number;
  openedAt: Date;
  updatedAt: Date;
}

/** A tab on the floor: its facts and totals without its lines. */
export type TabSummary = Omit<TabView, "lines"> & { lineCount: number };

type DraftRow = typeof saleDrafts.$inferSelect;
type LineRow = typeof saleDraftLines.$inferSelect;

const ID = /^[0-9a-f]{24}$/;

export function isId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}

/** The right to take tables' orders: every tab write, and paying a tab, ask for it. */
export const TABS_RIGHT = "restaurant.tables";
export const NO_TABS_RIGHT = "You cannot take tables' orders";

/** The person holds the right (an owner holds every one). */
export function mayDo(actor: Pick<TabActor, "operator">, key: string): boolean {
  return actor.operator.isOwner || hasPermission(actor.operator.permissions, key);
}

export function assertMay(actor: Pick<TabActor, "operator">, key: string, message: string): void {
  if (!mayDo(actor, key)) throw new AuthorizationError(message);
}

export function scopeOfActor(actor: Pick<TabActor, "operator">): LocationScope {
  return scopeOf({ isOwner: actor.operator.isOwner, locationIds: actor.operator.locationIds, registerIds: actor.operator.registerIds });
}

/** The version the caller read; anything else is refused before a claim is tried. */
export function versionOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw new ValidationError({ version: ["Send the version you read"] });
  return value;
}

export function textOrNull(value: unknown, max: number): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text ? text.slice(0, max) : null;
}

const str = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

function lineView(line: LineRow, currency: string, toKitchen: boolean, kitchen: ReadonlyMap<string, LineKitchen>): TabLineView {
  const extensions = line.extensions ?? {};
  const kitchenLineId = kitchenLineIdOf(line);
  return {
    id: line._id,
    position: line.position,
    productId: line.productId,
    variantId: line.variantId ?? null,
    name: str(extensions.name) ?? "",
    qty: line.qty,
    unitPrice: line.unitPrice,
    amount: quantizeToCurrency(line.qty * line.unitPrice, currency),
    modifiers: (Array.isArray(line.modifiers) ? line.modifiers : []) as unknown as ChosenModifier[],
    note: line.note ?? null,
    status: line.status,
    sentAt: str(extensions.sentAt),
    voidReason: str(extensions.voidReason),
    toKitchen,
    kitchenLineId,
    held: line.status === "open" && extensions.held === true,
    kitchen: line.status !== "open" && line.status !== "void" && kitchenLineId ? (kitchen.get(kitchenLineId) ?? null) : null,
    priceSource: str(extensions.priceSource),
    combo: orderedComboOf(extensions),
    seat: seatOfExtensions(extensions),
    course: courseOfExtensions(extensions),
  };
}

const TAB_COLUMNS = {
  draft: saleDrafts,
  tab: rstTabs,
  tableName: rstTables.name,
  // The names the tab's header shows (both left joins: a tab may have neither).
  serverName: users.name,
  customerName: customers.name,
};

type TabRow = {
  draft: DraftRow;
  tab: typeof rstTabs.$inferSelect;
  tableName: string | null;
  serverName: string | null;
  customerName: string | null;
};

function tabOf(row: TabRow, lines: readonly LineRow[], currency: string, kitchenLines: ReadonlySet<string> = new Set(), kitchen: ReadonlyMap<string, LineKitchen> = new Map()): TabView {
  const views = [...lines].sort((a, b) => a.position - b.position).map((line) => lineView(line, currency, kitchenLines.has(line._id), kitchen));
  const kind = isTabKind(row.draft.fulfillmentKind) ? row.draft.fulfillmentKind : "dine_in";
  return {
    id: row.draft._id,
    locationId: row.draft.locationId,
    registerId: row.draft.registerId ?? null,
    ownerRegisterId: row.tab.ownerRegisterId ?? null,
    kind,
    tableId: row.tab.tableId ?? null,
    tableName: row.tableName ?? null,
    label: row.tab.label,
    guests: row.tab.guests ?? null,
    serverId: row.tab.serverId ?? null,
    serverName: row.tab.serverId ? (row.serverName ?? null) : null,
    customerId: row.draft.customerId ?? null,
    customerName: row.draft.customerId ? (row.customerName ?? null) : null,
    status: row.draft.status,
    version: row.draft.version,
    notes: row.draft.notes ?? null,
    lines: views,
    unsentCount: views.filter((line) => line.status === "open" && !line.held).length,
    heldCount: views.filter((line) => line.held).length,
    kitchenUnsentCount: views.filter((line) => line.status === "open" && line.toKitchen && !line.held).length,
    kitchenHeldCount: views.filter((line) => line.status === "open" && line.toKitchen && line.held).length,
    kitchen: kitchenSummaryOf(views),
    subtotal: quantizeToCurrency(
      views.filter((line) => line.status !== "void").reduce((sum, line) => sum + line.amount, 0),
      currency,
    ),
    openedAt: row.draft.createdAt,
    updatedAt: row.draft.updatedAt,
  };
}

export async function currencyOfBusiness(): Promise<string> {
  const settings = await getSettingsLean();
  return settings.general?.defaultCurrency || "USD";
}

/** The tabs' rows joined to their table, waiter and customer. */
function tabRows(executor: Executor) {
  return executor
    .select(TAB_COLUMNS)
    .from(rstTabs)
    // A tab is a restaurant draft: a draft of another source is no tab (404), whatever row sits beside it.
    .innerJoin(saleDrafts, and(eq(saleDrafts._id, rstTabs.draftId), eq(saleDrafts.source, TAB_SOURCE)))
    .leftJoin(rstTables, eq(rstTables._id, rstTabs.tableId))
    .leftJoin(users, eq(users.id, rstTabs.serverId))
    .leftJoin(customers, eq(customers._id, saleDrafts.customerId));
}

/**
 * The lines (of tabs at any branches) whose item goes to a kitchen station, by the one routing rule (stations.ts
 * `kitchenRouterAt`): one read of each branch's stations and products. A combo taken with its parts goes when any of its
 * parts goes (`kitchenProductIdsOf`).
 */
export async function kitchenLineIds(lines: ReadonlyArray<{ id: string; productIds: readonly string[]; locationId: string }>, executor: Executor = db): Promise<Set<string>> {
  const out = new Set<string>();
  const byBranch = new Map<string, Array<{ id: string; productIds: readonly string[] }>>();
  for (const line of lines) byBranch.set(line.locationId, [...(byBranch.get(line.locationId) ?? []), line]);
  for (const [locationId, branchLines] of byBranch) {
    const router = await kitchenRouterAt(locationId, [...new Set(branchLines.flatMap((line) => line.productIds))], executor);
    for (const line of branchLines) if (line.productIds.some((productId) => router.goesToKitchen(productId))) out.add(line.id);
  }
  return out;
}

/** Tabs by id with their lines, in a few queries (the tabs, their lines, each branch's routing, the kitchen's status); an id that is no tab is absent. */
export async function readTabs(ids: readonly string[], executor: Executor = db): Promise<Map<string, TabView>> {
  const wanted = [...new Set(ids.filter(isId))];
  if (wanted.length === 0) return new Map();
  const rows = await tabRows(executor).where(inArray(rstTabs.draftId, wanted));
  if (rows.length === 0) return new Map();
  const lines = await executor.select().from(saleDraftLines).where(inArray(saleDraftLines.draftId, rows.map((row) => row.draft._id)));
  const currency = await currencyOfBusiness();
  const byDraft = new Map<string, LineRow[]>();
  for (const line of lines) byDraft.set(line.draftId, [...(byDraft.get(line.draftId) ?? []), line]);
  const branchOf = new Map(rows.map((row) => [row.draft._id, row.draft.locationId]));
  const kitchenLines = await kitchenLineIds(
    lines.filter((line) => line.status !== "void").map((line) => ({ id: line._id, productIds: kitchenProductIdsOf(line), locationId: branchOf.get(line.draftId)! })),
    executor,
  );
  // The sent lines' kitchen status, by their kitchen reference (one query).
  const references = lines.filter((line) => line.status === "sent" || line.status === "fulfilled").map(kitchenLineIdOf);
  const statuses = await kitchenOfReferences(references.filter((reference): reference is string => Boolean(reference)), executor);
  return new Map(rows.map((row) => [row.draft._id, tabOf(row, byDraft.get(row.draft._id) ?? [], currency, kitchenLines, statuses)]));
}

export async function readTab(id: string, executor: Executor = db): Promise<TabView | null> {
  if (!isId(id)) return null;
  return (await readTabs([id], executor)).get(id) ?? null;
}

/** A tab the person may see (its branch in their scope), else 404: another branch's tab is not named. */
export async function requireTab(actor: Pick<TabActor, "operator">, id: string, executor: Executor = db): Promise<TabView> {
  const tab = await readTab(String(id ?? "").toLowerCase(), executor);
  if (!tab || !canAccessLocation(scopeOfActor(actor), tab.locationId)) throw new NotFoundError("Tab");
  return tab;
}

/**
 * An open tab the person may see, read at the version they name: the change is worked out from this read and the claim
 * holds the same version, so nothing that moved in between is overwritten.
 */
export async function requireOpenTabAt(actor: Pick<TabActor, "operator">, id: string, version: number, executor: Executor = db): Promise<TabView> {
  const tab = await requireTab(actor, id, executor);
  if (tab.status !== "open") throw new ConflictError(`This tab is already ${tab.status}`, { status: tab.status });
  if (tab.version !== version) throw new ConflictError("This tab changed meanwhile: load it again", { version: tab.version });
  return tab;
}

// ---------------------------------------------------------------------------------------------
// One till owns a tab (Posmic W7.T3, decisions F3).

/** The register a write comes from: the paired till's own, else the one the write names (a browser till's), else none. */
export function writerRegisterOf(actor: Pick<TabActor, "registerId">, named?: string | null): string | null {
  return actor.registerId ?? (named ? String(named).toLowerCase() : null);
}

/** The right that lets a tab be written from no till at all: a manager's owner override (audited). */
export const OVERRIDE_RIGHT = "restaurant.manage";

/** A tab write with no `X-Register-Id` from someone who is not a manager: 400 REGISTER_REQUIRED. */
export function registerRequired(): ApiError {
  return new ApiError("Name the till this comes from (X-Register-Id): only a manager changes a tab from no till", 400, "REGISTER_REQUIRED");
}

/**
 * A tab write names its till (security review of W3-T3, CTO rule): a writer at no register is a manager (`restaurant.manage`)
 * overriding the till that owns the tab, which the write audits (`auditOwnerOverride`); anyone else is refused.
 */
export function assertRegisterNamed(actor: Pick<TabActor, "operator" | "registerId">): void {
  if (!actor.registerId && !mayDo(actor, OVERRIDE_RIGHT)) throw registerRequired();
}

/**
 * The register a till writes from: one the person may work at (else 403), that exists, is switched on and stands at the
 * branch written to (else 400).
 */
export async function assertRegisterAt(actor: Pick<TabActor, "operator">, registerId: string, locationId: string, executor: Executor = db): Promise<void> {
  if (!canAccessRegister(scopeOfActor(actor), registerId)) throw new AuthorizationError("You do not have access to this register");
  const [register] = isId(registerId)
    ? await executor.select({ locationId: registers.locationId, isActive: registers.isActive }).from(registers).where(eq(registers._id, registerId)).limit(1)
    : [];
  if (!register || !register.isActive || register.locationId !== locationId) throw new ValidationError({ registerId: ["Choose a switched-on register of this branch"] });
}

/** Another register owns the tab: 409 TAB_OWNED_ELSEWHERE, naming the owner. */
export function tabOwnedElsewhere(ownerRegisterId: string): ApiError {
  const error = new ApiError("Another till owns this tab: take it over to change it", 409, TAB_OWNED_ELSEWHERE);
  error.details = { ownerRegisterId };
  return error;
}

/** Only the register that owns a tab writes to it. A tab with no owner, and a writer at no register (a manager's override, `assertTabWriteAccess`), are not held to it. */
export function assertTabOwner(tab: Pick<TabView, "ownerRegisterId">, writer: string | null): void {
  if (tab.ownerRegisterId && writer && tab.ownerRegisterId !== writer) throw tabOwnedElsewhere(tab.ownerRegisterId);
}

/**
 * Who writes to this tab: a till at a switched-on register of the tab's branch that owns the tab (or the tab has no
 * owner), or a manager at no till (an owner override).
 */
export async function assertTabWriteAccess(actor: Pick<TabActor, "operator" | "registerId">, tab: Pick<TabView, "locationId" | "ownerRegisterId">): Promise<void> {
  assertRegisterNamed(actor);
  if (!actor.registerId) return;
  await assertRegisterAt(actor, actor.registerId, tab.locationId);
  assertTabOwner(tab, actor.registerId);
}

/** A tab the person may see and write to (any status): what a keyed write checks before it answers a stored answer. */
export async function requireWritableTab(actor: Pick<TabActor, "operator" | "registerId">, id: string): Promise<TabView> {
  const tab = await requireTab(actor, id);
  await assertTabWriteAccess(actor, tab);
  return tab;
}

/** An open tab at the version the caller read, which the writer may write to (`assertTabWriteAccess`). */
export async function requireOwnedTabAt(actor: Pick<TabActor, "operator" | "registerId">, id: string, version: number): Promise<TabView> {
  const tab = await requireOpenTabAt(actor, id, version);
  await assertTabWriteAccess(actor, tab);
  return tab;
}

/** What an audit row of a write from no till adds: the override, the owner it overrode, and who did it. */
export function ownerOverrideOf(actor: Pick<TabActor, "registerId" | "operator" | "sessionUserId">, tab: Pick<TabView, "ownerRegisterId">): Record<string, unknown> {
  if (actor.registerId) return {};
  return { ownerOverride: true, ownerRegisterId: tab.ownerRegisterId, operatorId: actor.operator.id, userId: actor.sessionUserId };
}

/** A manager's write from no till, recorded in the write's own transaction (a till's write records nothing here). */
export async function auditOwnerOverride(
  tx: Tx,
  actor: Pick<TabActor, "registerId" | "operator" | "sessionUserId" | "audit">,
  tab: Pick<TabView, "id" | "label" | "ownerRegisterId">,
  write: string,
): Promise<void> {
  if (actor.registerId) return;
  await auditInTransaction(tx, actor.audit, {
    action: "UPDATE",
    resource: "restaurantTab",
    resourceId: tab.id,
    resourceName: tab.label,
    metadata: { write, ...ownerOverrideOf(actor, tab) },
  });
}

/**
 * A manager's write from no till that takes an order from its till, or ends it, says why (400 without): the reason is all
 * the Activity log holds to explain an order moved or cancelled over the till that owns it. A till's own write is not
 * asked here (a cancel still asks one once the kitchen has an item).
 */
export function assertOverrideReason(actor: Pick<TabActor, "registerId">, reason: string | null, ask: string): void {
  if (!actor.registerId && !reason) throw new ValidationError({ reason: [ask] });
}

/**
 * Paying a tab at `POST /api/restaurant/tabs/:id/pay`: the sale's register is the till's own (`X-Register-Id`), or, from
 * no till, a manager's. The sale's register is then held to the till's checks by createSale (switched on, the person's,
 * the tab's branch) and to the tab's owner (`assertTabPayable`).
 */
export function assertPayingRegister(payer: Pick<TabActor, "operator" | "registerId">, saleRegisterId: string | null | undefined): void {
  assertRegisterNamed(payer);
  const sale = saleRegisterId ? String(saleRegisterId).trim().toLowerCase() : null;
  if (payer.registerId && sale !== payer.registerId) throw new ValidationError({ registerId: ["Pay at the till that names itself in X-Register-Id"] });
}

// ---------------------------------------------------------------------------------------------
// Paying a tab (Posmic's payTab rules, RST9 and W7.T3): createSale with the tab's `draftId` asks these on every route.

/** RST9 (D-375): the tab's items not yet sent to the kitchen: 409 TAB_HAS_UNSENT naming them, the held ones apart. */
export function tabHasUnsent(lines: ReadonlyArray<Pick<SaleDraftLineRecord, "_id" | "name" | "qty" | "extensions">>): ApiError {
  const count = lines.length;
  const isHeld = (line: (typeof lines)[number]) => line.extensions.held === true;
  const held = lines.filter(isHeld);
  const heldNote = held.length > 0 ? ` (${held.length} held to send later)` : "";
  const error = new ApiError(`${count} ${count === 1 ? "item has" : "items have"} not gone to the kitchen yet${heldNote}: send them first`, 409, TAB_HAS_UNSENT);
  const view = (line: (typeof lines)[number]) => ({ lineId: line._id, name: line.name, qty: line.qty });
  error.details = { count, lines: lines.filter((line) => !isHeld(line)).map(view), held: held.map(view) };
  return error;
}

/**
 * The sale of a tab comes to another sum than the bill its payment says it charges (an offer ended since the bill was
 * read, or the sale is for another customer than the bill was): 409 TAB_BILL_STALE with what it now comes to. Nothing was
 * taken; the till reads the bill again.
 */
export function tabBillStale(total: number): ApiError {
  const error = new ApiError("The bill changed since it was read: read it again, then take the payment", 409, TAB_BILL_STALE);
  error.details = { total };
  return error;
}

/**
 * Before a sale pays a tab (lib/sales/sale-drafts.ts `draftForSale`): the person takes tables' orders, the paying
 * register owns the tab (a register that took it over owns it since), and every item went to the kitchen, so no item is
 * marked sold without having reached it. The sale's claim holds the version read here, so a take-over or an item added
 * after this read refuses the sale with 409.
 */
export async function assertTabPayable(
  draft: Pick<SaleDraftRecord, "_id" | "lines">,
  payer: Pick<TabActor, "operator"> & { registerId: string | null },
  executor: Executor = db,
): Promise<void> {
  assertMay(payer, TABS_RIGHT, NO_TABS_RIGHT);
  const [tab] = await executor.select({ ownerRegisterId: rstTabs.ownerRegisterId }).from(rstTabs).where(eq(rstTabs.draftId, draft._id)).limit(1);
  if (!tab) throw new NotFoundError("Tab");
  assertTabOwner({ ownerRegisterId: tab.ownerRegisterId ?? null }, payer.registerId);
  const unsent = draft.lines.filter((line) => line.status === "open");
  if (unsent.length > 0) throw tabHasUnsent(unsent);
}

/**
 * Two tills opened a tab on one table: both tabs stay and the table is flagged for a manager's merge; flagged only when
 * another register's open tab is there too.
 */
export async function flagTableIfShared(tx: Tx, tableId: string, tabId: string, owner: string | null, now: Date): Promise<boolean> {
  const others = await tx
    .select({ owner: rstTabs.ownerRegisterId })
    .from(rstTabs)
    .innerJoin(saleDrafts, eq(saleDrafts._id, rstTabs.draftId))
    .where(and(eq(rstTabs.tableId, tableId), eq(saleDrafts.status, "open"), sql`${rstTabs.draftId} <> ${tabId}`));
  if (!others.some((other) => (other.owner ?? null) !== owner)) return false;
  await tx.update(rstTables).set({ needsMerge: true, updatedAt: now }).where(and(eq(rstTables._id, tableId), eq(rstTables.needsMerge, false)));
  return true;
}

/** Clears a table's merge flag once at most one open tab is left on it. */
export async function settleTableFlag(tx: Tx, tableId: string | null, now: Date): Promise<void> {
  if (!tableId) return;
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(rstTabs)
    .innerJoin(saleDrafts, eq(saleDrafts._id, rstTabs.draftId))
    .where(and(eq(rstTabs.tableId, tableId), eq(saleDrafts.status, "open")));
  if ((row?.count ?? 0) <= 1) await tx.update(rstTables).set({ needsMerge: false, updatedAt: now }).where(and(eq(rstTables._id, tableId), eq(rstTables.needsMerge, true)));
}

/** The section a table is served in (the sales by section); null off a table or without one. */
export async function sectionOfTable(executor: Executor, tableId: string | null): Promise<string | null> {
  if (!tableId) return null;
  const [row] = await executor.select({ sectionId: rstTables.sectionId }).from(rstTables).where(eq(rstTables._id, tableId)).limit(1);
  return row?.sectionId ?? null;
}

/** Where a page of open tabs ends: the last tab's opening time (PostgreSQL's text) and id. */
export interface TabKey {
  t: string;
  id: string;
}

/**
 * A branch's open tabs, oldest first, one keyset page at a time, each with its totals (one query and an aggregate over
 * the page's lines): the floor's view.
 */
export async function listOpenTabsPage(
  actor: Pick<TabActor, "operator">,
  query: { locationId: string; tableId?: string | null; limit?: number; after?: TabKey | null },
): Promise<{ tabs: TabSummary[]; next: TabKey | null }> {
  if (!canAccessLocation(scopeOfActor(actor), query.locationId)) throw new AuthorizationError("You do not work at this branch");
  const limit = Math.min(Math.max(1, query.limit ?? 100), 200);
  const after = query.after ? sql`${query.after.t}::timestamptz` : null;
  const rows = await db
    .select({ ...TAB_COLUMNS, cursorT: sql<string>`${saleDrafts.createdAt}::text` })
    .from(rstTabs)
    .innerJoin(saleDrafts, and(eq(saleDrafts._id, rstTabs.draftId), eq(saleDrafts.source, TAB_SOURCE)))
    .leftJoin(rstTables, eq(rstTables._id, rstTabs.tableId))
    .leftJoin(users, eq(users.id, rstTabs.serverId))
    .leftJoin(customers, eq(customers._id, saleDrafts.customerId))
    .where(
      and(
        eq(rstTabs.locationId, query.locationId),
        eq(saleDrafts.status, "open"),
        query.tableId ? eq(rstTabs.tableId, query.tableId) : undefined,
        after && query.after ? or(gt(saleDrafts.createdAt, after), and(eq(saleDrafts.createdAt, after), gt(saleDrafts._id, query.after.id))) : undefined,
      ),
    )
    .orderBy(asc(saleDrafts.createdAt), asc(saleDrafts._id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const next = rows.length > limit && last ? { t: last.cursorT, id: last.draft._id } : null;
  if (page.length === 0) return { tabs: [], next: null };
  const pageIds = page.map((row) => row.draft._id);
  const totals = await db
    .select({
      draftId: saleDraftLines.draftId,
      lineCount: sql<number>`count(*) filter (where ${saleDraftLines.status} <> 'void')::int`,
      unsentCount: sql<number>`count(*) filter (where ${saleDraftLines.status} = 'open' and coalesce((${saleDraftLines.extensions} ->> 'held')::boolean, false) = false)::int`,
      heldCount: sql<number>`count(*) filter (where ${saleDraftLines.status} = 'open' and coalesce((${saleDraftLines.extensions} ->> 'held')::boolean, false))::int`,
      subtotal: sql<string>`coalesce(sum(${saleDraftLines.qty} * ${saleDraftLines.unitPrice}) filter (where ${saleDraftLines.status} <> 'void'), 0)::text`,
    })
    .from(saleDraftLines)
    .where(inArray(saleDraftLines.draftId, pageIds))
    .groupBy(saleDraftLines.draftId);
  const byDraft = new Map(totals.map((row) => [row.draftId, row]));
  // The items not yet sent that go to a kitchen station, by the one routing rule (a held one counted apart), and the sent
  // ones by their kitchen status (line and quantity, not the ticket's tab).
  const live = await db
    .select({ _id: saleDraftLines._id, draftId: saleDraftLines.draftId, productId: saleDraftLines.productId, status: saleDraftLines.status, qty: saleDraftLines.qty, extensions: saleDraftLines.extensions })
    .from(saleDraftLines)
    .where(and(inArray(saleDraftLines.draftId, pageIds), inArray(saleDraftLines.status, ["open", "sent"])));
  const unsent = live.filter((line) => line.status === "open");
  const toKitchen = await kitchenLineIds(unsent.map((line) => ({ id: line._id, productIds: kitchenProductIdsOf(line), locationId: query.locationId })));
  const kitchenUnsent = new Map<string, number>();
  const kitchenHeld = new Map<string, number>();
  for (const line of unsent) {
    if (!toKitchen.has(line._id)) continue;
    const counts = line.extensions?.held === true ? kitchenHeld : kitchenUnsent;
    counts.set(line.draftId, (counts.get(line.draftId) ?? 0) + 1);
  }
  const sent = live.filter((line) => line.status === "sent");
  const statuses = await kitchenOfReferences(sent.map(kitchenLineIdOf).filter((reference): reference is string => Boolean(reference)));
  const sentByDraft = new Map<string, Array<{ status: string; qty: number; kitchen: LineKitchen | null }>>();
  for (const line of sent) {
    const reference = kitchenLineIdOf(line);
    sentByDraft.set(line.draftId, [...(sentByDraft.get(line.draftId) ?? []), { status: line.status, qty: line.qty, kitchen: reference ? (statuses.get(reference) ?? null) : null }]);
  }
  const currency = await currencyOfBusiness();
  return {
    tabs: page.map(({ cursorT: _cursor, ...row }) => {
      const { lines: _lines, ...tab } = tabOf(row, [], currency);
      const sum = byDraft.get(row.draft._id);
      return {
        ...tab,
        subtotal: quantizeToCurrency(Number(sum?.subtotal ?? 0), currency),
        lineCount: sum?.lineCount ?? 0,
        unsentCount: sum?.unsentCount ?? 0,
        heldCount: sum?.heldCount ?? 0,
        kitchenUnsentCount: kitchenUnsent.get(row.draft._id) ?? 0,
        kitchenHeldCount: kitchenHeld.get(row.draft._id) ?? 0,
        kitchen: sentByDraft.has(row.draft._id) ? kitchenSummaryOf(sentByDraft.get(row.draft._id)!) : { ...NO_KITCHEN },
      };
    }),
    next,
  };
}

/**
 * The tab claimed for one change: still open and at the version the caller read, moved to the next version with the
 * actor recorded; 409 otherwise (two waiters on one tab never overwrite each other).
 */
export async function claimTab(
  tx: Tx,
  tabId: string,
  version: number,
  actor: Pick<TabActor, "actor">,
  now: Date,
  set: Partial<typeof saleDrafts.$inferInsert> = {},
): Promise<DraftRow> {
  const [claimed] = await tx
    .update(saleDrafts)
    .set({ ...set, version: sql`${saleDrafts.version} + 1`, actorKind: actor.actor.kind, actorId: actor.actor.id, updatedAt: now })
    .where(and(eq(saleDrafts._id, tabId), eq(saleDrafts.status, "open"), eq(saleDrafts.version, version)))
    .returning();
  if (claimed) return claimed;
  const [current] = await tx.select({ status: saleDrafts.status, version: saleDrafts.version }).from(saleDrafts).where(eq(saleDrafts._id, tabId)).limit(1);
  if (!current) throw new NotFoundError("Tab");
  if (current.status !== "open") throw new ConflictError(`This tab is already ${current.status}`, { status: current.status });
  throw new ConflictError("This tab changed meanwhile: load it again", { version: current.version });
}

/** The next free line position on a tab (its lines are numbered within it). */
export async function nextLinePosition(tx: Tx, tabId: string): Promise<number> {
  const [row] = await tx
    .select({ next: sql<number>`coalesce(max(${saleDraftLines.position}) + 1, 0)::int` })
    .from(saleDraftLines)
    .where(eq(saleDraftLines.draftId, tabId));
  return row?.next ?? 0;
}

/** Tells the branch's tills and waiters' devices a tab changed (the branch's change counter), in the change's transaction. */
export async function emitTabUpdated(tx: Tx, tab: { locationId: string }, now: Date): Promise<void> {
  await bumpBranchChanges(tx, tab.locationId, now);
}
