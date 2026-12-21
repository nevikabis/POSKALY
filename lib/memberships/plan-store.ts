import { and, asc, count, desc, eq, ilike, inArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  MAX_PACKAGE_ITEM_USES,
  MAX_PACKAGE_PLAN_ITEMS,
  MAX_PLAN_MONTHS,
  PLAN_DESCRIPTION_MAX,
  PLAN_NAME_MAX,
  customerPackages,
  memberships,
  membershipPlans,
  packagePlanItems,
  packagePlans,
  priceLists,
  productVariants,
  products,
  type IncludedItemJson,
  type MemberBenefitKind,
  type MemberDiscountScope,
  type PlanKind,
} from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "../api/errors";
import { audit, type AuditContext } from "../audit";
import { changedSinceReadError } from "../catalog/edit-version";
import { businessDay, resolveTimeZone } from "../dates/business-time";
import { isValidId, newId } from "../ids";
import { likeContains } from "../api/validate";
import { createProduct, updateProduct } from "../products/product-service";
import { getSettingsLean } from "../settings/settings-store";
import { savingPercent, visitPrice } from "./membership-rules";

/**
 * CG3 W3-T6 (G8.4, G13.1; D-526): the plans a shop sells, read with `memberships.view` and written with
 * `memberships.manage` (SV24, SV25).
 *
 * - A plan is a **package** (items with uses, an optional expiry) or a **membership** (a period, member benefits, items
 *   included each period). Either is sold as a service product, made with the plan (`products.kind = 'service'`; the plan's
 *   price is the product's price). A membership's product gets a revenue rule over the period (`deferred_revenue_products`,
 *   recognised evenly); a package's has none (its sale line gets a `usage` schedule from the sale hook).
 * - A plan is put off sale, never deleted. Its kind is fixed after the first sale ("Sold 12 times: the kind cannot change"):
 *   there is no way to change a kind at all here, so the rule holds by construction; a change to a plan applies to new sales
 *   only (a holding keeps the items and benefits it was sold with). Every header write names the `version` it read (412).
 */

export interface PlanActor {
  audit: AuditContext;
  userId: string | null;
}

export interface PlanItemInput {
  productId: string;
  variantId?: string | null;
  uses: number;
}

export interface PlanInput {
  kind: PlanKind;
  name: string;
  description?: string | null;
  /** The plan's price (the product's price, before tax). */
  price: number;
  taxGroupId?: string | null;
  // A package.
  items?: PlanItemInput[];
  /** Months the package lasts after purchase; null: never expires. */
  validMonths?: number | null;
  /** Gym & Club fixes (C13): days instead of months (a day pass: 1); never with `validMonths`. */
  validDays?: number | null;
  // A membership.
  /** Gym & Club fixes (C15): the category the plan's product is filed under; null: none. */
  categoryId?: string | null;
  lengthMonths?: number;
  benefitKind?: MemberBenefitKind;
  priceListId?: string | null;
  discountPercent?: number | null;
  discountScope?: MemberDiscountScope | null;
  discountCategoryIds?: string[];
  pointsMultiplier?: number;
  includedItems?: PlanItemInput[];
  remindDaysBefore?: number | null;
  isOnSale?: boolean;
  sellInPortal?: boolean;
  version?: number | null;
}

export interface PlanItemView {
  productId: string;
  variantId: string | null;
  name: string;
  uses: number;
  price: number;
}

export interface PlanView {
  id: string;
  kind: PlanKind;
  name: string;
  description: string | null;
  productId: string | null;
  sku: string | null;
  price: number;
  isOnSale: boolean;
  sellInPortal: boolean;
  version: number;
  /** A package: its items. A membership: what it includes each period. */
  items: PlanItemView[];
  totalUses: number;
  /** A package. */
  validMonths: number | null;
  /** Gym & Club fixes (C13): a package lasting days (a day pass). */
  validDays: number | null;
  /** Gym & Club fixes (C15): its product's category. */
  categoryId: string | null;
  /** A membership. */
  lengthMonths: number | null;
  benefitKind: MemberBenefitKind | null;
  priceListId: string | null;
  priceListName: string | null;
  discountPercent: number | null;
  discountScope: MemberDiscountScope | null;
  discountCategoryIds: string[];
  pointsMultiplier: number;
  remindDaysBefore: number | null;
  /** The items at their full prices, what one use costs on the plan, and the saving (a package; 0 when not worked out). */
  fullPrice: number;
  visitPrice: number;
  savingPercent: number;
  /** Holders now (active or paused), plans sold in all, and the money sold this month. */
  holders: number;
  soldCount: number;
  soldThisMonth: number;
  createdAt: string;
  updatedAt: string;
}

