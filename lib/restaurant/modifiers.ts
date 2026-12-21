import { and, asc, eq, gt, ilike, inArray, ne, or, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { categories, products, rstModifierGroups, rstModifierOptions, rstProductModifierGroups } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { spansEveryBranch } from "@/lib/access/scope";
import { audit, auditCreate, auditUpdate } from "@/lib/audit";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { RESTAURANT_LIMITS } from "./restaurant-values";
import { uniqueClashOf, type RestaurantActor } from "./restaurant-actor";
import { RESTAURANT_AUDIT } from "./restaurant-audit";
import { menuItemConditions } from "./sellable-items";

/**
 * Modifier groups and their options (RST1, D-325): the choices a product offers with it ("Spice
 * level": mild, medium, hot; "Add-ons": extra cheese +50). A group says how few and how many options
 * a line takes (at least one makes it required). An option changes a unit's price by its delta.
 * Options and groups are switched off, never deleted: a sale already sold keeps its options' names
 * and prices as sold (RST2). A group may name one usual option (`isDefault`, W4.T3), which the till
 * adds with one tap: at most one a group, always one that is switched on.
 */

export interface ModifierOptionView {
  id: string;
  name: string;
  priceDelta: number;
  position: number;
  isActive: boolean;
  /** The group's usual option, which one tap adds; at most one per group. */
  isDefault: boolean;
}

export interface ModifierGroupView {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number | null;
  position: number;
  isActive: boolean;
  options: ModifierOptionView[];
}

type GroupRow = typeof rstModifierGroups.$inferSelect;
type OptionRow = typeof rstModifierOptions.$inferSelect;

const optionView = (row: OptionRow): ModifierOptionView => ({ id: row._id, name: row.name, priceDelta: row.priceDelta, position: row.position, isActive: row.isActive, isDefault: row.isDefault });

const groupView = (row: GroupRow, options: readonly OptionRow[]): ModifierGroupView => ({
  id: row._id,
  name: row.name,
  minSelect: row.minSelect,
  maxSelect: row.maxSelect,
  position: row.position,
  isActive: row.isActive,
  options: options
    .filter((option) => option.groupId === row._id)
    .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
    .map(optionView),
});

async function withOptions(executor: Executor, groups: readonly GroupRow[]): Promise<ModifierGroupView[]> {
  if (groups.length === 0) return [];
  const options = await executor.select().from(rstModifierOptions).where(inArray(rstModifierOptions.groupId, groups.map((group) => group._id)));
  return groups.map((group) => groupView(group, options));
}

/** Where a page of groups ended: the next page starts after it. */
export interface ModifierGroupKey {
  position: number;
  id: string;
}

export async function listModifierGroupsPage(query: { limit: number; after?: ModifierGroupKey | null; search?: string | null; active?: boolean | null }): Promise<{ groups: ModifierGroupView[]; next: ModifierGroupKey | null }> {
  const conditions = [];
  if (query.active !== null && query.active !== undefined) conditions.push(eq(rstModifierGroups.isActive, query.active));
  const search = query.search?.trim();
  if (search) conditions.push(ilike(rstModifierGroups.name, `%${search.replace(/[\\%_]/g, (char) => `\\${char}`)}%`));
  if (query.after) {
    conditions.push(or(gt(rstModifierGroups.position, query.after.position), and(eq(rstModifierGroups.position, query.after.position), gt(rstModifierGroups._id, query.after.id))));
  }
  const rows = await db
    .select()
    .from(rstModifierGroups)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(asc(rstModifierGroups.position), asc(rstModifierGroups._id))
    .limit(query.limit + 1);
  const page = rows.slice(0, query.limit);
  const last = page[page.length - 1];
  return { groups: await withOptions(db, page), next: rows.length > query.limit && last ? { position: last.position, id: last._id } : null };
}

export async function getModifierGroup(id: string, executor: Executor = db): Promise<ModifierGroupView> {
  const [group] = await executor.select().from(rstModifierGroups).where(eq(rstModifierGroups._id, id)).limit(1);
  if (!group) throw new NotFoundError("Modifier group");
  return (await withOptions(executor, [group]))[0]!;
}

// ---------------------------------------------------------------------------------------------
// Writing a group with its options

export interface ModifierOptionInput {
  /** An option the group has: changed in place; without one, a new option. */
  id?: string | null;
  name: string;
  priceDelta?: number;
  isActive?: boolean;
  /**
   * The group's usual option; at most one option of the input says true. Left out on an option the
   * group has, its standing is kept unless another option is made the usual one.
   */
  isDefault?: boolean;
}

export interface ModifierGroupInput {
  name: string;
  minSelect?: number;
  maxSelect?: number | null;
  position?: number;
  isActive?: boolean;
  /** The group's options in order. On a change, an option the group has that is left out is switched off. */
  options: readonly ModifierOptionInput[];
}

interface CheckedOption {
  id: string | null;
  name: string;
  priceDelta: number;
  isActive: boolean;
  /** As asked: true, false, or null when left out. */
  isDefault: boolean | null;
}

interface CheckedGroup {
  name: string;
  minSelect: number;
  maxSelect: number | null;
  options: CheckedOption[];
}

function textOf(value: unknown, max: number, field: string, what: string): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw new ValidationError({ [field]: [`Give the ${what} a name`] });
  if (name.length > max) throw new ValidationError({ [field]: [`The ${what}'s name is at most ${max} characters`] });
  return name;
}

