import { and, asc, count, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { db, getDb } from "@/lib/pg/client";
import {
  MAX_PRICE_LIST_ITEMS,
  MAX_PRICE_LIST_WINDOWS,
  PRICE_LIST_CHANNELS,
  PRICE_LIST_KINDS,
  PRICE_LIST_NAME_MAX,
  PRICE_LIST_NOTES_MAX,
  customerGroups,
  customers,
  locations,
  priceListAssignments,
  priceListItems,
  priceLists,
  productGroupPrices,
  products,
  productVariants,
  type PriceListChannel,
  type PriceListKind,
  type PriceListStatus,
  type PriceListWindowJson,
} from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { contractPricingFor } from "@/lib/customers/contracts/contract-pricing";
import { priceListInForce, type PriceListMatch } from "@/lib/till-core/pricing/price-list";
import { quantizeToCurrency } from "@/lib/till-core/money";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { likeContains } from "@/lib/api/validate";
import { audit, type AuditContext } from "@/lib/audit";
import { changedSinceReadError } from "@/lib/catalog/edit-version";
import { linePriceFor, linePriceListCandidates } from "@/lib/catalog/line-price";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { isValidId } from "@/lib/ids";
import { assertPriceEditAllowed } from "@/lib/port-shims/later-waves"; // CG3 (W3-T11, D-531): head-office locks
import { getSettingsLean } from "@/lib/settings/settings-store";
import { priceListMomentOf, priceListPricingFor } from "./price-list-pricing";

/**
 * CG3 W2-T4 (G3.3, G4.5, G6.5; Q39): price lists, read with `price_lists.view` and written with `price_lists.manage`.
 *
 * - A list has a name, a kind, a currency, dates and weekday and hour windows, an optional rule for the products with no
 *   row, who it is for (customers, groups, channels, branches) and its rows (a product's or a variant's price per
 *   quantity tier). It is `active` or `off` (turned off, never deleted); "scheduled" and "expired" are worked out from the
 *   dates. Every header write names the `version` it read (412 when it moved) and is audited (`priceList`).
 * - Rows are saved a product at a time (all its tiers whole) or in bulk; a row saves without moving the list's version, so a
 *   cell edit never collides with someone editing the schedule.
 * - `checkPrice` answers "Check a price": the price the till would charge, and which list won over which.
 */

export interface PriceListActor {
  audit: AuditContext;
  /** The staff member writing; null for the owner without a staff row. */
  userId: string | null;
}

/** What the list is now: `off`; `scheduled` (not yet its first day); `expired` (past its last); else `active`. */
export type PriceListState = "active" | "scheduled" | "expired" | "off";

/** A list's channel targets, sorted; a target the channels do not name (none is written: the save checks) is left out. */
function channelsOf(targets: readonly string[]): PriceListChannel[] {
  return targets.filter((target): target is PriceListChannel => (PRICE_LIST_CHANNELS as readonly string[]).includes(target)).sort();
}

export interface PriceListAssignmentsView {
  customers: Array<{ id: string; name: string }>;
  groups: Array<{ id: string; name: string }>;
  channels: PriceListChannel[];
  branches: Array<{ id: string; name: string }>;
}

export interface PriceListView {
  id: string;
  name: string;
  kind: PriceListKind;
  currency: string;
  status: PriceListStatus;
  state: PriceListState;
  notes: string | null;
  validFrom: string | null;
  validTo: string | null;
  windows: PriceListWindowJson[];
  rulePercentOff: number | null;
  roundTo: number | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  assignments: PriceListAssignmentsView;
  /** Products priced: every sellable product when the list has a rule, else the products with a row. */
  productsPriced: number;
  /** Products (or variants) with a row of their own. */
  ownPrices: number;
  customersReached: number;
  /** On, dated and timed for this moment (the "Active now" line). */
  inForceNow: boolean;
}

export interface PriceListRow {
  id: string;
  name: string;
  kind: PriceListKind;
  currency: string;
  status: PriceListStatus;
  state: PriceListState;
  validFrom: string | null;
  validTo: string | null;
  windows: PriceListWindowJson[];
  rulePercentOff: number | null;
  roundTo: number | null;
  products: number;
  appliesTo: { customers: number; groups: number; channels: PriceListChannel[]; branches: number };
  updatedAt: string;
}

export type PriceListTab = "all" | PriceListState;

export interface PriceListItemTier {
  minQty: number;
  price: number | null;
  percentOff: number | null;
}

export interface PriceListItemView {
  productId: string;
  productName: string;
  sku: string | null;
  variantId: string | null;
  variantName: string | null;
  /** The shelf price now (the variant's, else the product's). */
  basePrice: number;
  /** The first tier's price (a percent off worked out from the shelf price). */
  listPrice: number;
  tiers: PriceListItemTier[];
}

export interface PriceListInput {
  name: string;
  kind?: PriceListKind;
  currency?: string | null;
  notes?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
  windows?: Array<{ days: number[]; from: number; to: number }>;
  rulePercentOff?: number | null;
  roundTo?: number | null;
}

export type PriceListStart = { mode: "empty" } | { mode: "rule"; percentOff: number; roundTo?: number | null } | { mode: "copy"; fromId: string };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function problem(field: string, message: string): never {
  throw new ValidationError({ [field]: [message] });
}

function idOf(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const id = String(value).trim().toLowerCase();
  return isValidId(id) ? id : "invalid";
}

function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const num = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));
const iso = (value: Date | string | null | undefined): string | null => (value ? new Date(value).toISOString() : null);

type ListRecord = typeof priceLists.$inferSelect;

/** The state of a list on a business day. */
export function priceListStateOf(row: Pick<ListRecord, "status" | "validFrom" | "validTo">, today: string): PriceListState {
  if (row.status === "off") return "off";
  if (row.validTo && String(row.validTo) < today) return "expired";
  if (row.validFrom && String(row.validFrom) > today) return "scheduled";
  return "active";
}

async function todayOf(): Promise<{ day: string; timeZone: string; baseCurrency: string }> {
  const settings = await getSettingsLean();
  const timeZone = resolveTimeZone(settings.general?.timezone);
  return { day: businessDay(new Date(), timeZone), timeZone, baseCurrency: String(settings.general?.defaultCurrency || "USD").toUpperCase() };
}