const clean = (value: string | null | undefined) => (value ?? "").trim();
function problem(field: string, message: string): never {
  throw new ValidationError({ [field]: [message] });
}

async function clockOf(): Promise<{ today: string; currency: string }> {
  const settings = await getSettingsLean();
  return { today: businessDay(new Date(), resolveTimeZone(settings.general?.timezone)), currency: String(settings.general?.defaultCurrency || "USD").toUpperCase() };
}

// ---------------------------------------------------------------------------------------------- reads

interface ItemRef {
  productId: string;
  variantId: string | null;
  uses: number;
}

async function itemViews(refs: readonly ItemRef[], executor: Executor = getDb()): Promise<PlanItemView[]> {
  if (refs.length === 0) return [];
  const productRows = await executor.select({ id: products._id, name: products.name, price: products.price }).from(products).where(inArray(products._id, [...new Set(refs.map((ref) => ref.productId))]));
  const variantIds = refs.flatMap((ref) => (ref.variantId ? [ref.variantId] : []));
  const variantRows = variantIds.length ? await executor.select({ id: productVariants._id, name: productVariants.name, price: productVariants.price }).from(productVariants).where(inArray(productVariants._id, variantIds)) : [];
  const productOf = new Map(productRows.map((row) => [row.id, row]));
  const variantOf = new Map(variantRows.map((row) => [row.id, row]));
  return refs.map((ref) => {
    const product = productOf.get(ref.productId);
    const variant = ref.variantId ? variantOf.get(ref.variantId) : undefined;
    return {
      productId: ref.productId,
      variantId: ref.variantId,
      name: [product?.name ?? "Removed product", variant?.name].filter(Boolean).join(" · "),
      uses: ref.uses,
      price: Number(variant?.price ?? product?.price ?? 0),
    };
  });
}

type PackageRow = typeof packagePlans.$inferSelect;
type MembershipRow = typeof membershipPlans.$inferSelect;

async function productOfPlan(productId: string | null, executor: Executor): Promise<{ sku: string | null; price: number; categoryId: string | null }> {
  if (!productId) return { sku: null, price: 0, categoryId: null };
  const [row] = await executor.select({ sku: products.sku, price: products.price, categoryId: products.categoryId }).from(products).where(eq(products._id, productId)).limit(1);
  return { sku: row?.sku ?? null, price: Number(row?.price ?? 0), categoryId: row?.categoryId ?? null };
}

async function salesOf(kind: PlanKind, planIds: readonly string[], today: string, executor: Executor): Promise<Map<string, { holders: number; sold: number; month: number }>> {
  const out = new Map<string, { holders: number; sold: number; month: number }>();
  if (planIds.length === 0) return out;
  const monthStart = `${today.slice(0, 7)}-01`;
  if (kind === "membership") {
    const rows = await executor
      .select({
        planId: memberships.planId,
        sold: count(),
        holders: sql<number>`count(*) filter (where ${memberships.status} in ('active', 'paused'))`,
        month: sql<string | null>`sum(${memberships.value}) filter (where ${memberships.createdAt} >= ${monthStart}::date)`,
      })
      .from(memberships)
      .where(inArray(memberships.planId, [...planIds]))
      .groupBy(memberships.planId);
    for (const row of rows) out.set(row.planId, { holders: Number(row.holders), sold: Number(row.sold), month: Number(row.month ?? 0) });
  } else {
    const rows = await executor
      .select({
        planId: customerPackages.packagePlanId,
        sold: count(),
        holders: sql<number>`count(*) filter (where ${customerPackages.status} = 'active')`,
        month: sql<string | null>`sum(${customerPackages.value}) filter (where ${customerPackages.createdAt} >= ${monthStart}::date)`,
      })
      .from(customerPackages)
      .where(inArray(customerPackages.packagePlanId, [...planIds]))
      .groupBy(customerPackages.packagePlanId);
    for (const row of rows) if (row.planId) out.set(row.planId, { holders: Number(row.holders), sold: Number(row.sold), month: Number(row.month ?? 0) });
  }
  return out;
}