/** The group as asked, checked; the currency rounds each price change to what can be charged. */
function checkGroup(input: ModifierGroupInput, currency: string): CheckedGroup {
  const name = textOf(input.name, RESTAURANT_LIMITS.groupName, "name", "group");
  const { select, optionsPerGroup, priceDelta } = RESTAURANT_LIMITS;
  const minSelect = input.minSelect ?? 0;
  if (!Number.isInteger(minSelect) || minSelect < 0 || minSelect > select) throw new ValidationError({ minSelect: [`At least 0 to ${select} choices`] });
  const maxSelect = input.maxSelect ?? null;
  if (maxSelect !== null && (!Number.isInteger(maxSelect) || maxSelect < 1 || maxSelect > select || maxSelect < minSelect)) {
    throw new ValidationError({ maxSelect: [`At most 1 to ${select} choices, and no fewer than the least`] });
  }
  if (!Array.isArray(input.options) || input.options.length === 0) throw new ValidationError({ options: ["A group offers at least one option"] });
  if (input.options.length > optionsPerGroup) throw new ValidationError({ options: [`A group offers at most ${optionsPerGroup} options`] });
  const seen = new Set<string>();
  const options = input.options.map((option, index) => {
    const optionName = textOf(option.name, RESTAURANT_LIMITS.optionName, `options.${index}.name`, "option");
    if (seen.has(optionName.toLowerCase())) throw new ValidationError({ [`options.${index}.name`]: ["Two options have this name"] });
    seen.add(optionName.toLowerCase());
    const delta = option.priceDelta ?? 0;
    if (typeof delta !== "number" || !Number.isFinite(delta) || Math.abs(delta) > priceDelta) throw new ValidationError({ [`options.${index}.priceDelta`]: ["Enter the price change as an amount"] });
    const isActive = option.isActive !== false;
    const isDefault = typeof option.isDefault === "boolean" ? option.isDefault : null;
    if (isDefault && !isActive) throw new ValidationError({ [`options.${index}.isDefault`]: ["The usual option must be switched on"] });
    return { id: option.id ?? null, name: optionName, priceDelta: quantizeToCurrency(delta, currency), isActive, isDefault };
  });
  if (options.filter((option) => option.isDefault === true).length > 1) throw new ValidationError({ options: ["A group has at most one usual option"] });
  const offered = options.filter((option) => option.isActive).length;
  if (minSelect > offered) throw new ValidationError({ minSelect: ["The group asks for more choices than it offers"] });
  return { name, minSelect, maxSelect, options };
}

/** The business's currency, as a sale prices in it. */
async function businessCurrency(): Promise<string> {
  return (await getSettingsLean()).general?.defaultCurrency || "USD";
}