// ---------------------------------------------------------------------------------------------- reads

async function listRecord(id: string, executor: Executor, lock = false): Promise<ListRecord | null> {
  const query = executor.select().from(priceLists).where(eq(priceLists._id, id)).limit(1);
  const [row] = lock ? await query.for("update") : await query;
  return row ?? null;
}

const isChannel = (value: string): value is PriceListChannel => (PRICE_LIST_CHANNELS as readonly string[]).includes(value);

async function assignmentsOf(listId: string, executor: Executor): Promise<PriceListAssignmentsView> {
  const rows = await executor
    .select({ kind: priceListAssignments.kind, target: priceListAssignments.target })
    .from(priceListAssignments)
    .where(and(eq(priceListAssignments.priceListId, listId), isNull(priceListAssignments.removedAt)));
  const targets = (kind: string) => rows.filter((row) => row.kind === kind).map((row) => row.target);
  const [customerRows, groupRows, branchRows] = await Promise.all([
    targets("customer").length ? executor.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, targets("customer"))).orderBy(asc(customers.name)) : [],
    targets("group").length ? executor.select({ id: customerGroups._id, name: customerGroups.name }).from(customerGroups).where(inArray(customerGroups._id, targets("group"))).orderBy(asc(customerGroups.name)) : [],
    targets("branch").length ? executor.select({ id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, targets("branch"))).orderBy(asc(locations.name)) : [],
  ]);
  return { customers: customerRows, groups: groupRows, channels: channelsOf(targets("channel")), branches: branchRows };
}

/** One list with who it is for and what it reaches. 404 for an id that is not one of the business's lists. */
export async function readPriceList(id: string, executor: Executor = db): Promise<PriceListView> {
  const listId = idOf(id);
  if (!listId || listId === "invalid") throw new NotFoundError("Price list");
  const row = await listRecord(listId, executor);
  if (!row) throw new NotFoundError("Price list");
  const clock = await todayOf();
  const assignments = await assignmentsOf(listId, executor);
  const [own] = await executor
    .select({ own: sql<number>`count(distinct (${priceListItems.productId}, coalesce(${priceListItems.variantId}, '')))::int`, products: sql<number>`count(distinct ${priceListItems.productId})::int` })
    .from(priceListItems)
    .where(eq(priceListItems.priceListId, listId));
  let productsPriced = Number(own?.products ?? 0);
  if (row.rulePercentOff !== null) {
    const [sellable] = await executor
      .select({ n: count() })
      .from(products)
      .where(and(eq(products.status, "active"), sql`${products.kind} not in ('gift_card', 'combo')`));
    productsPriced = Number(sellable?.n ?? 0);
  }
  const groupIds = assignments.groups.map((group) => group.id);
  let reached = assignments.customers.length;
  if (groupIds.length) {
    const [members] = await executor
      .select({ n: count() })
      .from(customers)
      .where(and(inArray(customers.groupId, groupIds), assignments.customers.length ? sql`${customers._id} not in (${sql.join(assignments.customers.map((customer) => sql`${customer.id}`), sql`, `)})` : undefined));
    reached += Number(members?.n ?? 0);
  }
  const moment = priceListMomentOf(new Date(), clock.timeZone);
  return {
    id: row._id,
    name: row.name,
    kind: row.kind,
    currency: row.currency,
    status: row.status,
    state: priceListStateOf(row, clock.day),
    notes: row.notes ?? null,
    validFrom: row.validFrom ? String(row.validFrom) : null,
    validTo: row.validTo ? String(row.validTo) : null,
    windows: row.windows ?? [],
    rulePercentOff: num(row.rulePercentOff),
    roundTo: num(row.roundTo),
    version: row.version,
    createdAt: iso(row.createdAt)!,
    updatedAt: iso(row.updatedAt)!,
    assignments,
    productsPriced,
    ownPrices: Number(own?.own ?? 0),
    customersReached: reached,
    inForceNow: priceListInForce({ on: row.status === "active", validFrom: row.validFrom ? String(row.validFrom) : null, validTo: row.validTo ? String(row.validTo) : null, windows: row.windows ?? [] }, moment),
  };
}

/** The business's lists, the latest changed first, with a count per tab. */
export async function listPriceLists(query: {
  tab?: PriceListTab;
  search?: string;
  kind?: PriceListKind;
  currency?: string;
  page: number;
  limit: number;
}): Promise<ListResult<PriceListRow> & { counts: Record<PriceListTab, number> }> {
  const clock = await todayOf();
  const conditions: Array<SQL | undefined> = [];
  if (query.search?.trim()) conditions.push(ilike(priceLists.name, likeContains(query.search.trim())));
  if (query.kind) conditions.push(eq(priceLists.kind, query.kind));
  if (query.currency) conditions.push(eq(priceLists.currency, query.currency.toUpperCase()));
  const rows = await db.select().from(priceLists).where(and(...conditions)).orderBy(sql`${priceLists.updatedAt} desc`, asc(priceLists._id));
  const counts: Record<PriceListTab, number> = { all: rows.length, active: 0, scheduled: 0, expired: 0, off: 0 };
  const withState = rows.map((row) => ({ row, state: priceListStateOf(row, clock.day) }));
  for (const entry of withState) counts[entry.state] += 1;
  const tab = query.tab ?? "all";
  const shown = withState.filter((entry) => tab === "all" || entry.state === tab);
  const page = shown.slice((query.page - 1) * query.limit, query.page * query.limit);
  const ids = page.map((entry) => entry.row._id);
  const [itemCounts, assigned] = ids.length
    ? await Promise.all([
        db
          .select({ listId: priceListItems.priceListId, n: sql<number>`count(distinct ${priceListItems.productId})::int` })
          .from(priceListItems)
          .where(inArray(priceListItems.priceListId, ids))
          .groupBy(priceListItems.priceListId),
        db
          .select({ listId: priceListAssignments.priceListId, kind: priceListAssignments.kind, target: priceListAssignments.target })
          .from(priceListAssignments)
          .where(and(inArray(priceListAssignments.priceListId, ids), isNull(priceListAssignments.removedAt))),
      ])
    : [[], []];
  const items: PriceListRow[] = page.map(({ row, state }) => {
    const own = assigned.filter((entry) => entry.listId === row._id);
    return {
      id: row._id,
      name: row.name,
      kind: row.kind,
      currency: row.currency,
      status: row.status,
      state,
      validFrom: row.validFrom ? String(row.validFrom) : null,
      validTo: row.validTo ? String(row.validTo) : null,
      windows: row.windows ?? [],
      rulePercentOff: num(row.rulePercentOff),
      roundTo: num(row.roundTo),
      products: Number(itemCounts.find((entry) => entry.listId === row._id)?.n ?? 0),
      appliesTo: {
        customers: own.filter((entry) => entry.kind === "customer").length,
        groups: own.filter((entry) => entry.kind === "group").length,
        channels: channelsOf(own.filter((entry) => entry.kind === "channel").map((entry) => entry.target)),
        branches: own.filter((entry) => entry.kind === "branch").length,
      },
      updatedAt: iso(row.updatedAt)!,
    };
  });
  return { ...listResult(items, query.page, query.limit, shown.length), counts };
}