async function packageViews(rows: readonly PackageRow[], executor: Executor): Promise<PlanView[]> {
  if (rows.length === 0) return [];
  const { today, currency } = await clockOf();
  const itemRows = await executor.select().from(packagePlanItems).where(inArray(packagePlanItems.packagePlanId, rows.map((row) => row._id))).orderBy(asc(packagePlanItems.position));
  const sold = await salesOf("package", rows.map((row) => row._id), today, executor);
  const views: PlanView[] = [];
  for (const row of rows) {
    const items = await itemViews(itemRows.filter((item) => item.packagePlanId === row._id).map((item) => ({ productId: item.productId, variantId: item.variantId, uses: item.uses })), executor);
    const product = await productOfPlan(row.productId, executor);
    const totalUses = items.reduce((sum, item) => sum + item.uses, 0);
    const fullPrice = items.reduce((sum, item) => sum + item.price * item.uses, 0);
    const figures = sold.get(row._id);
    views.push({
      id: row._id,
      kind: "package",
      name: row.name,
      description: row.description ?? null,
      productId: row.productId ?? null,
      sku: product.sku,
      price: product.price,
      isOnSale: row.isOnSale,
      sellInPortal: row.sellInPortal,
      version: row.version,
      items,
      totalUses,
      validMonths: row.validMonths ?? null,
      validDays: row.validDays ?? null,
      categoryId: product.categoryId,
      lengthMonths: null,
      benefitKind: null,
      priceListId: null,
      priceListName: null,
      discountPercent: null,
      discountScope: null,
      discountCategoryIds: [],
      pointsMultiplier: 1,
      remindDaysBefore: row.remindDaysBefore ?? null,
      fullPrice,
      visitPrice: visitPrice(product.price, totalUses, currency),
      savingPercent: savingPercent(fullPrice, product.price),
      holders: figures?.holders ?? 0,
      soldCount: figures?.sold ?? 0,
      soldThisMonth: figures?.month ?? 0,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    });
  }
  return views;
}

async function membershipViews(rows: readonly MembershipRow[], executor: Executor): Promise<PlanView[]> {
  if (rows.length === 0) return [];
  const { today } = await clockOf();
  const sold = await salesOf("membership", rows.map((row) => row._id), today, executor);
  const listIds = rows.flatMap((row) => (row.priceListId ? [row.priceListId] : []));
  const listRows = listIds.length ? await executor.select({ id: priceLists._id, name: priceLists.name }).from(priceLists).where(inArray(priceLists._id, listIds)) : [];
  const listName = new Map(listRows.map((row) => [row.id, row.name]));
  const views: PlanView[] = [];
  for (const row of rows) {
    const included = await itemViews(row.includedItems.map((item) => ({ productId: item.productId, variantId: item.variantId ?? null, uses: item.uses })), executor);
    const product = await productOfPlan(row.productId, executor);
    const figures = sold.get(row._id);
    views.push({
      id: row._id,
      kind: "membership",
      name: row.name,
      description: row.description ?? null,
      productId: row.productId ?? null,
      sku: product.sku,
      price: product.price,
      isOnSale: row.isOnSale,
      sellInPortal: row.sellInPortal,
      version: row.version,
      items: included,
      totalUses: included.reduce((sum, item) => sum + item.uses, 0),
      validMonths: null,
      validDays: null,
      categoryId: product.categoryId,
      lengthMonths: row.lengthMonths,
      benefitKind: row.benefitKind,
      priceListId: row.priceListId ?? null,
      priceListName: row.priceListId ? (listName.get(row.priceListId) ?? null) : null,
      discountPercent: row.discountPercent ?? null,
      discountScope: row.discountScope ?? null,
      discountCategoryIds: row.discountCategoryIds,
      pointsMultiplier: row.pointsMultiplier,
      remindDaysBefore: row.remindDaysBefore ?? null,
      fullPrice: 0,
      visitPrice: 0,
      savingPercent: 0,
      holders: figures?.holders ?? 0,
      soldCount: figures?.sold ?? 0,
      soldThisMonth: figures?.month ?? 0,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    });
  }
  return views;
}