function refuseClash(error: unknown): never {
  const clash = uniqueClashOf(error);
  if (clash === "rst_modifier_groups_name_key") throw new ValidationError({ name: ["A modifier group of this name exists already"] });
  if (clash === "rst_modifier_options_group_name_key") throw new ValidationError({ options: ["Two options have this name"] });
  if (clash === "rst_modifier_options_group_default_key") throw new ValidationError({ options: ["A group has at most one usual option"] });
  throw error;
}

/**
 * Modifier groups, their options and the items that offer them are the business's, at every branch: as the business's
 * settings (lib/access/scope.ts `mayChangeBusinessSettings`), only an account that works at every branch changes them
 * (403); one limited to some branches reads them. The right (`restaurant.manage`) is the route's.
 */
function assertMayChangeModifiers(actor: RestaurantActor): void {
  if (!spansEveryBranch(actor.scope)) throw new AuthorizationError("An account limited to some branches cannot change modifier groups: they apply at every branch");
}

export async function createModifierGroup(actor: RestaurantActor, input: ModifierGroupInput): Promise<ModifierGroupView> {
  assertMayChangeModifiers(actor);
  const checked = checkGroup(input, await businessCurrency());
  if (checked.options.some((option) => option.id)) throw new ValidationError({ options: ["A new group's options are new too"] });
  const view = await withTransaction("restaurant.modifierGroups.create", async (tx) => {
    const [{ count }] = (await tx.select({ count: sql<number>`count(*)::int` }).from(rstModifierGroups)) as [{ count: number }];
    const [group] = await tx
      .insert(rstModifierGroups)
      .values({ name: checked.name, minSelect: checked.minSelect, maxSelect: checked.maxSelect, position: input.position ?? count, isActive: input.isActive !== false })
      .returning();
    await tx.insert(rstModifierOptions).values(checked.options.map((option, position) => ({ groupId: group!._id, name: option.name, priceDelta: option.priceDelta, position, isActive: option.isActive, isDefault: option.isDefault === true })));
    return getModifierGroup(group!._id, tx);
  }).catch(refuseClash);
  await auditCreate(actor.audit, RESTAURANT_AUDIT.modifierGroup, view.id, { name: view.name, options: view.options.map((option) => `${option.name} ${option.priceDelta}`) }, view.name);
  return view;
}

export async function updateModifierGroup(actor: RestaurantActor, id: string, input: ModifierGroupInput): Promise<ModifierGroupView> {
  assertMayChangeModifiers(actor);
  const checked = checkGroup(input, await businessCurrency());
  const { before, after } = await withTransaction("restaurant.modifierGroups.update", async (tx) => {
    const [group] = await tx.select().from(rstModifierGroups).where(eq(rstModifierGroups._id, id)).limit(1).for("update");
    if (!group) throw new NotFoundError("Modifier group");
    const before = await getModifierGroup(id, tx);
    const known = new Set(before.options.map((option) => option.id));
    const stray = checked.options.find((option) => option.id && !known.has(option.id));
    if (stray) throw new ValidationError({ options: ["An option named is not this group's"] });
    await tx
      .update(rstModifierGroups)
      .set({ name: checked.name, minSelect: checked.minSelect, maxSelect: checked.maxSelect, ...(input.position !== undefined ? { position: input.position } : {}), ...(input.isActive !== undefined ? { isActive: input.isActive } : {}) })
      .where(eq(rstModifierGroups._id, id));
    const usual = usualOptionAt(checked.options, before.options.find((option) => option.isDefault)?.id ?? null);
    // Names move between options and the usual one may move: free every name and clear the usual
    // option first, so a swap is no clash on the way (an index keeps one usual option a group).
    await tx.update(rstModifierOptions).set({ name: sql`'~' || ${rstModifierOptions._id}`, isDefault: false }).where(eq(rstModifierOptions.groupId, id));
    const kept = new Set<string>();
    for (const [position, option] of checked.options.entries()) {
      const isDefault = position === usual;
      if (option.id) {
        kept.add(option.id);
        await tx.update(rstModifierOptions).set({ name: option.name, priceDelta: option.priceDelta, position, isActive: option.isActive, isDefault }).where(eq(rstModifierOptions._id, option.id));
      } else {
        await tx.insert(rstModifierOptions).values({ groupId: id, name: option.name, priceDelta: option.priceDelta, position, isActive: option.isActive, isDefault });
      }
    }
    // An option left out is switched off, its name given back, after the ones asked for.
    const dropped = before.options.filter((option) => !kept.has(option.id));
    for (const [index, option] of dropped.entries()) {
      const free = checked.options.some((asked) => asked.name.toLowerCase() === option.name.toLowerCase()) ? `${option.name.slice(0, RESTAURANT_LIMITS.optionName - 9)} (${option.id.slice(-6)})` : option.name;
      await tx.update(rstModifierOptions).set({ name: free, isActive: false, position: checked.options.length + index }).where(eq(rstModifierOptions._id, option.id));
    }
    return { before, after: await getModifierGroup(id, tx) };
  }).catch(refuseClash);
  const facts = (view: ModifierGroupView) => ({
    name: view.name,
    minSelect: view.minSelect,
    maxSelect: view.maxSelect,
    isActive: view.isActive,
    options: view.options.filter((option) => option.isActive).map((option) => `${option.name} ${option.priceDelta}`),
    usual: view.options.find((option) => option.isDefault)?.name ?? null,
  });
  await auditUpdate(actor.audit, RESTAURANT_AUDIT.modifierGroup, id, facts(before), facts(after), after.name);
  return after;
}