/** A list's rows grouped by product (and variant), the products by name. `ownOnly` is every row; `hasTiers` keeps items with more than one tier. */
export async function listPriceListItems(
  id: string,
  query: { search?: string; hasTiers?: boolean; categoryId?: string; page: number; limit: number },
): Promise<ListResult<PriceListItemView>> {
  const listId = idOf(id);
  if (!listId || listId === "invalid") throw new NotFoundError("Price list");
  if (!(await listRecord(listId, db))) throw new NotFoundError("Price list");
  const conditions: Array<SQL | undefined> = [eq(priceListItems.priceListId, listId)];
  if (query.search?.trim()) {
    const like = likeContains(query.search.trim());
    conditions.push(or(ilike(products.name, like), ilike(products.sku, like)));
  }
  const category = query.categoryId ? idOf(query.categoryId) : null;
  if (category && category !== "invalid") conditions.push(eq(products.categoryId, category));
  const rows = await db
    .select({
      productId: priceListItems.productId,
      productName: products.name,
      sku: products.sku,
      variantId: priceListItems.variantId,
      variantName: productVariants.name,
      productPrice: products.price,
      variantPrice: productVariants.price,
      minQty: priceListItems.minQty,
      price: priceListItems.price,
      percentOff: priceListItems.percentOff,
    })
    .from(priceListItems)
    .innerJoin(products, eq(products._id, priceListItems.productId))
    .leftJoin(productVariants, eq(productVariants._id, priceListItems.variantId))
    .where(and(...conditions))
    .orderBy(asc(products.name), asc(priceListItems.productId), asc(priceListItems.variantId), asc(priceListItems.minQty));
  const settings = await todayOf();
  const grouped = new Map<string, PriceListItemView>();
  for (const row of rows) {
    const key = `${row.productId}:${row.variantId ?? ""}`;
    const base = Number(row.variantId ? (row.variantPrice ?? row.productPrice) : row.productPrice);
    const entry =
      grouped.get(key) ??
      ({ productId: row.productId, productName: row.productName, sku: row.sku ?? null, variantId: row.variantId ?? null, variantName: row.variantName ?? null, basePrice: base, listPrice: base, tiers: [] } as PriceListItemView);
    entry.tiers.push({ minQty: Number(row.minQty), price: num(row.price), percentOff: num(row.percentOff) });
    grouped.set(key, entry);
  }
  const all = [...grouped.values()].map((entry) => {
    const first = entry.tiers[0]!;
    entry.listPrice = first.price !== null ? first.price : quantizeToCurrency((entry.basePrice * (10_000 - Math.round((first.percentOff ?? 0) * 100))) / 10_000, settings.baseCurrency);
    return entry;
  });
  const filtered = query.hasTiers ? all.filter((entry) => entry.tiers.length > 1) : all;
  return listResult(filtered.slice((query.page - 1) * query.limit, query.page * query.limit), query.page, query.limit, filtered.length);
}

/** The lists with rows for a product, each with its tiers: the product form's "Quantity prices" card. */
export async function priceListTiersOfProduct(productId: string): Promise<Array<{ listId: string; name: string; currency: string; state: PriceListState; variantId: string | null; tiers: PriceListItemTier[] }>> {
  const id = idOf(productId);
  if (!id || id === "invalid") throw new NotFoundError("Product");
  const clock = await todayOf();
  const rows = await db
    .select({ list: priceLists, variantId: priceListItems.variantId, minQty: priceListItems.minQty, price: priceListItems.price, percentOff: priceListItems.percentOff })
    .from(priceListItems)
    .innerJoin(priceLists, eq(priceLists._id, priceListItems.priceListId))
    .where(eq(priceListItems.productId, id))
    .orderBy(asc(priceLists.name), asc(priceListItems.variantId), asc(priceListItems.minQty));
  const out = new Map<string, { listId: string; name: string; currency: string; state: PriceListState; variantId: string | null; tiers: PriceListItemTier[] }>();
  for (const row of rows) {
    const key = `${row.list._id}:${row.variantId ?? ""}`;
    const entry = out.get(key) ?? { listId: row.list._id, name: row.list.name, currency: row.list.currency, state: priceListStateOf(row.list, clock.day), variantId: row.variantId ?? null, tiers: [] };
    entry.tiers.push({ minQty: Number(row.minQty), price: num(row.price), percentOff: num(row.percentOff) });
    out.set(key, entry);
  }
  return [...out.values()];
}

// ---------------------------------------------------------------------------------------------- header writes

interface CheckedHeader {
  name: string;
  kind: PriceListKind;
  currency: string;
  notes: string | null;
  validFrom: string | null;
  validTo: string | null;
  windows: PriceListWindowJson[];
  rulePercentOff: number | null;
  roundTo: number | null;
}