export interface PlanQuery {
  kind?: PlanKind;
  status?: "on_sale" | "off_sale";
  search?: string;
  page: number;
  limit: number;
}

/** The plans of both kinds, the latest changed first. */
export async function listPlans(query: PlanQuery): Promise<{ items: PlanView[]; total: number }> {
  const db = getDb();
  const needle = clean(query.search);
  const saleFilter = (column: { isOnSale: unknown }) => (query.status ? eq(column.isOnSale as never, query.status === "on_sale") : undefined);
  const packageRows = query.kind === "membership" ? [] : await db.select().from(packagePlans).where(and(needle ? ilike(packagePlans.name, likeContains(needle)) : undefined, saleFilter(packagePlans))).orderBy(desc(packagePlans.updatedAt));
  const membershipRows = query.kind === "package" ? [] : await db.select().from(membershipPlans).where(and(needle ? ilike(membershipPlans.name, likeContains(needle)) : undefined, saleFilter(membershipPlans))).orderBy(desc(membershipPlans.updatedAt));
  const all = [...(await packageViews(packageRows, db)), ...(await membershipViews(membershipRows, db))].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const start = (query.page - 1) * query.limit;
  return { items: all.slice(start, start + query.limit), total: all.length };
}

export async function readPlan(id: string, executor: Executor = getDb()): Promise<PlanView> {
  if (!isValidId(id)) throw new NotFoundError("Plan");
  const planId = id.toLowerCase();
  const [pack] = await executor.select().from(packagePlans).where(eq(packagePlans._id, planId)).limit(1);
  if (pack) return (await packageViews([pack], executor))[0]!;
  const [member] = await executor.select().from(membershipPlans).where(eq(membershipPlans._id, planId)).limit(1);
  if (member) return (await membershipViews([member], executor))[0]!;
  throw new NotFoundError("Plan");
}

// ---------------------------------------------------------------------------------------------- writes

interface CheckedItems {
  items: Array<{ productId: string; variantId: string | null; uses: number }>;
}

async function checkedItems(input: readonly PlanItemInput[] | undefined, field: string, executor: Executor, required: boolean): Promise<CheckedItems> {
  const list = input ?? [];
  if (required && list.length === 0) problem(field, "Add at least one item");
  if (list.length > MAX_PACKAGE_PLAN_ITEMS) problem(field, `A plan holds at most ${MAX_PACKAGE_PLAN_ITEMS} items`);
  const items = list.map((item) => {
    if (!isValidId(item.productId)) problem(field, "Choose each item");
    if (!Number.isInteger(item.uses) || item.uses < 1 || item.uses > MAX_PACKAGE_ITEM_USES) problem(field, `Enter 1 to ${MAX_PACKAGE_ITEM_USES} uses for each item`);
    return { productId: item.productId.toLowerCase(), variantId: item.variantId && isValidId(item.variantId) ? item.variantId.toLowerCase() : null, uses: item.uses };
  });
  const keys = new Set(items.map((item) => `${item.productId}:${item.variantId ?? ""}`));
  if (keys.size !== items.length) problem(field, "An item is listed twice");
  if (items.length === 0) return { items };
  const found = await executor.select({ id: products._id, kind: products.kind }).from(products).where(inArray(products._id, [...new Set(items.map((item) => item.productId))]));
  if (found.length !== new Set(items.map((item) => item.productId)).size) problem(field, "One of the items no longer exists");
  if (found.some((row) => row.kind === "gift_card")) problem(field, "A gift card cannot be part of a plan");
  for (const item of items.filter((entry) => entry.variantId)) {
    const [variant] = await executor.select({ id: productVariants._id }).from(productVariants).where(and(eq(productVariants._id, item.variantId!), eq(productVariants.productId, item.productId))).limit(1);
    if (!variant) problem(field, "A variant is not that item's");
  }
  return { items };
}

interface CheckedHeader {
  name: string;
  description: string | null;
}