/**
 * Where the usual option sits among the options asked: the one that says so; otherwise the group's
 * current usual option while it is kept, switched on and not unmarked; otherwise none (-1).
 */
function usualOptionAt(options: readonly CheckedOption[], current: string | null): number {
  const asked = options.findIndex((option) => option.isDefault === true);
  if (asked >= 0) return asked;
  if (!current) return -1;
  return options.findIndex((option) => option.id === current && option.isActive && option.isDefault !== false);
}

// ---------------------------------------------------------------------------------------------
// The groups a product offers

/** A product's groups in the order the till asks them, switched-off groups left out. */
export async function readProductModifierGroups(productId: string, executor: Executor = db): Promise<ModifierGroupView[]> {
  return (await modifierGroupsOfProducts([productId], executor)).get(productId) ?? [];
}

/** Every product's active groups, in order, for the till's snapshot and the sale's pricing. */
export async function modifierGroupsOfProducts(productIds: readonly string[], executor: Executor = db): Promise<Map<string, ModifierGroupView[]>> {
  const out = new Map<string, ModifierGroupView[]>();
  if (productIds.length === 0) return out;
  const links = await executor
    .select({ productId: rstProductModifierGroups.productId, group: rstModifierGroups })
    .from(rstProductModifierGroups)
    .innerJoin(rstModifierGroups, eq(rstModifierGroups._id, rstProductModifierGroups.groupId))
    .where(and(inArray(rstProductModifierGroups.productId, [...new Set(productIds)]), eq(rstModifierGroups.isActive, true)))
    .orderBy(asc(rstProductModifierGroups.position), asc(rstModifierGroups.position));
  const groups = await withOptions(executor, [...new Map(links.map((link) => [link.group._id, link.group])).values()]);
  const byId = new Map(groups.map((group) => [group.id, { ...group, options: group.options.filter((option) => option.isActive) }]));
  for (const link of links) {
    const group = byId.get(link.group._id);
    if (group) out.set(link.productId, [...(out.get(link.productId) ?? []), group]);
  }
  return out;
}