function checkedWindows(raw: unknown): PriceListWindowJson[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) problem("windows", "Send the times as a list");
  if (raw.length > MAX_PRICE_LIST_WINDOWS) problem("windows", `A list holds at most ${MAX_PRICE_LIST_WINDOWS} times`);
  return raw.map((entry, index) => {
    const at = `windows.${index}`;
    const days = Array.isArray(entry?.days) ? [...new Set<number>(entry.days.map(Number))].sort((a, b) => a - b) : [];
    if (days.length === 0 || days.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) problem(`${at}.days`, "Choose at least one weekday (Monday 1 to Sunday 7)");
    const from = Number(entry?.from);
    const to = Number(entry?.to);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > 1440 || from >= to) problem(`${at}.to`, "The end time is after the start time, within one day");
    return { days, from, to };
  });
}

async function checkedHeader(input: PriceListInput, baseCurrency: string): Promise<CheckedHeader> {
  const name = typeof input?.name === "string" ? input.name.trim() : "";
  if (!name) problem("name", "Name the price list");
  if (name.length > PRICE_LIST_NAME_MAX) problem("name", `A price list's name takes at most ${PRICE_LIST_NAME_MAX} characters`);
  const kind = input.kind ?? "retail";
  if (!(PRICE_LIST_KINDS as readonly string[]).includes(kind)) problem("kind", "Choose a kind of price list");
  const currency = (input.currency ? String(input.currency) : baseCurrency).trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) problem("currency", "Choose a currency");
  const notes = typeof input.notes === "string" && input.notes.trim() ? input.notes.trim() : null;
  if (notes && notes.length > PRICE_LIST_NOTES_MAX) problem("notes", `Notes take at most ${PRICE_LIST_NOTES_MAX} characters`);
  const validFrom = input.validFrom === null || input.validFrom === undefined || input.validFrom === "" ? null : input.validFrom;
  const validTo = input.validTo === null || input.validTo === undefined || input.validTo === "" ? null : input.validTo;
  if (validFrom !== null && !isDay(validFrom)) problem("validFrom", "Choose the first day it applies, or leave it empty");
  if (validTo !== null && !isDay(validTo)) problem("validTo", "Choose the last day it applies, or leave it empty");
  if (validFrom !== null && validTo !== null && validTo < validFrom) problem("validTo", "The last day is on or after the first");
  const rulePercentOff = input.rulePercentOff === null || input.rulePercentOff === undefined ? null : Number(input.rulePercentOff);
  if (rulePercentOff !== null && !(Number.isFinite(rulePercentOff) && rulePercentOff >= 0 && rulePercentOff <= 100 && Math.abs(Math.round(rulePercentOff * 10_000) - rulePercentOff * 10_000) < 1e-6)) {
    problem("rulePercentOff", "A percent off is 0 to 100");
  }
  const roundTo = input.roundTo === null || input.roundTo === undefined ? null : Number(input.roundTo);
  if (roundTo !== null && !(Number.isFinite(roundTo) && roundTo > 0 && roundTo < 1e6)) problem("roundTo", "Round to a step above 0, or leave it empty");
  return { name, kind, currency, notes, validFrom, validTo, windows: checkedWindows(input.windows), rulePercentOff, roundTo: rulePercentOff === null ? null : roundTo };
}

async function assertNameFree(executor: Executor, name: string, exceptId: string | null): Promise<void> {
  const clash = await executor
    .select({ id: priceLists._id })
    .from(priceLists)
    .where(and(sql`lower(${priceLists.name}) = lower(${name})`, exceptId ? sql`${priceLists._id} <> ${exceptId}` : undefined))
    .limit(1);
  if (clash.length) throw new ValidationError({ name: ["A price list with this name already exists"] });
}

function pinnedVersion(row: { version: number }, expected: number | null | undefined): void {
  if (expected !== undefined && expected !== null && Number(expected) !== row.version) throw changedSinceReadError("price list");
}

/**
 * A new list, `active`: empty, with a rule ("base prices minus a percent"), or a copy of another list's rows and rule. The
 * answer's `productsPriced` is what the toast says.
 */
export async function createPriceList(input: PriceListInput & { start?: PriceListStart }, actor: PriceListActor): Promise<PriceListView> {
  await assertPriceEditAllowed("price.price_lists", actor.userId); // head-office lock (one guard)
  const clock = await todayOf();
  const start = input.start ?? { mode: "empty" as const };
  const header = await checkedHeader(start.mode === "rule" ? { ...input, rulePercentOff: start.percentOff, roundTo: start.roundTo ?? null } : input, clock.baseCurrency);
  const id = await withTransaction("price-lists.create", async (tx) => {
    await assertNameFree(tx, header.name, null);
    let source: ListRecord | null = null;
    if (start.mode === "copy") {
      const fromId = idOf(start.fromId);
      source = fromId && fromId !== "invalid" ? await listRecord(fromId, tx) : null;
      if (!source) problem("start", "Choose a price list to copy");
      if (source.currency !== header.currency) problem("start", `${source.name} is in ${source.currency}: copy a list in ${header.currency}`);
    }
    const now = new Date();
    const [row] = await tx
      .insert(priceLists)
      .values({
        ...header,
        ...(source ? { rulePercentOff: source.rulePercentOff, roundTo: source.roundTo } : {}),
        status: "active",
        version: 1,
        createdBy: actor.userId,
        updatedBy: actor.userId,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: priceLists._id });
    if (source) {
      const rows = await tx
        .select({ productId: priceListItems.productId, variantId: priceListItems.variantId, minQty: priceListItems.minQty, price: priceListItems.price, percentOff: priceListItems.percentOff })
        .from(priceListItems)
        .where(eq(priceListItems.priceListId, source._id));
      // In slices: a list holds up to MAX_PRICE_LIST_ITEMS rows.
      for (let at = 0; at < rows.length; at += 1000) {
        await tx.insert(priceListItems).values(rows.slice(at, at + 1000).map((item) => ({ ...item, priceListId: row!.id, createdAt: now, updatedAt: now })));
      }
    }
    await audit(
      actor.audit,
      {
        action: "CREATE",
        resource: "priceList",
        resourceId: row!.id,
        resourceName: header.name,
        changes: { summary: `Price list ${header.name} made (${header.kind}, ${header.currency}${source ? `, copied from ${source.name}` : ""})`, after: { name: header.name, kind: header.kind, currency: header.currency } },
      },
      { tx },
    );
    return row!.id;
  });
  return readPriceList(id);
}