function checkedHeader(input: PlanInput): CheckedHeader {
  const name = clean(input.name);
  if (!name) problem("name", "Name the plan");
  if (name.length > PLAN_NAME_MAX) problem("name", `At most ${PLAN_NAME_MAX} characters`);
  const description = clean(input.description) || null;
  if (description && description.length > PLAN_DESCRIPTION_MAX) problem("description", `At most ${PLAN_DESCRIPTION_MAX} characters`);
  if (!(Number.isFinite(input.price) && input.price >= 0)) problem("price", "Enter a price");
  return { name, description };
}

async function assertNameFree(executor: Executor, name: string, exceptId: string | null): Promise<void> {
  const lower = name.toLowerCase();
  const [pack] = await executor.select({ id: packagePlans._id }).from(packagePlans).where(sql`lower(${packagePlans.name}) = ${lower}`).limit(1);
  const [member] = await executor.select({ id: membershipPlans._id }).from(membershipPlans).where(sql`lower(${membershipPlans.name}) = ${lower}`).limit(1);
  const taken = pack ?? member;
  if (taken && taken.id !== exceptId) problem("name", "A plan with this name already exists");
}

function checkedBenefit(input: PlanInput): { benefitKind: MemberBenefitKind; priceListId: string | null; discountPercent: number | null; discountScope: MemberDiscountScope | null; discountCategoryIds: string[]; pointsMultiplier: number } {
  const benefitKind = input.benefitKind ?? "none";
  const points = input.pointsMultiplier ?? 1;
  if (!(points >= 1 && points <= 10)) problem("pointsMultiplier", "Choose 1 to 10 times the points");
  if (benefitKind === "price_list") {
    if (!input.priceListId || !isValidId(input.priceListId)) problem("priceListId", "Choose a price list");
    return { benefitKind, priceListId: input.priceListId.toLowerCase(), discountPercent: null, discountScope: null, discountCategoryIds: [], pointsMultiplier: points };
  }
  if (benefitKind === "discount") {
    const percent = input.discountPercent ?? 0;
    if (!(percent > 0 && percent <= 100)) problem("discountPercent", "Enter a percent between 0 and 100");
    const scope = input.discountScope ?? "services";
    const categories = (input.discountCategoryIds ?? []).filter(isValidId).map((id) => id.toLowerCase());
    if (scope === "categories" && categories.length === 0) problem("discountCategoryIds", "Choose the categories");
    return { benefitKind, priceListId: null, discountPercent: percent, discountScope: scope, discountCategoryIds: scope === "categories" ? categories : [], pointsMultiplier: points };
  }
  return { benefitKind: "none", priceListId: null, discountPercent: null, discountScope: null, discountCategoryIds: [], pointsMultiplier: points };
}

function checkedMonths(value: number | null | undefined, field: string, required: boolean): number | null {
  if (value === null || value === undefined) {
    if (required) problem(field, "Enter the number of months");
    return null;
  }
  if (!Number.isInteger(value) || value < 1 || value > MAX_PLAN_MONTHS) problem(field, `Enter 1 to ${MAX_PLAN_MONTHS} months`);
  return value;
}

/** Gym & Club fixes (C13): a package's days (1 to 3650), never with months. */
function checkedDays(value: number | null | undefined, months: number | null): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || value < 1 || value > 3650) problem("validDays", "Enter 1 to 3650 days");
  if (months !== null) problem("validDays", "Give the days or the months, not both");
  return value;
}

function checkedRemind(value: number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || value < 1 || value > 365) problem("remindDaysBefore", "Enter 1 to 365 days");
  return value;
}

/**
 * Makes a plan and the service product it is sold as, in one transaction: the plan's rows are written in the product's
 * own (createProduct's `alongside`), so its foreign key sees the product and a refused plan leaves no product behind.
 * finish-v2 R1: the product was made in a transaction of its own inside the plan's, which the plan's repeatable-read
 * snapshot could not see (package_plans_product_id_fkey: every new plan failed).
 */