/** The groups a product offers, replaced in the order given. A gift card offers none. */
export async function setProductModifierGroups(actor: RestaurantActor, productId: string, groupIds: readonly string[]): Promise<ModifierGroupView[]> {
  assertMayChangeModifiers(actor);
  if (groupIds.length > RESTAURANT_LIMITS.groupsPerProduct) throw new ValidationError({ groupIds: [`A product offers at most ${RESTAURANT_LIMITS.groupsPerProduct} groups`] });
  if (new Set(groupIds).size !== groupIds.length) throw new ValidationError({ groupIds: ["A group is named twice"] });
  const { before, after, name } = await withTransaction("restaurant.productModifiers.set", async (tx) => {
    const [product] = await tx.select({ id: products._id, name: products.name, kind: products.kind }).from(products).where(eq(products._id, productId)).limit(1).for("update");
    if (!product) throw new NotFoundError("Product");
    if (product.kind === "gift_card" && groupIds.length) throw new ValidationError({ groupIds: ["A gift card is sold at its value, with no modifiers"] });
    if (groupIds.length) {
      const found = await tx.select({ id: rstModifierGroups._id }).from(rstModifierGroups).where(and(inArray(rstModifierGroups._id, [...groupIds]), eq(rstModifierGroups.isActive, true)));
      if (found.length !== groupIds.length) throw new ValidationError({ groupIds: ["A group named does not exist or is switched off"] });
    }
    const before = (await tx.select({ id: rstProductModifierGroups.groupId }).from(rstProductModifierGroups).where(eq(rstProductModifierGroups.productId, productId)).orderBy(asc(rstProductModifierGroups.position))).map((row) => row.id);
    await tx.delete(rstProductModifierGroups).where(eq(rstProductModifierGroups.productId, productId));
    if (groupIds.length) await tx.insert(rstProductModifierGroups).values(groupIds.map((groupId, position) => ({ productId, groupId, position })));
    return { before, after: await readProductModifierGroups(productId, tx), name: product.name };
  });
  await auditUpdate(actor.audit, "product", productId, { modifierGroups: before }, { modifierGroups: after.map((group) => group.id) }, name);
  return after;
}

// ---------------------------------------------------------------------------------------------
// RST13 (RG-08, D-371): how many items offer a group, and a group put on (or taken off) many at once

/** Items that offer each group: a product archived no longer counts. Groups no item offers are 0. */
export async function productCountsOfGroups(groupIds: readonly string[], executor: Executor = db): Promise<Map<string, number>> {
  const out = new Map<string, number>(groupIds.map((id) => [id, 0]));
  if (groupIds.length === 0) return out;
  const rows = await executor
    .select({ groupId: rstProductModifierGroups.groupId, count: sql<number>`count(*)::int` })
    .from(rstProductModifierGroups)
    .innerJoin(products, eq(products._id, rstProductModifierGroups.productId))
    .where(and(inArray(rstProductModifierGroups.groupId, [...new Set(groupIds)]), ne(products.status, "archived")))
    .groupBy(rstProductModifierGroups.groupId);
  for (const row of rows) out.set(row.groupId, row.count);
  return out;
}

export interface ModifierGroupListItem extends ModifierGroupView {
  /** The items (not archived) that offer the group. */
  productCount: number;
}

/** A page of groups, each with the number of items that offer it (the Modifiers page). */
export async function listModifierGroupsWithCounts(query: Parameters<typeof listModifierGroupsPage>[0]): Promise<{ groups: ModifierGroupListItem[]; next: ModifierGroupKey | null }> {
  const page = await listModifierGroupsPage(query);
  const counts = await productCountsOfGroups(page.groups.map((group) => group.id));
  return { groups: page.groups.map((group) => ({ ...group, productCount: counts.get(group.id) ?? 0 })), next: page.next };
}

export const MODIFIER_BULK_ACTIONS = ["attach", "detach"] as const;
export type ModifierBulkAction = (typeof MODIFIER_BULK_ACTIONS)[number];

export interface ModifierGroupProductsInput {
  action: ModifierBulkAction;
  /** The items, by id; or */
  productIds?: readonly string[] | null;
  /** every item of a category (and of the categories under it). */
  categoryId?: string | null;
}

/** Why an item was left as it was on an attach. */
export type ModifierBulkSkip = "gift_card" | "full";

export interface ModifierGroupProductsResult {
  groupId: string;
  action: ModifierBulkAction;
  /** Items that now offer the group (attach) or no longer do (detach). */
  changed: number;
  /** Items that already did (attach) or never did (detach). */
  unchanged: number;
  skipped: { productId: string; name: string; reason: ModifierBulkSkip }[];
  /** The group's count of items afterwards. */
  productCount: number;
}