/** The header saved whole (name, kind, dates, times, rule), pinned to `version`. The currency changes only while the list has no rows. */
export async function updatePriceList(id: string, input: PriceListInput & { version?: number | null }, actor: PriceListActor): Promise<PriceListView> {
  await assertPriceEditAllowed("price.price_lists", actor.userId); // head-office lock (one guard)
  const listId = idOf(id);
  if (!listId || listId === "invalid") throw new NotFoundError("Price list");
  const clock = await todayOf();
  await withTransaction("price-lists.update", async (tx) => {
    const row = await listRecord(listId, tx, true);
    if (!row) throw new NotFoundError("Price list");
    pinnedVersion(row, input.version);
    const header = await checkedHeader({ ...input, currency: input.currency ?? row.currency }, clock.baseCurrency);
    await assertNameFree(tx, header.name, listId);
    if (header.currency !== row.currency) {
      const [rows] = await tx.select({ n: count() }).from(priceListItems).where(eq(priceListItems.priceListId, listId));
      if (Number(rows?.n ?? 0) > 0) throw new ConflictError("A price list with prices keeps its currency: make a new list for the other currency", { priceListRefusal: "currency_locked" });
    }
    await tx.update(priceLists).set({ ...header, version: row.version + 1, updatedBy: actor.userId, updatedAt: new Date() }).where(eq(priceLists._id, listId));
    await audit(
      actor.audit,
      {
        action: "UPDATE",
        resource: "priceList",
        resourceId: listId,
        resourceName: header.name,
        changes: {
          summary: `Price list ${header.name} saved`,
          before: { name: row.name, kind: row.kind, validFrom: row.validFrom, validTo: row.validTo, windows: row.windows, rulePercentOff: row.rulePercentOff, roundTo: row.roundTo },
          after: { name: header.name, kind: header.kind, validFrom: header.validFrom, validTo: header.validTo, windows: header.windows, rulePercentOff: header.rulePercentOff, roundTo: header.roundTo },
        },
      },
      { tx },
    );
  });
  return readPriceList(listId);
}

/** Turns a list on or off (never deleted). Pinned to `version`. */
export async function setPriceListStatus(id: string, input: { status: PriceListStatus; version?: number | null }, actor: PriceListActor): Promise<PriceListView> {
  await assertPriceEditAllowed("price.price_lists", actor.userId); // head-office lock (one guard)
  const listId = idOf(id);
  if (!listId || listId === "invalid") throw new NotFoundError("Price list");
  if (input?.status !== "active" && input?.status !== "off") problem("status", "Choose active or off");
  await withTransaction("price-lists.status", async (tx) => {
    const row = await listRecord(listId, tx, true);
    if (!row) throw new NotFoundError("Price list");
    pinnedVersion(row, input.version);
    if (row.status === input.status) return;
    await tx.update(priceLists).set({ status: input.status, version: row.version + 1, updatedBy: actor.userId, updatedAt: new Date() }).where(eq(priceLists._id, listId));
    await audit(
      actor.audit,
      {
        action: "STATUS_CHANGE",
        resource: "priceList",
        resourceId: listId,
        resourceName: row.name,
        changes: { summary: `Price list ${row.name} turned ${input.status === "active" ? "on" : "off"}`, before: { status: row.status }, after: { status: input.status } },
      },
      { tx },
    );
  });
  return readPriceList(listId);
}

/** A copy of a list's header, rows and rule, turned on, for nobody (assign it after); named "<name> copy" unless given. */
export async function duplicatePriceList(id: string, input: { name?: string | null }, actor: PriceListActor): Promise<PriceListView> {
  const listId = idOf(id);
  if (!listId || listId === "invalid") throw new NotFoundError("Price list");
  const source = await listRecord(listId, db);
  if (!source) throw new NotFoundError("Price list");
  const wanted = (input?.name ?? "").trim() || `${source.name} copy`.slice(0, PRICE_LIST_NAME_MAX);
  return createPriceList(
    {
      name: wanted,
      kind: source.kind,
      currency: source.currency,
      notes: source.notes,
      validFrom: source.validFrom ? String(source.validFrom) : null,
      validTo: source.validTo ? String(source.validTo) : null,
      windows: source.windows ?? [],
      start: { mode: "copy", fromId: listId },
    },
    actor,
  );
}

// ---------------------------------------------------------------------------------------------- who it is for

export interface PriceListAssignmentsInput {
  customerIds?: string[];
  groupIds?: string[];
  channels?: string[];
  branchIds?: string[];
  version?: number | null;
}

async function checkedTargets(executor: Executor, field: string, ids: readonly string[] | undefined, table: "customer" | "group" | "branch"): Promise<string[]> {
  const unique = [...new Set((ids ?? []).map((id) => idOf(id)))];
  if (unique.some((id) => !id || id === "invalid")) problem(field, "Not a valid id");
  const wanted = unique as string[];
  if (wanted.length > 1000) problem(field, "At most 1,000 at once");
  if (wanted.length === 0) return [];
  const found =
    table === "customer"
      ? await executor.select({ id: customers._id }).from(customers).where(inArray(customers._id, wanted))
      : table === "group"
        ? await executor.select({ id: customerGroups._id }).from(customerGroups).where(inArray(customerGroups._id, wanted))
        : await executor.select({ id: locations._id }).from(locations).where(inArray(locations._id, wanted));
  if (found.length !== wanted.length) problem(field, "One of them is not in this business");
  return wanted;
}

/**
 * Who a list is for, saved whole: the customers, customer groups, channels (`pos`, `portal`, `b2b`, `online`) and
 * branches given. One taken off is stamped as ended, not deleted. Pinned to `version`.
 */
