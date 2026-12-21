import { and, asc, desc, eq, gt, inArray, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { locations, productVariants, products, rstKitchenTickets, rstSoldOut } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { containsText } from "@/lib/access/pg-helpers";
import { canAccessLocation, scopeOf } from "@/lib/access/scope";
import { addDays, businessDay, dayStart, resolveTimeZone } from "@/lib/dates/business-time";
import { isValidId } from "@/lib/ids";
import { sellableAtConditions } from "@/lib/pos/list-products";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { bumpBranchChanges } from "./notify";
import { menuItemConditions } from "./sellable-items";
import type { TabActor } from "./restaurant-actor";
import { uniqueClashOf } from "./restaurant-actor";

/**
 * "Sold out" from the kitchen (W7.T2, D-411 (3); needs-server kds-sold-out): a temporary
 * availability override on an item at one branch, until the end of the branch's service day (its
 * time zone) or until an authorized person clears it. It never touches stock. While it holds, the
 * item is refused on new tabs and new tab lines at the branch (`assertNotSoldOut`, called from tab-lines.ts only); what
 * was already taken stays, and paying a tab is not a new order. A counter sale and a kiosk order are not refused yet: that
 * is the W5 card's (docs/port-v1.1/PLAN.md W5-T1), because a sale queued offline and replayed later needs a decision
 * (refuse it, or let it stand as an offline sale does). A till offline keeps the last state
 * it had: an offline sale already happened and stands; a tab write replayed later is refused and goes
 * to review, never dropped.
 *
 * Only the kitchen (`restaurant.kitchen`) or a manager (`restaurant.manage`) at the branch changes
 * it; who and when are kept on the row (`marked_by`/`marked_at`, `cleared_by`/`cleared_at`). A row
 * is closed, never deleted: by a person (`cleared_by`), or at `until` with no `cleared_by` when its
 * day ended. One open row per item at a branch (a partial unique index), so a row whose day ended is
 * closed before the item is marked again.
 *
 * Telling the screens: Posmic pushes a `catalog.changed` event from `markAt` and `clearSoldOut`. This app's screens poll
 * the branch's change counter (docs/port-v1.1/CONTEXT.md, D6): a new mark and a clear move it in their own transaction
 * (notify.ts); a mark that already stood, or a clear of one already cleared, changes nothing and moves nothing.
 */

export interface SoldOutView {
  id: string;
  locationId: string;
  productId: string;
  variantId: string | null;
  name: string;
  until: Date;
  ticketId: string | null;
  markedBy: string | null;
  markedAt: Date;
  clearedBy: string | null;
  clearedAt: Date | null;
}

type SoldOutRow = typeof rstSoldOut.$inferSelect;

const idOf = (value: unknown): string => String(value ?? "").trim().toLowerCase();

function viewOf(row: SoldOutRow): SoldOutView {
  return {
    id: row._id,
    locationId: row.locationId,
    productId: row.productId,
    variantId: row.variantId ?? null,
    name: row.name,
    until: row.until,
    ticketId: row.ticketId ?? null,
    markedBy: row.markedBy ?? null,
    markedAt: row.markedAt,
    clearedBy: row.clearedBy ?? null,
    clearedAt: row.clearedAt ?? null,
  };
}

function mayChange(actor: Pick<TabActor, "operator">): boolean {
  const { operator } = actor;
  return operator.isOwner || hasPermission(operator.permissions, "restaurant.kitchen") || hasPermission(operator.permissions, "restaurant.manage");
}

function mayRead(actor: Pick<TabActor, "operator">): boolean {
  // CG-08 (D-460): a counter cashier too (pos.access), as an Android till reads it from its sync.
  return mayChange(actor) || hasPermission(actor.operator.permissions, "restaurant.tables") || hasPermission(actor.operator.permissions, "pos.access");
}

function inScope(actor: Pick<TabActor, "operator">, locationId: string): boolean {
  const { operator } = actor;
  return canAccessLocation(scopeOf({ isOwner: operator.isOwner, locationIds: operator.locationIds, registerIds: operator.registerIds }), locationId);
}

/** When a mark made at `now` at the branch lapses: the start of the branch's next service day (its zone, else the business's). */
export async function soldOutUntil(locationId: string, now: Date, executor: Executor = db): Promise<Date> {
  const [branch] = await executor.select({ timezone: locations.timezone }).from(locations).where(eq(locations._id, locationId)).limit(1);
  const zone = resolveTimeZone(branch?.timezone || (await getSettingsLean()).general?.timezone);
  return dayStart(addDays(businessDay(now, zone), 1), zone);
}

/** Closes the item's open row at the branch whose day has ended (`cleared_at = until`, no `cleared_by`), so it can be marked again. */
async function closeLapsed(tx: Tx, item: { locationId: string; productId: string; variantId: string | null }, now: Date): Promise<void> {
  await tx
    .update(rstSoldOut)
    .set({ clearedAt: sql`${rstSoldOut.until}`, updatedAt: now })
    .where(
      and(
        eq(rstSoldOut.locationId, item.locationId),
        eq(rstSoldOut.productId, item.productId),
        sql`coalesce(${rstSoldOut.variantId}, '') = ${item.variantId ?? ""}`,
        isNull(rstSoldOut.clearedAt),
        lte(rstSoldOut.until, now),
      ),
    );
}

async function openRowOf(executor: Executor, item: { locationId: string; productId: string; variantId: string | null }): Promise<SoldOutRow | null> {
  const [row] = await executor
    .select()
    .from(rstSoldOut)
    .where(
      and(
        eq(rstSoldOut.locationId, item.locationId),
        eq(rstSoldOut.productId, item.productId),
        sql`coalesce(${rstSoldOut.variantId}, '') = ${item.variantId ?? ""}`,
        isNull(rstSoldOut.clearedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Marks an item sold out at a kitchen ticket's branch until its service day ends. The item need not
 * be on the ticket (the board's sheet lists the whole menu); the ticket names the branch and is kept
 * as where it was marked. An item already sold out answers its record (`created: false`).
 */
export async function markSoldOut(
  actor: Pick<TabActor, "operator">,
  ticketId: string,
  input: { productId: unknown; variantId?: unknown },
  options: { now?: Date } = {},
): Promise<{ soldOut: SoldOutView; created: boolean }> {
  if (!mayChange(actor)) throw new AuthorizationError("Only the kitchen or a manager can mark an item sold out");
  const id = idOf(ticketId);
  const [ticket] = isValidId(id) ? await db.select({ id: rstKitchenTickets._id, locationId: rstKitchenTickets.locationId }).from(rstKitchenTickets).where(eq(rstKitchenTickets._id, id)).limit(1) : [];
  if (!ticket || !inScope(actor, ticket.locationId)) throw new NotFoundError("Kitchen ticket");
  return markAt(actor, { locationId: ticket.locationId, ticketId: ticket.id }, input, options);
}

/**
 * CG-08 (D-460): marks an item sold out at a branch from the back office (Restaurant → Menu availability), with no
 * ticket; otherwise as `markSoldOut`.
 */
export async function markSoldOutAt(
  actor: Pick<TabActor, "operator">,
  input: { locationId: unknown; productId: unknown; variantId?: unknown },
  options: { now?: Date } = {},
): Promise<{ soldOut: SoldOutView; created: boolean }> {
  if (!mayChange(actor)) throw new AuthorizationError("Only the kitchen or a manager can mark an item sold out");
  const locationId = idOf(input.locationId);
  if (!isValidId(locationId) || !inScope(actor, locationId)) throw new AuthorizationError("You do not work at this branch");
  const [branch] = await db.select({ id: locations._id }).from(locations).where(eq(locations._id, locationId)).limit(1);
  if (!branch) throw new NotFoundError("Branch");
  return markAt(actor, { locationId, ticketId: null }, input, options);
}

async function markAt(
  actor: Pick<TabActor, "operator">,
  place: { locationId: string; ticketId: string | null },
  input: { productId: unknown; variantId?: unknown },
  options: { now?: Date },
): Promise<{ soldOut: SoldOutView; created: boolean }> {
  const ticket = { id: place.ticketId, locationId: place.locationId };
  const productId = idOf(input.productId);
  const variantId = input.variantId == null || input.variantId === "" ? null : idOf(input.variantId);
  if (!isValidId(productId)) throw new ValidationError({ productId: ["Choose an item"] });
  if (variantId !== null && !isValidId(variantId)) throw new ValidationError({ variantId: ["Invalid value for variantId"] });
  const [product] = await db.select({ name: products.name }).from(products).where(eq(products._id, productId)).limit(1);
  if (!product) throw new NotFoundError("Product");
  let name = product.name;
  if (variantId) {
    const [variant] = await db
      .select({ name: productVariants.name })
      .from(productVariants)
      .where(and(eq(productVariants._id, variantId), eq(productVariants.productId, productId)))
      .limit(1);
    if (!variant) throw new NotFoundError("Variant");
    name = `${product.name} · ${variant.name}`;
  }
  const now = options.now ?? new Date();
  const until = await soldOutUntil(ticket.locationId, now);
  const item = { locationId: ticket.locationId, productId, variantId };
  try {
    return await withTransaction("restaurant.soldOut.mark", async (tx) => {
      await closeLapsed(tx, item, now);
      const open = await openRowOf(tx, item);
      if (open) return { soldOut: viewOf(open), created: false };
      const [row] = await tx
        .insert(rstSoldOut)
        .values({ ...item, name, until, ticketId: ticket.id, markedBy: actor.operator.id, markedAt: now })
        .returning();
      await bumpBranchChanges(tx, item.locationId, now);
      return { soldOut: viewOf(row!), created: true };
    });
  } catch (error) {
    // Two boards marked it at once: the other's mark stands.
    if (uniqueClashOf(error) !== "rst_sold_out_open_key") throw error;
    const open = await openRowOf(db, item);
    if (!open) throw error;
    return { soldOut: viewOf(open), created: false };
  }
}

/**
 * Puts an item on sale again: the row is closed with who and when. One already closed is answered as
 * it is; one whose day has ended is closed at its `until`, as the day closed it.
 */
export async function clearSoldOut(actor: Pick<TabActor, "operator">, soldOutId: string, options: { now?: Date } = {}): Promise<SoldOutView> {
  if (!mayChange(actor)) throw new AuthorizationError("Only the kitchen or a manager can put an item on sale again");
  const id = idOf(soldOutId);
  const [row] = isValidId(id) ? await db.select().from(rstSoldOut).where(eq(rstSoldOut._id, id)).limit(1) : [];
  if (!row || !inScope(actor, row.locationId)) throw new NotFoundError("Sold out item");
  if (row.clearedAt) return viewOf(row);
  const now = options.now ?? new Date();
  const lapsed = row.until.getTime() <= now.getTime();
  return withTransaction("restaurant.soldOut.clear", async (tx) => {
    const [cleared] = await tx
      .update(rstSoldOut)
      .set(lapsed ? { clearedAt: row.until, updatedAt: now } : { clearedAt: now, clearedBy: actor.operator.id, updatedAt: now })
      .where(and(eq(rstSoldOut._id, row._id), isNull(rstSoldOut.clearedAt)))
      .returning();
    if (!cleared) {
      const [current] = await tx.select().from(rstSoldOut).where(eq(rstSoldOut._id, row._id)).limit(1);
      return viewOf(current!);
    }
    await bumpBranchChanges(tx, cleared.locationId, now);
    return viewOf(cleared);
  });
}

/** Where a page of sold-out items ends: the last one's marking time (PostgreSQL's text) and id. */
export interface SoldOutKey {
  t: string;
  id: string;
}

/** A branch's items sold out now (open and within their day), oldest mark first, one keyset page at a time. */
export async function listSoldOutPage(
  actor: Pick<TabActor, "operator">,
  query: { locationId: string; limit?: number; after?: SoldOutKey | null },
  options: { now?: Date } = {},
): Promise<{ items: SoldOutView[]; next: SoldOutKey | null }> {
  if (!mayRead(actor)) throw new AuthorizationError("You cannot see the kitchen's sold-out items");
  const locationId = idOf(query.locationId);
  if (!isValidId(locationId) || !inScope(actor, locationId)) throw new AuthorizationError("You do not work at this branch");
  const limit = Math.min(Math.max(1, query.limit ?? 100), 200);
  const now = options.now ?? new Date();
  const after = query.after ? sql`${query.after.t}::timestamptz` : null;
  const rows = await db
    .select({ row: rstSoldOut, cursorT: sql<string>`${rstSoldOut.markedAt}::text` })
    .from(rstSoldOut)
    .where(
      and(
        eq(rstSoldOut.locationId, locationId),
        isNull(rstSoldOut.clearedAt),
        gt(rstSoldOut.until, now),
        after && query.after ? or(gt(rstSoldOut.markedAt, after), and(eq(rstSoldOut.markedAt, after), gt(rstSoldOut._id, query.after.id))) : undefined,
      ),
    )
    .orderBy(asc(rstSoldOut.markedAt), asc(rstSoldOut._id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: page.map(({ row }) => viewOf(row)), next: rows.length > limit && last ? { t: last.cursorT, id: last.row._id } : null };
}

/**
 * The items of a new order sold out at the branch now: an item matches a mark on its product as a
 * whole or on its own variant.
 */
export async function soldOutAmong(
  locationId: string,
  items: ReadonlyArray<{ productId: string; variantId?: string | null }>,
  options: { now?: Date; executor?: Executor } = {},
): Promise<Array<{ productId: string; variantId: string | null; name: string }>> {
  const productIds = [...new Set(items.map((item) => item.productId).filter(isValidId))];
  if (productIds.length === 0 || !isValidId(locationId)) return [];
  const now = options.now ?? new Date();
  const marks = await (options.executor ?? db)
    .select({ productId: rstSoldOut.productId, variantId: rstSoldOut.variantId, name: rstSoldOut.name })
    .from(rstSoldOut)
    .where(and(eq(rstSoldOut.locationId, locationId), inArray(rstSoldOut.productId, productIds), isNull(rstSoldOut.clearedAt), gt(rstSoldOut.until, now)));
  if (marks.length === 0) return [];
  const hits = new Map<string, { productId: string; variantId: string | null; name: string }>();
  for (const item of items) {
    const mark = marks.find((candidate) => candidate.productId === item.productId && (candidate.variantId == null || candidate.variantId === (item.variantId ?? null)));
    if (mark) hits.set(`${mark.productId}:${mark.variantId ?? ""}`, { productId: mark.productId, variantId: mark.variantId ?? null, name: mark.name });
  }
  return [...hits.values()];
}

/** The most marks one branch's list is read to: far more than a kitchen marks in a day (one open mark per item). */
const BRANCH_MARKS_MAX = 1000;

/**
 * Every mark standing at a branch now, newest first: the whole list, for a reader that checks a whole catalogue against it
 * in memory (the kiosk's, through `soldOutIndex`) instead of asking by every item id. A mark names an item as a whole
 * (`variantId` null) or one of its variants.
 */
export async function soldOutMarksAt(locationId: string, options: { now?: Date; executor?: Executor } = {}): Promise<Array<{ productId: string; variantId: string | null; name: string }>> {
  if (!isValidId(locationId)) return [];
  const marks = await (options.executor ?? db)
    .select({ productId: rstSoldOut.productId, variantId: rstSoldOut.variantId, name: rstSoldOut.name })
    .from(rstSoldOut)
    .where(and(eq(rstSoldOut.locationId, locationId), isNull(rstSoldOut.clearedAt), gt(rstSoldOut.until, options.now ?? new Date())))
    .orderBy(desc(rstSoldOut.markedAt))
    .limit(BRANCH_MARKS_MAX);
  return marks.map((mark) => ({ productId: mark.productId, variantId: mark.variantId ?? null, name: mark.name }));
}

/** Refuses a new order of an item sold out at the branch (409, `details.soldOut` naming them). */
export async function assertNotSoldOut(
  locationId: string,
  items: ReadonlyArray<{ productId: string; variantId?: string | null }>,
  options: { now?: Date; executor?: Executor } = {},
): Promise<void> {
  const hits = await soldOutAmong(locationId, items, options);
  if (hits.length === 0) return;
  throw new ConflictError(`${hits.map((hit) => hit.name).join(", ")} ${hits.length === 1 ? "is" : "are"} sold out today`, { soldOut: hits });
}

/** An item the sold-out list can mark: a product on sale, by its name. */
export interface SoldOutCandidate {
  id: string;
  name: string;
}

/**
 * The items Restaurant → Menu availability offers to mark sold out: the products the branch's till sells (the till's own
 * conditions: active, no gift card while gift cards are off, only what the branch sells) whose name holds `search`, by
 * name, a page of at most 50 (20 by default). Those already sold out at the branch are left out. Posmic's page reads the
 * catalogue's list (`products.view`), which a cook does not hold; this is the sold-out list's own reading, for whoever may
 * change it (`restaurant.kitchen`, `restaurant.manage`), at a branch they work at.
 */
export async function searchSoldOutCandidates(
  actor: Pick<TabActor, "operator">,
  query: { locationId: string; search?: string; limit?: number },
  options: { now?: Date } = {},
): Promise<SoldOutCandidate[]> {
  if (!mayChange(actor)) throw new AuthorizationError("Only the kitchen or a manager can mark an item sold out");
  const locationId = idOf(query.locationId);
  if (!isValidId(locationId) || !inScope(actor, locationId)) throw new AuthorizationError("You do not work at this branch");
  const limit = Math.min(Math.max(1, query.limit ?? 20), 50);
  const now = options.now ?? new Date();
  const search = (query.search ?? "").trim();
  const standing = db
    .select({ productId: rstSoldOut.productId })
    .from(rstSoldOut)
    .where(and(eq(rstSoldOut.locationId, locationId), isNull(rstSoldOut.variantId), isNull(rstSoldOut.clearedAt), gt(rstSoldOut.until, now)));
  const rows = await db
    .select({ id: products._id, name: products.name })
    .from(products)
    .where(and(...(await sellableAtConditions(locationId)), ...menuItemConditions({ giftCards: true }), notInArray(products._id, standing), search ? containsText(products.name, search) : undefined))
    .orderBy(asc(products.name), asc(products._id))
    .limit(limit);
  return rows;
}