export async function createPlan(input: PlanInput, actor: PlanActor): Promise<PlanView> {
  const header = checkedHeader(input);
  const id = newId();
  await createProduct(
    { name: header.name, kind: "service", price: input.price, ...(input.taxGroupId ? { taxGroupId: input.taxGroupId } : {}), ...(input.categoryId ? { categoryId: input.categoryId } : {}), description: header.description },
    {
      audit: actor.audit,
      alongside: {
        transaction: (label, work) => withTransaction(label, work),
        write: (tx, productId) => writePlan(tx, input, actor, header, id, productId),
      },
    },
  );
  return readPlan(id);
}

/** The plan's checks and rows, inside its product's transaction. */
async function writePlan(tx: Tx, input: PlanInput, actor: PlanActor, header: ReturnType<typeof checkedHeader>, id: string, productId: string): Promise<void> {
  {
    await assertNameFree(tx, header.name, null);
    const checked = await checkedItems(input.kind === "package" ? input.items : input.includedItems, input.kind === "package" ? "items" : "includedItems", tx, input.kind === "package");
    const validMonths = input.kind === "package" ? checkedMonths(input.validMonths, "validMonths", false) : null;
    const validDays = input.kind === "package" ? checkedDays(input.validDays, validMonths) : null;
    const lengthMonths = input.kind === "membership" ? checkedMonths(input.lengthMonths, "lengthMonths", true) : null;
    const remind = checkedRemind(input.remindDaysBefore);
    const benefit = input.kind === "membership" ? checkedBenefit(input) : null;
    if (benefit?.priceListId) {
      const [list] = await tx.select({ id: priceLists._id }).from(priceLists).where(eq(priceLists._id, benefit.priceListId)).limit(1);
      if (!list) problem("priceListId", "That price list no longer exists");
    }
    const now = new Date();
    if (input.kind === "package") {
      await tx.insert(packagePlans).values({ _id: id, name: header.name, description: header.description, productId, validMonths, validDays, remindDaysBefore: remind, isOnSale: input.isOnSale ?? true, sellInPortal: input.sellInPortal ?? false, version: 1, createdBy: actor.userId, updatedBy: actor.userId, createdAt: now, updatedAt: now });
      await tx.insert(packagePlanItems).values(checked.items.map((item, position) => ({ packagePlanId: id, position, ...item })));
    } else {
      await tx.insert(membershipPlans).values({
        _id: id,
        name: header.name,
        description: header.description,
        productId,
        lengthMonths: lengthMonths!,
        remindDaysBefore: remind,
        ...benefit!,
        includedItems: checked.items as IncludedItemJson[],
        isOnSale: input.isOnSale ?? true,
        sellInPortal: input.sellInPortal ?? false,
        version: 1,
        createdBy: actor.userId,
        updatedBy: actor.userId,
        createdAt: now,
        updatedAt: now,
      });
    }
    await audit(actor.audit, { action: "CREATE", resource: "membershipPlan", resourceId: id, resourceName: header.name, changes: { summary: `${input.kind === "package" ? "Package" : "Membership"} plan ${header.name} made`, after: { kind: input.kind, name: header.name, price: input.price } } }, { tx });
  }
}

/**
 * Saves a plan whole, pinned to `version`. The kind never changes; the items, benefits and period change for new sales only
 * (a holding keeps its own copy). A price or a name change goes to the product.
 */