export async function setPriceListAssignments(id: string, input: PriceListAssignmentsInput, actor: PriceListActor): Promise<PriceListView> {
  await assertPriceEditAllowed("price.price_lists", actor.userId); // head-office lock (one guard)
  const listId = idOf(id);
  if (!listId || listId === "invalid") throw new NotFoundError("Price list");
  await withTransaction("price-lists.assign", async (tx) => {
    const row = await listRecord(listId, tx, true);
    if (!row) throw new NotFoundError("Price list");
    pinnedVersion(row, input.version);
    const channels = [...new Set((input.channels ?? []).map((channel) => String(channel).trim().toLowerCase()))];
    if (channels.some((channel) => !(PRICE_LIST_CHANNELS as readonly string[]).includes(channel))) problem("channels", `Choose from ${PRICE_LIST_CHANNELS.join(", ")}`);
    const wanted = [
      ...(await checkedTargets(tx, "customerIds", input.customerIds, "customer")).map((target) => ({ kind: "customer" as const, target })),
      ...(await checkedTargets(tx, "groupIds", input.groupIds, "group")).map((target) => ({ kind: "group" as const, target })),
      ...channels.map((target) => ({ kind: "channel" as const, target })),
      ...(await checkedTargets(tx, "branchIds", input.branchIds, "branch")).map((target) => ({ kind: "branch" as const, target })),
    ];
    const live = await tx
      .select({ id: priceListAssignments._id, kind: priceListAssignments.kind, target: priceListAssignments.target })
      .from(priceListAssignments)
      .where(and(eq(priceListAssignments.priceListId, listId), isNull(priceListAssignments.removedAt)));
    const key = (entry: { kind: string; target: string }) => `${entry.kind}:${entry.target}`;
    const wantedKeys = new Set(wanted.map(key));
    const liveKeys = new Set(live.map(key));
    const gone = live.filter((entry) => !wantedKeys.has(key(entry)));
    const added = wanted.filter((entry) => !liveKeys.has(key(entry)));
    const now = new Date();
    if (gone.length) await tx.update(priceListAssignments).set({ removedAt: now, removedBy: actor.userId }).where(inArray(priceListAssignments._id, gone.map((entry) => entry.id)));
    if (added.length) await tx.insert(priceListAssignments).values(added.map((entry) => ({ priceListId: listId, kind: entry.kind, target: entry.target, assignedAt: now, assignedBy: actor.userId })));
    if (gone.length === 0 && added.length === 0) return;
    await tx.update(priceLists).set({ version: row.version + 1, updatedBy: actor.userId, updatedAt: now }).where(eq(priceLists._id, listId));
    await audit(
      actor.audit,
      {
        action: "UPDATE",
        resource: "priceList",
        resourceId: listId,
        resourceName: row.name,
        changes: { summary: `Price list ${row.name} assigned: ${added.length} added, ${gone.length} taken off`, before: { assigned: live.length }, after: { assigned: wanted.length } },
        metadata: { added, removed: gone.map((entry) => ({ kind: entry.kind, target: entry.target })) },
      },
      { tx },
    );
  });
  return readPriceList(listId);
}

// ---------------------------------------------------------------------------------------------- rows

export interface PriceListItemInput {
  productId: string;
  variantId?: string | null;
  /** The item's tiers whole; empty: the item comes off the list. */
  tiers: Array<{ minQty: number; price?: number | null; percentOff?: number | null }>;
}

async function checkedItem(executor: Executor, raw: PriceListItemInput, at: string) {
  const productId = idOf(raw?.productId);
  if (!productId || productId === "invalid") problem(`${at}.productId`, "Choose a product");
  const [product] = await executor.select({ id: products._id, name: products.name, kind: products.kind }).from(products).where(eq(products._id, productId)).limit(1);
  if (!product) problem(`${at}.productId`, "Choose a product");
  if (product.kind === "gift_card" || product.kind === "combo") problem(`${at}.productId`, `${product.name} is not priced by a list: a gift card sells at its value and a combo at its own price`);
  const variantId = idOf(raw.variantId);
  if (variantId === "invalid") problem(`${at}.variantId`, `Not a variant of ${product.name}`);
  if (variantId) {
    const [variant] = await executor.select({ id: productVariants._id }).from(productVariants).where(and(eq(productVariants._id, variantId), eq(productVariants.productId, productId))).limit(1);
    if (!variant) problem(`${at}.variantId`, `Not a variant of ${product.name}`);
  }
  const tiers = Array.isArray(raw.tiers) ? raw.tiers : problem(`${at}.tiers`, "Send the tiers as a list");
  if (tiers.length > 12) problem(`${at}.tiers`, "An item holds at most 12 quantity tiers");
  const seen = new Set<number>();
  const checked = tiers.map((tier, index) => {
    const here = `${at}.tiers.${index}`;
    const minQty = Number(tier?.minQty);
    if (!(Number.isFinite(minQty) && minQty > 0 && minQty < 1e12)) problem(`${here}.minQty`, "A tier starts above 0");
    if (seen.has(minQty)) problem(`${here}.minQty`, "Two tiers start at the same quantity");
    seen.add(minQty);
    const price = tier.price === null || tier.price === undefined ? null : Number(tier.price);
    const percentOff = tier.percentOff === null || tier.percentOff === undefined ? null : Number(tier.percentOff);
    if ((price === null) === (percentOff === null)) problem(`${here}.price`, "Give a price or a percent off, not both");
    if (price !== null && !(Number.isFinite(price) && price >= 0 && price < 1e15)) problem(`${here}.price`, "Enter a price of 0 or more");
    if (percentOff !== null && !(Number.isFinite(percentOff) && percentOff > 0 && percentOff <= 100)) problem(`${here}.percentOff`, "A percent off is more than 0 and at most 100");
    return { minQty, price, percentOff };
  });
  return { productId, variantId: variantId ?? null, tiers: checked };
}

async function writeItem(tx: Executor, listId: string, item: { productId: string; variantId: string | null; tiers: Array<{ minQty: number; price: number | null; percentOff: number | null }> }, now: Date): Promise<void> {
  await tx
    .delete(priceListItems)
    .where(and(eq(priceListItems.priceListId, listId), eq(priceListItems.productId, item.productId), item.variantId ? eq(priceListItems.variantId, item.variantId) : isNull(priceListItems.variantId)));
  if (item.tiers.length === 0) return;
  await tx.insert(priceListItems).values(item.tiers.map((tier) => ({ priceListId: listId, productId: item.productId, variantId: item.variantId, minQty: tier.minQty, price: tier.price, percentOff: tier.percentOff, createdAt: now, updatedAt: now })));
}