/** A category and every category under it, from the business's tree. */
async function categoryAndBelow(executor: Executor, categoryId: string): Promise<string[]> {
  const rows = await executor.select({ id: categories._id, parentId: categories.parentId }).from(categories);
  if (!rows.some((row) => row.id === categoryId)) throw new NotFoundError("Category");
  const children = new Map<string, string[]>();
  for (const row of rows) if (row.parentId) children.set(row.parentId, [...(children.get(row.parentId) ?? []), row.id]);
  const out: string[] = [];
  const queue = [categoryId];
  const seen = new Set<string>();
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    queue.push(...(children.get(id) ?? []));
  }
  return out;
}

/**
 * Puts a group on many items at once, or takes it off (RG-08): the items named, or every item of a
 * category and the categories under it (archived items left out). On an attach the group goes last
 * in each item's order; a gift card, and an item that offers as many groups as it may, are skipped
 * and named. Repeating the same call changes nothing more. One row in the Activity log, on the group.
 */
export async function setModifierGroupProducts(actor: RestaurantActor, groupId: string, input: ModifierGroupProductsInput): Promise<ModifierGroupProductsResult> {
  assertMayChangeModifiers(actor);
  const action = input.action;
  if (!(MODIFIER_BULK_ACTIONS as readonly string[]).includes(action)) throw new ValidationError({ action: ["Attach or detach"] });
  const named = input.productIds ? [...new Set(input.productIds)] : null;
  const categoryId = input.categoryId ?? null;
  if ((named === null) === (categoryId === null)) throw new ValidationError({ productIds: ["Name the items or a category, not both"] });
  if (named && named.length === 0) throw new ValidationError({ productIds: ["Name at least one item"] });
  if (named && named.length > RESTAURANT_LIMITS.bulkProducts) throw new ValidationError({ productIds: [`At most ${RESTAURANT_LIMITS.bulkProducts} items at once`] });

  const result = await withTransaction("restaurant.modifierGroups.products", async (tx) => {
    const [group] = await tx.select().from(rstModifierGroups).where(eq(rstModifierGroups._id, groupId)).limit(1);
    if (!group) throw new NotFoundError("Modifier group");
    if (action === "attach" && !group.isActive) throw new ValidationError({ groupId: ["The group is switched off"] });

    const where = named
      ? inArray(products._id, named)
      : and(inArray(products.categoryId, await categoryAndBelow(tx, categoryId!)), ne(products.status, "archived"));
    const items = await tx
      .select({ id: products._id, name: products.name, kind: products.kind })
      .from(products)
      .where(where)
      .orderBy(asc(products._id))
      .limit(RESTAURANT_LIMITS.bulkProducts + 1)
      .for("update");
    if (named && items.length !== named.length) throw new ValidationError({ productIds: ["An item named does not exist"] });
    if (items.length > RESTAURANT_LIMITS.bulkProducts) throw new ValidationError({ categoryId: [`The category has more than ${RESTAURANT_LIMITS.bulkProducts} items: pick them by hand`] });
    const ids = items.map((item) => item.id);

    const links = ids.length
      ? await tx.select({ productId: rstProductModifierGroups.productId, groupId: rstProductModifierGroups.groupId, position: rstProductModifierGroups.position }).from(rstProductModifierGroups).where(inArray(rstProductModifierGroups.productId, ids))
      : [];
    const offering = new Set(links.filter((link) => link.groupId === groupId).map((link) => link.productId));
    const skipped: ModifierGroupProductsResult["skipped"] = [];
    let changed = 0;
    if (action === "attach") {
      const rows: (typeof rstProductModifierGroups.$inferInsert)[] = [];
      for (const item of items) {
        if (offering.has(item.id)) continue;
        if (item.kind === "gift_card") {
          skipped.push({ productId: item.id, name: item.name, reason: "gift_card" });
          continue;
        }
        const own = links.filter((link) => link.productId === item.id);
        if (own.length >= RESTAURANT_LIMITS.groupsPerProduct) {
          skipped.push({ productId: item.id, name: item.name, reason: "full" });
          continue;
        }
        rows.push({ productId: item.id, groupId, position: own.reduce((most, link) => Math.max(most, link.position + 1), 0) });
      }
      if (rows.length) {
        const inserted = await tx
          .insert(rstProductModifierGroups)
          .values(rows)
          .onConflictDoNothing({ target: [rstProductModifierGroups.productId, rstProductModifierGroups.groupId] })
          .returning({ productId: rstProductModifierGroups.productId });
        changed = inserted.length;
      }
    } else if (offering.size) {
      const removed = await tx
        .delete(rstProductModifierGroups)
        .where(and(eq(rstProductModifierGroups.groupId, groupId), inArray(rstProductModifierGroups.productId, [...offering])))
        .returning({ productId: rstProductModifierGroups.productId });
      changed = removed.length;
    }
    const productCount = (await productCountsOfGroups([groupId], tx)).get(groupId) ?? 0;
    return { groupId, action, changed, unchanged: items.length - changed - skipped.length, skipped, productCount, groupName: group.name };
  });

  const { groupName, ...out } = result;
  if (out.changed > 0) {
    await audit(actor.audit, {
      action: "UPDATE",
      resource: RESTAURANT_AUDIT.modifierGroup,
      resourceId: groupId,
      resourceName: groupName,
      changes: {
        after: { action, changed: out.changed, ...(categoryId ? { categoryId } : { productIds: named }), productCount: out.productCount },
        summary: `${action === "attach" ? "Added" : "Removed"} modifier group ${groupName} ${action === "attach" ? "to" : "from"} ${out.changed} item${out.changed === 1 ? "" : "s"}`,
      },
    });
  }
  return out;
}