export async function updatePlan(id: string, input: PlanInput, actor: PlanActor): Promise<PlanView> {
  const header = checkedHeader(input);
  const planId = isValidId(id) ? id.toLowerCase() : null;
  if (!planId) throw new NotFoundError("Plan");
  const current = await readPlan(planId);
  if (current.kind !== input.kind) throw new ConflictError(`Sold ${current.soldCount} times: the kind cannot change`, { membershipRefusal: "kind_locked" });
  await withTransaction("memberships.plan.update", async (tx) => {
    await assertNameFree(tx, header.name, planId);
    const checked = await checkedItems(input.kind === "package" ? input.items : input.includedItems, input.kind === "package" ? "items" : "includedItems", tx, input.kind === "package");
    const remind = checkedRemind(input.remindDaysBefore);
    const now = new Date();
    if (input.version !== undefined && input.version !== null && input.version !== current.version) throw changedSinceReadError("plan");
    if (input.kind === "package") {
      const validMonths = checkedMonths(input.validMonths, "validMonths", false);
      const validDays = checkedDays(input.validDays, validMonths);
      const moved = await tx
        .update(packagePlans)
        .set({ name: header.name, description: header.description, validMonths, validDays, remindDaysBefore: remind, isOnSale: input.isOnSale ?? current.isOnSale, sellInPortal: input.sellInPortal ?? current.sellInPortal, version: sql`${packagePlans.version} + 1`, updatedBy: actor.userId, updatedAt: now })
        .where(and(eq(packagePlans._id, planId), eq(packagePlans.version, current.version)))
        .returning({ id: packagePlans._id });
      if (moved.length === 0) throw changedSinceReadError("plan");
      await tx.delete(packagePlanItems).where(eq(packagePlanItems.packagePlanId, planId));
      await tx.insert(packagePlanItems).values(checked.items.map((item, position) => ({ packagePlanId: planId, position, ...item })));
    } else {
      const lengthMonths = checkedMonths(input.lengthMonths, "lengthMonths", true);
      const benefit = checkedBenefit(input);
      const moved = await tx
        .update(membershipPlans)
        .set({ name: header.name, description: header.description, lengthMonths: lengthMonths!, remindDaysBefore: remind, ...benefit, includedItems: checked.items as IncludedItemJson[], isOnSale: input.isOnSale ?? current.isOnSale, sellInPortal: input.sellInPortal ?? current.sellInPortal, version: sql`${membershipPlans.version} + 1`, updatedBy: actor.userId, updatedAt: now })
        .where(and(eq(membershipPlans._id, planId), eq(membershipPlans.version, current.version)))
        .returning({ id: membershipPlans._id });
      if (moved.length === 0) throw changedSinceReadError("plan");
    }
    await audit(actor.audit, { action: "UPDATE", resource: "membershipPlan", resourceId: planId, resourceName: header.name, changes: { summary: `Plan ${header.name} changed (new sales only)`, before: { name: current.name, price: current.price }, after: { name: header.name, price: input.price } } }, { tx });
  });
  const categoryChanged = input.categoryId !== undefined && (input.categoryId ?? null) !== current.categoryId;
  if (current.productId && (header.name !== current.name || input.price !== current.price || categoryChanged)) {
    await updateProduct(current.productId, { name: header.name, price: input.price, ...(categoryChanged ? { categoryId: input.categoryId ?? null } : {}) }, { audit: actor.audit });
  }
  return readPlan(planId);
}

/** Puts a plan on or off sale, and in or out of the portal. Never deletes. */
export async function setPlanSale(id: string, patch: { isOnSale?: boolean; sellInPortal?: boolean; version?: number | null }, actor: PlanActor): Promise<PlanView> {
  const planId = isValidId(id) ? id.toLowerCase() : null;
  if (!planId) throw new NotFoundError("Plan");
  const current = await readPlan(planId);
  if (patch.version !== undefined && patch.version !== null && patch.version !== current.version) throw changedSinceReadError("plan");
  const table = current.kind === "package" ? packagePlans : membershipPlans;
  await withTransaction("memberships.plan.status", async (tx) => {
    await tx
      .update(table)
      .set({ isOnSale: patch.isOnSale ?? current.isOnSale, sellInPortal: patch.sellInPortal ?? current.sellInPortal, version: sql`${table.version} + 1`, updatedBy: actor.userId, updatedAt: new Date() })
      .where(eq(table._id, planId));
    await audit(actor.audit, { action: "STATUS_CHANGE", resource: "membershipPlan", resourceId: planId, resourceName: current.name, changes: { summary: `${current.name} ${(patch.isOnSale ?? current.isOnSale) ? "is on sale" : "is off sale"}` } }, { tx });
  });
  return readPlan(planId);
}

/** The plan sold by a product (the sale hook's lookup), or null when the product is no plan. */
export async function planOfProduct(productId: string, executor: Executor = getDb()): Promise<{ kind: PlanKind; id: string } | null> {
  const [pack] = await executor.select({ id: packagePlans._id }).from(packagePlans).where(eq(packagePlans.productId, productId)).limit(1);
  if (pack) return { kind: "package", id: pack.id };
  const [member] = await executor.select({ id: membershipPlans._id }).from(membershipPlans).where(eq(membershipPlans.productId, productId)).limit(1);
  return member ? { kind: "membership", id: member.id } : null;
}