async function assertItemBudget(tx: Executor, listId: string): Promise<void> {
  const [rows] = await tx.select({ n: count() }).from(priceListItems).where(eq(priceListItems.priceListId, listId));
  if (Number(rows?.n ?? 0) > MAX_PRICE_LIST_ITEMS) throw new ConflictError(`A price list holds at most ${MAX_PRICE_LIST_ITEMS} prices`, { priceListRefusal: "item_limit" });
}

/** Saves some items' tiers whole (one transaction): the cell editor, the tiers sheet, the product's Quantity prices card, an import. */
export async function savePriceListItems(id: string, input: { items: PriceListItemInput[] }, actor: PriceListActor): Promise<{ saved: number; removed: number }> {
  await assertPriceEditAllowed("price.quantity_prices", actor.userId); // head-office lock (one guard)
  const listId = idOf(id);
  if (!listId || listId === "invalid") throw new NotFoundError("Price list");
  if (!Array.isArray(input?.items) || input.items.length === 0) problem("items", "Send at least one item");
  if (input.items.length > 1000) problem("items", "At most 1,000 items at once");
  return withTransaction("price-lists.items", async (tx) => {
    const row = await listRecord(listId, tx, true);
    if (!row) throw new NotFoundError("Price list");
    const seen = new Set<string>();
    const checked = [];
    for (const [index, raw] of input.items.entries()) {
      const item = await checkedItem(tx, raw, `items.${index}`);
      const key = `${item.productId}:${item.variantId ?? ""}`;
      if (seen.has(key)) problem(`items.${index}.productId`, "The same item twice");
      seen.add(key);
      checked.push(item);
    }
    const now = new Date();
    for (const item of checked) await writeItem(tx, listId, item, now);
    await assertItemBudget(tx, listId);
    await tx.update(priceLists).set({ updatedBy: actor.userId, updatedAt: now }).where(eq(priceLists._id, listId));
    const removed = checked.filter((item) => item.tiers.length === 0).length;
    await audit(
      actor.audit,
      {
        action: "UPDATE",
        resource: "priceList",
        resourceId: listId,
        resourceName: row.name,
        changes: { summary: `Changed ${checked.length} price${checked.length === 1 ? "" : "s"} on ${row.name}` },
        metadata: { items: checked.map((item) => ({ productId: item.productId, variantId: item.variantId, tiers: item.tiers })) },
      },
      { tx },
    );
    return { saved: checked.length - removed, removed };
  });
}

/**
 * The bulk bar: set the first tier's price of the items, or move it by a percent (from its price, else the shelf price). Other
 * tiers stay as they are. Items are `{productId, variantId}`.
 */
export async function bulkChangePriceListItems(
  id: string,
  input: { items: Array<{ productId: string; variantId?: string | null }>; mode: "set" | "adjust"; value: number },
  actor: PriceListActor,
): Promise<{ saved: number }> {
  await assertPriceEditAllowed("price.quantity_prices", actor.userId); // head-office lock (one guard)
  const listId = idOf(id);
  if (!listId || listId === "invalid") throw new NotFoundError("Price list");
  const value = Number(input?.value);
  if (input?.mode !== "set" && input?.mode !== "adjust") problem("mode", "Choose set or adjust");
  if (!Number.isFinite(value)) problem("value", "Enter a number");
  if (input.mode === "set" && value < 0) problem("value", "Enter a price of 0 or more");
  if (input.mode === "adjust" && (value <= -100 || value > 1000)) problem("value", "Adjust by more than -100% and at most 1000%");
  if (!Array.isArray(input.items) || input.items.length === 0 || input.items.length > 1000) problem("items", "Send 1 to 1,000 items");
  const rows: PriceListItemInput[] = [];
  await withTransaction("price-lists.bulk", async (tx) => {
    const list = await listRecord(listId, tx, true);
    if (!list) throw new NotFoundError("Price list");
    for (const [index, raw] of input.items.entries()) {
      const item = await checkedItem(tx, { ...raw, variantId: raw.variantId ?? null, tiers: [] }, `items.${index}`);
      const existing = await tx
        .select({ minQty: priceListItems.minQty, price: priceListItems.price, percentOff: priceListItems.percentOff })
        .from(priceListItems)
        .where(and(eq(priceListItems.priceListId, listId), eq(priceListItems.productId, item.productId), item.variantId ? eq(priceListItems.variantId, item.variantId) : isNull(priceListItems.variantId)))
        .orderBy(asc(priceListItems.minQty));
      const [shelf] = item.variantId
        ? await tx.select({ price: productVariants.price }).from(productVariants).where(eq(productVariants._id, item.variantId)).limit(1)
        : await tx.select({ price: products.price }).from(products).where(eq(products._id, item.productId)).limit(1);
      const first = existing[0];
      const basis = first?.price !== null && first?.price !== undefined ? Number(first.price) : Number(shelf?.price ?? 0);
      const price = input.mode === "set" ? quantizeToCurrency(value, list.currency) : quantizeToCurrency(basis * (1 + value / 100), list.currency);
      const others = existing.filter((tier) => Number(tier.minQty) !== Number(first?.minQty ?? 1));
      rows.push({
        productId: item.productId,
        variantId: item.variantId,
        tiers: [{ minQty: Number(first?.minQty ?? 1), price }, ...others.map((tier) => ({ minQty: Number(tier.minQty), price: num(tier.price), percentOff: num(tier.percentOff) }))],
      });
    }
  });
  const result = await savePriceListItems(listId, { items: rows }, actor);
  return { saved: result.saved };
}

/** Takes items off the list (they go back to the list's rule). */
export async function removePriceListItems(id: string, input: { items: Array<{ productId: string; variantId?: string | null }> }, actor: PriceListActor): Promise<{ removed: number }> {
  const result = await savePriceListItems(id, { items: (input?.items ?? []).map((item) => ({ productId: item.productId, variantId: item.variantId ?? null, tiers: [] })) }, actor);
  return { removed: result.removed };
}