export interface ModifierGroupCandidate {
  id: string;
  name: string;
  categoryId: string | null;
  /** The item offers the group now. */
  offered: boolean;
}

/**
 * The items the "Add to items" dialog lists for a group (RG-08): not archived, not a gift card, by
 * name, of one category (and those under it) or all, matching a search; each says whether it
 * offers the group now. At most `limit`, and whether there were more.
 */
/** Where a page of candidates ends: the last item's name and id. */
export interface CandidateKey {
  name: string;
  id: string;
}

/**
 * A page of the items a group can go on, by name then id (S0-REDS, D-381, D-383: `?limit=&cursor=`, keyset; the dialog
 * reads every page). `next` is where the next page starts, null on the last.
 */
export async function listModifierGroupCandidates(
  groupId: string,
  query: { categoryId?: string | null; search?: string | null; limit?: number; after?: CandidateKey | null },
): Promise<{ items: ModifierGroupCandidate[]; next: CandidateKey | null }> {
  const [group] = await db.select({ id: rstModifierGroups._id }).from(rstModifierGroups).where(eq(rstModifierGroups._id, groupId)).limit(1);
  if (!group) throw new NotFoundError("Modifier group");
  const limit = Math.min(Math.max(1, Math.trunc(query.limit ?? 50)), 200);
  const conditions = menuItemConditions();
  if (query.categoryId) conditions.push(inArray(products.categoryId, await categoryAndBelow(db, query.categoryId)));
  const search = query.search?.trim();
  if (search) conditions.push(ilike(products.name, `%${search.replace(/[\\%_]/g, (char) => `\\${char}`)}%`));
  if (query.after) conditions.push(sql`(${products.name}, ${products._id}) > (${query.after.name}, ${query.after.id})`);
  const rows = await db
    .select({ id: products._id, name: products.name, categoryId: products.categoryId, offered: sql<boolean>`${rstProductModifierGroups.groupId} is not null` })
    .from(products)
    .leftJoin(rstProductModifierGroups, and(eq(rstProductModifierGroups.productId, products._id), eq(rstProductModifierGroups.groupId, groupId)))
    .where(and(...conditions))
    .orderBy(asc(products.name), asc(products._id))
    .limit(limit + 1);
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return { items, next: rows.length > limit && last ? { name: last.name, id: last.id } : null };
}