// ---------------------------------------------------------------------------------------------- "Check a price"

export interface PriceCheckInput {
  customerId?: string | null;
  productId: string;
  variantId?: string | null;
  qty?: number;
  /** The branch; the business's first when none is given. */
  locationId?: string | null;
  channel?: string;
  /** The business day (YYYY-MM-DD) and minute of day to check; now when omitted. */
  day?: string | null;
  minute?: number | null;
}

export interface PriceCheckResult {
  /** One unit's price the till would charge. */
  price: number;
  /** "base", "group_price", "group_discount", "contract", "price_list" or the chain's own. */
  source: string;
  basePrice: number;
  currency: string;
  winner: { listId: string; name: string; level: PriceListMatch["level"]; minQty: number | null; via: PriceListMatch["via"] } | null;
  /** The other lists that priced it, cheaper or dearer, beaten by the winner or by a higher level. */
  beaten: Array<{ listId: string; name: string; level: PriceListMatch["level"]; price: number }>;
  contract: { contractId: string; lineId: string } | null;
}

/** What the till would charge, and which list won over which (COM-PL4 "Check a price"): the same `linePriceFor` the sale uses. */
export async function checkPrice(input: PriceCheckInput): Promise<PriceCheckResult> {
  const productId = idOf(input?.productId);
  if (!productId || productId === "invalid") problem("productId", "Choose a product");
  const variantId = idOf(input.variantId);
  if (variantId === "invalid") problem("variantId", "Not a variant of that product");
  const qty = input.qty === undefined || input.qty === null ? 1 : Number(input.qty);
  if (!(Number.isFinite(qty) && qty > 0)) problem("qty", "A quantity above 0");
  const clock = await todayOf();
  const executor = getDb();
  const [product] = await executor.select({ id: products._id, kind: products.kind, price: products.price }).from(products).where(eq(products._id, productId)).limit(1);
  if (!product) throw new NotFoundError("Product");
  let basePrice = Number(product.price);
  if (variantId) {
    const [variant] = await executor.select({ price: productVariants.price }).from(productVariants).where(and(eq(productVariants._id, variantId), eq(productVariants.productId, productId))).limit(1);
    if (!variant) problem("variantId", "Not a variant of that product");
    basePrice = Number(variant.price);
  }
  let locationId = idOf(input.locationId);
  if (locationId === "invalid") problem("locationId", "Not a valid branch");
  if (!locationId) {
    const [first] = await executor.select({ id: locations._id }).from(locations).orderBy(asc(locations._id)).limit(1);
    locationId = first?.id ?? null;
  }
  if (!locationId) problem("locationId", "The business has no branch yet");
  const customerId = idOf(input.customerId);
  if (customerId === "invalid") problem("customerId", "Not a valid customer");
  let groupId: string | null = null;
  let discountPercent = 0;
  if (customerId) {
    const [customer] = await executor.select({ groupId: customers.groupId }).from(customers).where(eq(customers._id, customerId)).limit(1);
    if (!customer) throw new NotFoundError("Customer");
    groupId = customer.groupId ?? null;
    if (groupId) {
      const [group] = await executor.select({ discountPercent: customerGroups.discountPercent }).from(customerGroups).where(eq(customerGroups._id, groupId)).limit(1);
      discountPercent = Number(group?.discountPercent ?? 0);
    }
  }
  const day = input.day ?? clock.day;
  if (!isDay(day)) problem("day", "Choose a day");
  const asked = Boolean(input.day) || (input.minute !== undefined && input.minute !== null);
  const now = priceListMomentOf(new Date(), clock.timeZone);
  const moment = asked ? { day, minute: Number(input.minute ?? now.minute) } : now;
  const channel = (input.channel ?? "pos").toLowerCase();
  const groupPriceRows = groupId
    ? await executor.select({ groupId: productGroupPrices.groupId, variantId: productGroupPrices.variantId, price: productGroupPrices.price }).from(productGroupPrices).where(and(eq(productGroupPrices.productId, productId), eq(productGroupPrices.groupId, groupId)))
    : [];
  const groupPrice = groupPriceRows.find((row) => (row.variantId ?? null) === variantId) ?? groupPriceRows.find((row) => (row.variantId ?? null) === null);
  const listPricing = await priceListPricingFor({ customerId, groupId, channel, locationId, currency: clock.baseCurrency, at: moment, productIds: [productId], executor });
  const contract = customerId ? await contractPricingFor(customerId, moment.day, executor) : null;
  const priceInput = {
    item: { productId, variantId: variantId ?? null, kind: product.kind, basePrice, groupPrices: groupPrice && groupId ? [{ groupId, price: Number(groupPrice.price) }] : null },
    qty,
    context: { channel, source: "direct", customerId: customerId ?? null, locationId },
    customer: customerId ? { groupId, discountPercent } : null,
    contract,
    currency: clock.baseCurrency,
    priceLists: listPricing,
  };
  const priced = linePriceFor(priceInput);
  const candidates = linePriceListCandidates(priceInput);
  const names = candidates.length ? await executor.select({ id: priceLists._id, name: priceLists.name }).from(priceLists).where(inArray(priceLists._id, candidates.map((candidate) => candidate.listId))) : [];
  const nameOf = (listId: string) => names.find((entry) => entry.id === listId)?.name ?? "";
  const winnerId = priced.priceList?.listId ?? null;
  return {
    price: priced.price,
    source: priced.source,
    basePrice,
    currency: clock.baseCurrency,
    winner: priced.priceList ? { listId: priced.priceList.listId, name: nameOf(priced.priceList.listId), level: priced.priceList.level, minQty: priced.priceList.minQty, via: priced.priceList.via } : null,
    beaten: candidates.filter((candidate) => candidate.listId !== winnerId).map((candidate) => ({ listId: candidate.listId, name: nameOf(candidate.listId), level: candidate.level, price: candidate.price })),
    contract: priced.contract,
  };
}
