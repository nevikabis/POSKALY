import "server-only";

import { and, arrayContains, asc, count, desc, eq, gt, gte, inArray, lt, ne, sql, type SQL } from "drizzle-orm";
import { byBytes, isUniqueViolation } from "@/lib/access/pg-helpers";
import { AuthorizationError, ConflictError, invalidValueError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { inBranches } from "@/lib/accounting/books-db";
import { pointsExpiryOf } from "@/lib/loyalty/points-expiry-rules";
import { tierRange, tierView, type TierView } from "@/lib/loyalty/tier-view";
import type { BadgeColour } from "@/lib/marketing/marketing-values";
import { buildSegmentWhere, segmentRulesOf, type SegmentViewer } from "@/lib/marketing/segments";
import { normalizeLoyaltySettings } from "@/lib/settings/sections/loyalty";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { isValidId } from "@/lib/ids";
import { countReferences } from "@/lib/locations/references";
import {
  normalizeEmail,
  normalizePartyAddress,
  normalizePartyPhone,
  normalizeTags,
} from "@/lib/parties/contact";
import { addPartyNote, listPartyNotes, type NoteAuthor, type PartyNoteRow } from "@/lib/parties/party-notes";
import { readPartyDefaults, type PartyDefaults } from "@/lib/parties/party-settings";
import { executorOf, partySearchCondition, writeSearchKeys, type InTx, type SearchKeysUpdate } from "@/lib/parties/party-store";
import { checkCustomerFields } from "@/lib/parties/party-validation";
import { nameSearchKeys, phoneSearchKeys } from "@/lib/parties/search-keys";
import { getDb } from "@/lib/pg/client";
import { customerBranchStats, customerGroups, customers, locations, users, type CustomerSource } from "@/lib/pg/schema";
import { sqlState, withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import {
  applySaveConsent,
  assertBusinessLanguage,
  birthdayColumns,
  consentAuditSides,
  type ConsentMove,
} from "@/lib/customers/customer-marketing";
import { birthdayText } from "@/lib/customers/customer-marketing-fields";
import type { CustomerBody, CustomerListQuery, CustomerPatch } from "@/lib/customers/customer-schemas";
import { findSameNameCustomers, sameNameConflict } from "@/lib/customers/customer-same-name";
import { groupPricingOf, type GroupPricingView } from "@/lib/customers/customer-group-pricing";
import { customerRecordOf, type CustomerRecord, type CustomerTableRow } from "@/lib/customers/customer-record";
// The salon client card.
import { assertPreferredStaff, customerProfileView, mergeCustomerProfile } from "@/lib/customers/salon-profile";
import type {
  CustomerBalancesView,
  CustomerDetail,
  CustomerListCounts,
  CustomerListRow,
  CustomerPurchaseFigures,
  CustomerRow,
  CustomerSaleView,
  CustomerStatusFilter,
} from "@/lib/customers/customer-types";

/**
 * Customers: the one writer of the `customers` table (and its search keys),
 * and the readers every screen and the till use.
 *
 * Customers belong to the business, not to a branch (owner, 2026-10-11: one
 * list): a customer who bought at one branch is found at every other, so the
 * branch scope that narrows sales and stock does not narrow this list (their
 * purchase history and statement, which T1 and G2 add to the customer's page,
 * are scoped). The branch a customer was first added at is recorded
 * (`createdLocationId`, `resolveCreatedLocation`) and filters the list.
 *
 * The rules main-app learned, kept:
 * - A phone number or an email names one customer. The back office's form is
 *   refused with the customer who already has it (409, so it can offer to
 *   open them); the till's quick add finds that customer instead
 *   (`upsertCustomer`), as main-app's `createPOSCustomer` did.
 * - Tags only ever merge in an import; a form replaces what it shows.
 * - A name is not unique, but the back office's add of a name someone already
 *   has is held (409 `same_name`, up to 5 of them named) until it is sent
 *   again with `confirmSameName`; two records of one person are joined with
 *   `mergeCustomers` (lib/customers/customer-merge.ts).
 * - Credit limits and tax exemption are money and tax: they move only for
 *   someone holding `customers.manage_credit`, whatever else they may edit.
 *
 * A customer and their search keys (`customer_search_keys`) are written in
 * one transaction, every time the name or the phone changes.
 */

export interface CustomerActor extends NoteAuthor {
  /** May set credit limits and tax exemption. */
  canManageCredit: boolean;
  /** The branches they work at: the branch a new customer is recorded at comes from it. */
  scope: LocationScope;
}

function balancesOf(customer: Pick<CustomerRecord, "balances">) {
  return {
    due: Number(customer.balances?.due ?? 0),
    storeCredit: Number(customer.balances?.storeCredit ?? 0),
    loyaltyPoints: Number(customer.balances?.loyaltyPoints ?? 0),
  };
}

/** What a customer's group badge shows (CRM P8). */
interface GroupBadge {
  name: string;
  colour: BadgeColour | null;
}

/** `loyalty`: the stored loyalty settings, for the tier (none while loyalty is off, CRM P7). */
function toRow(
  customer: CustomerRecord,
  groups: ReadonlyMap<string, GroupBadge>,
  locationNames: Map<string, string> = new Map(),
  loyalty?: unknown,
): CustomerRow & { balances: CustomerBalancesView } {
  const groupId = customer.groupId ?? null;
  const group = groupId ? groups.get(groupId) : undefined;
  const createdLocationId = customer.createdLocationId ?? null;
  return {
    id: customer._id,
    name: customer.name,
    phone: customer.phone ?? "",
    email: customer.email ?? "",
    company: customer.company ?? "",
    taxId: customer.taxId ?? "",
    groupId,
    groupName: group?.name ?? null,
    groupColour: group?.colour ?? null,
    tier: tierView(customer.loyaltyLifetimePoints, loyalty),
    lifetimePoints: customer.loyaltyLifetimePoints,
    taxExempt: customer.taxExempt === true,
    taxExemptReference: customer.taxExemptReference ?? "",
    taxExemptUntil: customer.taxExemptUntil ?? null,
    creditLimit: Number(customer.creditLimit ?? 0),
    paymentTermsDays: Number(customer.paymentTermsDays ?? 0),
    dueRemindersOff: customer.dueRemindersOff === true,
    balances: balancesOf(customer),
    tags: customer.tags ?? [],
    isActive: customer.isActive !== false,
    source: customer.source ?? "backoffice",
    createdLocationId,
    createdLocationName: createdLocationId ? (locationNames.get(createdLocationId) ?? null) : null,
    createdAt: new Date(customer.createdAt ?? 0).toISOString(),
    updatedAt: new Date(customer.updatedAt ?? 0).toISOString(),
  };
}

/**
 * `groups`: their group's name, discount and colour (`groupPricingOf`); a
 * group not in it reads as none. `loyalty` (the stored loyalty settings) adds
 * their tier for the till's badge (CRM P6); without it there is none.
 */
export function toSaleView(
  customer: CustomerRecord,
  groups: ReadonlyMap<string, GroupPricingView> = new Map(),
  loyalty?: unknown,
): CustomerSaleView {
  const group = customer.groupId ? groups.get(customer.groupId) : undefined;
  const pointsExpireAt = loyalty !== undefined ? pointsExpiryOf(customer, loyalty) : null;
  return {
    id: customer._id,
    name: customer.name,
    phone: customer.phone ?? "",
    email: customer.email ?? "",
    company: customer.company ?? "",
    taxId: customer.taxId ?? "",
    groupId: customer.groupId ?? null,
    groupName: group?.name ?? null,
    groupDiscountPercent: group?.discountPercent ?? 0,
    // CRM P8: only a coloured group adds it (none reads grey), so the view is otherwise as before.
    ...(group?.colour ? { groupColour: group.colour } : {}),
    ...(loyalty !== undefined ? { tier: tierView(customer.loyaltyLifetimePoints, loyalty) } : {}),
    // CRM 2 P33: the chip's "points expire" line; only while expiry is on, so the view is otherwise as before.
    ...(pointsExpireAt ? { pointsExpireAt } : {}),
    taxExempt: customer.taxExempt === true,
    taxExemptReference: customer.taxExemptReference ?? "",
    taxExemptUntil: customer.taxExemptUntil ?? null,
    creditLimit: Number(customer.creditLimit ?? 0),
    paymentTermsDays: Number(customer.paymentTermsDays ?? 0),
    balances: balancesOf(customer),
    isActive: customer.isActive !== false,
  };
}

const uniqueIds = (ids: ReadonlyArray<string | null | undefined>) => [...new Set(ids.filter((id): id is string => Boolean(id)))];

async function groupBadgesFor(ids: ReadonlyArray<string | null | undefined>): Promise<Map<string, GroupBadge>> {
  const unique = uniqueIds(ids);
  if (unique.length === 0) return new Map();
  const groups = await getDb()
    .select({ _id: customerGroups._id, name: customerGroups.name, colour: customerGroups.colour })
    .from(customerGroups)
    .where(inArray(customerGroups._id, unique));
  return new Map(groups.map((group) => [group._id, { name: group.name, colour: group.colour ?? null }]));
}

/** The stored loyalty settings, from the request's one settings read: the tier is worked out from them. */
async function loyaltySettingsNow(): Promise<unknown> {
  return (await getSettingsLean()).loyalty;
}

async function locationNamesFor(ids: ReadonlyArray<string | null | undefined>): Promise<Map<string, string>> {
  const unique = uniqueIds(ids);
  if (unique.length === 0) return new Map();
  const rows = await getDb().select({ _id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, unique));
  return new Map(rows.map((location) => [location._id, location.name]));
}

/** An id as stored (lower case), or null when it is not one: MongoDB read an ObjectId in either case. */
function storedId(id: string): string | null {
  return isValidId(id) ? id.toLowerCase() : null;
}

/** One customer as the record, or null. */
export async function readCustomerRecord(id: string, executor: Executor = getDb()): Promise<CustomerRecord | null> {
  const key = storedId(id);
  if (!key) return null;
  const [row] = await executor.select().from(customers).where(eq(customers._id, key)).limit(1);
  return row ? customerRecordOf(row) : null;
}

async function customerExists(executor: Executor, id: string): Promise<boolean> {
  const key = storedId(id);
  if (!key) return false;
  const [row] = await executor.select({ _id: customers._id }).from(customers).where(eq(customers._id, key)).limit(1);
  return Boolean(row);
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

function statusCondition(status: CustomerStatusFilter | undefined): SQL | undefined {
  switch (status) {
    case "active":
      return eq(customers.isActive, true);
    case "archived":
      return eq(customers.isActive, false);
    case "owing":
      return gt(customers.balanceDue, 0);
    case "credit":
      return gt(customers.balanceStoreCredit, 0);
    default:
      return undefined;
  }
}

/** The list's filter for a query, without its status (the tabs count each status). */
export function customerListFilter(
  query: Pick<CustomerListQuery, "search" | "groupId" | "tag" | "locationId">,
): SQL | undefined {
  const conditions: SQL[] = [];
  const search = query.search ? partySearchCondition("customer", query.search) : null;
  if (search) conditions.push(search);
  if (query.groupId) conditions.push(eq(customers.groupId, query.groupId.toLowerCase()));
  if (query.tag) conditions.push(arrayContains(customers.tags, [query.tag]));
  if (query.locationId) conditions.push(eq(customers.createdLocationId, query.locationId.toLowerCase()));
  return conditions.length > 0 ? and(...conditions) : undefined;
}

/** The list's filter with a status tab: the export reads the same rows. */
export function customerListCondition(
  query: Pick<CustomerListQuery, "search" | "groupId" | "tag" | "locationId" | "status">,
): SQL | undefined {
  return and(customerListFilter(query), statusCondition(query.status));
}

/**
 * The CRM columns' filters (docs/CRM_PLAN.md §4.3): a tier as one range on
 * the lifetime points (P9), refused while loyalty is off or for a tier the
 * settings do not have; consent per channel; the birthday month.
 */
export function customerCrmFilter(
  query: Pick<CustomerListQuery, "tier" | "smsConsent" | "emailConsent" | "birthdayMonth">,
  loyalty: unknown,
): SQL | undefined {
  const conditions: SQL[] = [];
  if (query.tier) {
    if (!normalizeLoyaltySettings(loyalty).enabled) {
      throw new ValidationError({ tier: ["Loyalty is switched off, so customers have no tier"] });
    }
    const range = tierRange(query.tier, loyalty);
    if (!range) throw new ValidationError({ tier: ["There is no tier of that name"] });
    conditions.push(gte(customers.loyaltyLifetimePoints, range.from));
    if (range.to !== null) conditions.push(lt(customers.loyaltyLifetimePoints, range.to));
  }
  if (query.smsConsent) conditions.push(eq(customers.smsConsent, query.smsConsent));
  if (query.emailConsent) conditions.push(eq(customers.emailConsent, query.emailConsent));
  if (query.birthdayMonth) conditions.push(eq(customers.birthdayMonth, query.birthdayMonth));
  return conditions.length > 0 ? and(...conditions) : undefined;
}

const SORTS = {
  createdAt: customers.createdAt,
  name: byBytes(customers.name),
  due: customers.balanceDue,
  storeCredit: customers.balanceStoreCredit,
  lifetimePoints: customers.loyaltyLifetimePoints,
} as const;

/** The sorts by what customers bought, at the viewer's branches (CRM P11). */
const PURCHASE_SORTS: ReadonlySet<string> = new Set(["spent", "lastVisit"]);

/**
 * Refuses a sort by what customers bought to someone who may not read sales
 * (CRM P11, as the Purchases tab): 403.
 */
export function assertPurchaseQueryAllowed(query: Pick<CustomerListQuery, "sortBy">, options: { purchases?: LocationScope | null }): void {
  if (!options.purchases && query.sortBy && PURCHASE_SORTS.has(query.sortBy)) {
    throw new AuthorizationError("What customers bought is for the sales readers");
  }
}

/**
 * Each customer's sales at the viewer's branches (CRM P10), summed from the
 * per-branch cache: the count, what they spent (voided sales left out) and
 * their last sale. `customerIds` narrows it to a page.
 */
function purchaseFigures(scope: LocationScope, customerIds?: readonly string[]) {
  return getDb()
    .select({
      customerId: customerBranchStats.customerId,
      count: sql<number>`sum(${customerBranchStats.salesCount})`.mapWith(Number).as("purchase_count"),
      spent: sql<number>`sum(${customerBranchStats.salesTotal})`.mapWith(Number).as("purchase_spent"),
      lastAt: sql<Date | null>`max(${customerBranchStats.lastSaleAt})`.mapWith(customerBranchStats.lastSaleAt).as("purchase_last_at"),
    })
    .from(customerBranchStats)
    .where(and(inBranches(scope, customerBranchStats.locationId), customerIds ? inArray(customerBranchStats.customerId, [...customerIds]) : undefined))
    .groupBy(customerBranchStats.customerId);
}

function figuresOf(values: { count?: unknown; spent?: unknown; lastAt?: unknown } | undefined): CustomerPurchaseFigures {
  const lastAt = values?.lastAt;
  return {
    count: Number(values?.count ?? 0),
    spent: Number(values?.spent ?? 0),
    lastAt: lastAt === null || lastAt === undefined ? null : new Date(lastAt as string | Date).toISOString(),
  };
}

/**
 * Refuses a look at every customer's dues to someone who may not read them:
 * the "owing" tab and the sort by what is owed answer 403 (Q1's owner
 * decision, `customerDuesReadable`).
 */
export function assertDuesQueryAllowed(
  query: Pick<CustomerListQuery, "status" | "sortBy">,
  options: { dues: boolean },
): void {
  if (options.dues) return;
  if (query.status === "owing" || query.sortBy === "due") {
    throw new AuthorizationError("Every customer's dues are for the finance readers");
  }
}

async function countCustomers(condition: SQL | undefined): Promise<number> {
  const [row] = await getDb().select({ n: count() }).from(customers).where(condition);
  return Number(row?.n ?? 0);
}

/**
 * The customer list. `dues: false` (someone who may not read every customer's
 * dues) leaves each row's due, the owing count and the owing tab out.
 * `purchases`, the viewer's branches when they may read sales (CRM P11),
 * adds what each customer bought there and its sorts; without it there are
 * none. Every row carries its badges: the tier (none while loyalty is off)
 * and the group's colour.
 */
/**
 * The list's segment filter (CRM §4.7): the customers a saved segment
 * matches today, as the viewer would count them (their branches only when
 * limited to some, P20). A segment that is gone is refused; one whose rules
 * need what the viewer may not read answers 403 (lib/marketing/segments.ts).
 */
export async function customerSegmentFilter(
  segmentId: string | undefined,
  viewer: SegmentViewer | undefined,
  loyalty: unknown,
): Promise<SQL | undefined> {
  if (!segmentId) return undefined;
  const rules = await segmentRulesOf(segmentId);
  if (rules === undefined) throw new ValidationError({ segmentId: ["There is no such segment"] });
  if (!viewer) throw new AuthorizationError("The segment filter needs to know who is looking");
  return buildSegmentWhere(rules, viewer, { loyalty });
}

export async function listCustomers(
  query: CustomerListQuery,
  options: { dues: boolean; purchases?: LocationScope | null; segmentViewer?: SegmentViewer },
): Promise<ListResult<CustomerListRow> & { counts: CustomerListCounts }> {
  assertDuesQueryAllowed(query, options);
  assertPurchaseQueryAllowed(query, options);
  const page = query.page ?? 1;
  const limit = query.limit ?? 20;
  const loyalty = await loyaltySettingsNow();
  const base = and(
    customerListFilter(query),
    customerCrmFilter(query, loyalty),
    await customerSegmentFilter(query.segmentId, options.segmentViewer, loyalty),
  );
  const filter = and(base, statusCondition(query.status));
  const sortBy = query.sortBy ?? "createdAt";
  const order = query.sortOrder === "asc" ? asc : desc;
  const scope = options.purchases ?? null;

  const readRows = async (): Promise<Array<{ row: CustomerTableRow; figures?: CustomerPurchaseFigures }>> => {
    if (scope && PURCHASE_SORTS.has(sortBy)) {
      // Sorted by what they bought: the sums joined in, so the page is the right one.
      const stats = purchaseFigures(scope).as("stats");
      const key = sortBy === "spent" ? sql`coalesce(${stats.spent}, 0)` : sql`${stats.lastAt}`;
      // Someone who never came is last either way.
      const direction = query.sortOrder === "asc" ? sql`asc nulls last` : sql`desc nulls last`;
      const found = await getDb()
        .select({ row: customers, count: stats.count, spent: stats.spent, lastAt: stats.lastAt })
        .from(customers)
        .leftJoin(stats, eq(stats.customerId, customers._id))
        .where(filter)
        .orderBy(sql`${key} ${direction}`, order(customers._id))
        .offset((page - 1) * limit)
        .limit(limit);
      return found.map(({ row, ...values }) => ({ row, figures: figuresOf(values) }));
    }
    const field = SORTS[sortBy as keyof typeof SORTS] ?? SORTS.createdAt;
    const found = await getDb()
      .select()
      .from(customers)
      .where(filter)
      .orderBy(order(field), order(customers._id))
      .offset((page - 1) * limit)
      .limit(limit);
    if (!scope || found.length === 0) return found.map((row) => ({ row }));
    // The page's own figures only.
    const sums = new Map((await purchaseFigures(scope, found.map((row) => row._id))).map((entry) => [entry.customerId, entry]));
    return found.map((row) => ({ row, figures: figuresOf(sums.get(row._id)) }));
  };

  const [rows, total, all, active, archived, owing, credit] = await Promise.all([
    readRows(),
    countCustomers(filter),
    countCustomers(base),
    countCustomers(and(base, statusCondition("active"))),
    countCustomers(and(base, statusCondition("archived"))),
    options.dues ? countCustomers(and(base, statusCondition("owing"))) : undefined,
    countCustomers(and(base, statusCondition("credit"))),
  ]);
  const records = rows.map(({ row }) => customerRecordOf(row));
  const [groups, locationNames] = await Promise.all([
    groupBadgesFor(records.map((row) => row.groupId)),
    locationNamesFor(records.map((row) => row.createdLocationId)),
  ]);
  const items = records.map((record, index): CustomerListRow => {
    const { row, figures } = rows[index]!;
    const item = toRow(record, groups, locationNames, loyalty);
    const crm = {
      smsConsent: row.smsConsent,
      emailConsent: row.emailConsent,
      birthdayMonth: row.birthdayMonth ?? null,
      birthdayDay: row.birthdayDay ?? null,
      ...(scope ? { purchases: figures ?? figuresOf(undefined) } : {}),
    };
    if (options.dues) return { ...item, ...crm };
    const { due: _due, ...balances } = item.balances;
    return { ...item, balances, ...crm };
  });
  return {
    ...listResult(items, page, limit, total),
    counts: { all, active, archived, credit, ...(options.dues ? { owing } : {}) },
  };
}

/** One customer with everything the page shows, or null. */
export async function getCustomer(id: string): Promise<CustomerDetail | null> {
  const customer = await readCustomerRecord(id);
  if (!customer) return null;
  const [groups, locationNames, creator, loyalty, profile] = await Promise.all([
    groupBadgesFor([customer.groupId]),
    locationNamesFor([customer.createdLocationId]),
    customer.createdBy
      ? getDb().select({ name: users.name }).from(users).where(eq(users.id, customer.createdBy)).limit(1)
      : Promise.resolve([]),
    loyaltySettingsNow(),
    customerProfileView(customer.profile),
  ]);
  return {
    ...toRow(customer, groups, locationNames, loyalty),
    address: customer.address && Object.keys(customer.address).length > 0 ? { ...customer.address } : null,
    createdByName: creator[0]?.name ?? null,
    // The salon client card with the preferred stylist's name; null: nothing said.
    profile,
  };
}

async function requireCustomer(id: string): Promise<CustomerRecord> {
  const customer = await readCustomerRecord(id);
  if (!customer) throw new NotFoundError("Customer");
  return customer;
}

/**
 * The customer a sale is rung up for, checked on the server (T1, L1, G2):
 * the shape the till keeps, or null when there is no such customer. Never
 * called for a walk-in: a walk-in sale has no customer.
 */
export async function findCustomerForSale(id: string, options: InTx = {}): Promise<CustomerSaleView | null> {
  const customer = await readCustomerRecord(id, executorOf(options));
  return customer ? toSaleView(customer, await groupPricingOf([customer.groupId])) : null;
}

/**
 * The customer a sale names by id, as the sale may be rung up for them: on file and not archived (400 otherwise). The
 * sale and a bill shown before it (lib/restaurant/tab-bill.ts) ask the same.
 */
export async function requireCustomerForSale(id: string): Promise<CustomerSaleView> {
  const customer = await findCustomerForSale(id);
  if (!customer) throw new ValidationError("Customer not found");
  if (!customer.isActive) throw new ValidationError("This customer is archived");
  return customer;
}

/** Several customers by id, for a list of sales or dues (G2's statements, R1's reports). */
export async function findCustomersByIds(ids: readonly string[]): Promise<Map<string, CustomerSaleView>> {
  const valid = uniqueIds(ids.map(storedId));
  if (valid.length === 0) return new Map();
  const rows = (await getDb().select().from(customers).where(inArray(customers._id, valid))).map(customerRecordOf);
  const groups = await groupPricingOf(rows.map((customer) => customer.groupId));
  return new Map(rows.map((customer) => [customer._id, toSaleView(customer, groups)]));
}

/** A sale view with the customer's tier added, for the till (CRM P6): the counter's quick add answers it. */
export async function withTier(view: CustomerSaleView): Promise<CustomerSaleView> {
  const key = storedId(view.id);
  if (!key) return view;
  const [[row], loyalty] = await Promise.all([
    getDb().select({ lifetime: customers.loyaltyLifetimePoints }).from(customers).where(eq(customers._id, key)).limit(1),
    loyaltySettingsNow(),
  ]);
  return row ? { ...view, tier: tierView(Number(row.lifetime), loyalty) } : view;
}

/** A customer's badges as of now, for a page that names them (a sale's customer, CRM P6), or null. */
export async function customerBadgesOf(id: string): Promise<{ tier: TierView | null; group: GroupBadge | null } | null> {
  const customer = await readCustomerRecord(id);
  if (!customer) return null;
  const [groups, loyalty] = await Promise.all([groupBadgesFor([customer.groupId]), loyaltySettingsNow()]);
  return {
    tier: tierView(customer.loyaltyLifetimePoints, loyalty),
    group: customer.groupId ? (groups.get(customer.groupId) ?? null) : null,
  };
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

interface NormalizedContact {
  phone?: string | null;
  email?: string | null;
}

/**
 * The phone and email as stored: undefined when the field was not sent,
 * null when it was sent blank (clear it), the normalized value otherwise.
 */
function normalizeContact(
  input: { phone?: string; email?: string },
  defaults: PartyDefaults,
  country?: string | null,
): NormalizedContact {
  const contact: NormalizedContact = {};
  if (input.phone !== undefined) {
    const raw = input.phone.trim();
    if (!raw) contact.phone = null;
    else {
      const phone = normalizePartyPhone(raw, { country, defaultCountry: defaults.defaultCountry });
      if (!phone) {
        throw new ValidationError({
          phone: [
            defaults.defaultCountry
              ? "Enter a valid phone number"
              : "Enter the phone number with its country code (+…)",
          ],
        });
      }
      contact.phone = phone;
    }
  }
  if (input.email !== undefined) {
    const raw = input.email.trim();
    if (!raw) contact.email = null;
    else {
      const email = normalizeEmail(raw);
      if (!email) throw new ValidationError({ email: ["Enter a valid email address"] });
      contact.email = email;
    }
  }
  return contact;
}

type ContactOwner = { field: "phone" | "email"; customer: { _id: string; name: string } };

/** Who already holds this phone or email, other than `exceptId`. */
async function findContactOwner(contact: NormalizedContact, exceptId?: string): Promise<ContactOwner | null> {
  const not = exceptId ? ne(customers._id, exceptId) : undefined;
  const holder = async (condition: SQL) => {
    const [row] = await getDb()
      .select({ _id: customers._id, name: customers.name })
      .from(customers)
      .where(and(condition, not))
      .limit(1);
    return row ?? null;
  };
  if (contact.phone) {
    const customer = await holder(eq(customers.phone, contact.phone));
    if (customer) return { field: "phone", customer };
  }
  if (contact.email) {
    const customer = await holder(eq(customers.email, contact.email));
    if (customer) return { field: "email", customer };
  }
  return null;
}

function contactConflict(owner: ContactOwner): ConflictError {
  return new ConflictError(
    owner.field === "phone"
      ? `${owner.customer.name} already has this phone number`
      : `${owner.customer.name} already has this email`,
    { field: owner.field, customerId: owner.customer._id, customerName: owner.customer.name },
  );
}

async function assertGroupExists(groupId: string | null | undefined): Promise<void> {
  if (!groupId) return;
  if (!isValidId(groupId)) throw invalidValueError("_id");
  const [group] = await getDb()
    .select({ _id: customerGroups._id })
    .from(customerGroups)
    .where(eq(customerGroups._id, groupId.toLowerCase()))
    .limit(1);
  if (!group) throw new ValidationError({ groupId: ["That group does not exist"] });
}

function assertCreditTerms(
  actor: CustomerActor,
  wanted: { creditLimit?: number; taxExempt?: boolean; taxExemptReference?: string; taxExemptUntil?: string | null; paymentTermsDays?: number },
  current: { creditLimit: number; taxExempt: boolean; taxExemptReference?: string; taxExemptUntil?: string | null; paymentTermsDays: number },
): void {
  const changesLimit = wanted.creditLimit !== undefined && wanted.creditLimit !== current.creditLimit;
  // G19/G7: the certificate and its last day are part of the exemption.
  const changesExempt =
    (wanted.taxExempt !== undefined && wanted.taxExempt !== current.taxExempt) ||
    (wanted.taxExemptReference !== undefined && wanted.taxExemptReference.trim() !== (current.taxExemptReference ?? "")) ||
    (wanted.taxExemptUntil !== undefined && (wanted.taxExemptUntil || null) !== (current.taxExemptUntil ?? null));
  const changesTerms = wanted.paymentTermsDays !== undefined && wanted.paymentTermsDays !== current.paymentTermsDays;
  if ((changesLimit || changesExempt || changesTerms) && !actor.canManageCredit) {
    throw new AuthorizationError("Setting a credit limit, payment terms or tax exemption needs the credit permission");
  }
}

type CustomerValues = Partial<typeof customers.$inferInsert>;

/**
 * The columns an input writes (null clears one, as `$unset` did) and the
 * search keys that follow the name and the phone.
 */
function fieldsFrom(input: CustomerPatch, contact: NormalizedContact, current?: Pick<CustomerRecord, "profile">): { values: CustomerValues; keys: SearchKeysUpdate } {
  const values: CustomerValues = {};
  const keys: SearchKeysUpdate = {};
  if (input.name !== undefined) {
    values.name = input.name.trim();
    keys.name = nameSearchKeys(values.name);
  }
  if (contact.phone !== undefined) {
    if (contact.phone) {
      values.phone = contact.phone;
      keys.phone = phoneSearchKeys(contact.phone);
    } else {
      values.phone = null;
      keys.phone = [];
    }
  }
  if (contact.email !== undefined) values.email = contact.email || null;
  for (const key of ["company", "taxId"] as const) {
    if (input[key] === undefined) continue;
    values[key] = input[key]!.trim() || null;
  }
  if (input.address !== undefined) {
    let address;
    try {
      address = normalizePartyAddress(input.address);
    } catch (error) {
      throw new ValidationError({ address: [(error as Error).message] });
    }
    values.address = address ?? null;
  }
  if (input.groupId !== undefined) values.groupId = input.groupId ? input.groupId.toLowerCase() : null;
  if (input.taxExempt !== undefined) values.taxExempt = input.taxExempt;
  if (input.taxExemptReference !== undefined) values.taxExemptReference = input.taxExemptReference.trim() || null;
  if (input.taxExemptUntil !== undefined) values.taxExemptUntil = input.taxExemptUntil || null;
  if (input.creditLimit !== undefined) values.creditLimit = input.creditLimit;
  if (input.paymentTermsDays !== undefined) values.paymentTermsDays = input.paymentTermsDays;
  if (input.tags !== undefined) values.tags = normalizeTags(input.tags);
  if (input.isActive !== undefined) values.isActive = input.isActive;
  if (input.birthday !== undefined) Object.assign(values, birthdayColumns(input.birthday));
  if (input.language !== undefined) values.language = input.language || null;
  // The salon card merges key by key (absent keeps, blank clears); nothing left is null.
  if (input.profile !== undefined) values.profile = mergeCustomerProfile(current?.profile, input.profile);
  return { values, keys };
}

/** The consent a form save ticks (`smsConsent`, `emailConsent`), by channel. */
function wantedConsent(input: Pick<CustomerPatch, "smsConsent" | "emailConsent">) {
  return {
    ...(input.smsConsent ? { sms: input.smsConsent } : {}),
    ...(input.emailConsent ? { email: input.emailConsent } : {}),
  };
}

/** A save's marketing fields for the activity log: the consent it moved, the birthday and the language it changed. */
function marketingAuditSides(
  before: Pick<CustomerRecord, "birthday" | "language">,
  after: Pick<CustomerRecord, "birthday" | "language">,
  moves: readonly ConsentMove[],
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const sides = consentAuditSides(moves);
  const result: { before: Record<string, unknown>; after: Record<string, unknown> } = { before: { ...sides.before }, after: { ...sides.after } };
  const birthdayBefore = birthdayText(before.birthday);
  const birthdayAfter = birthdayText(after.birthday);
  if (birthdayBefore !== birthdayAfter) {
    result.before.birthday = birthdayBefore || null;
    result.after.birthday = birthdayAfter || null;
  }
  if ((before.language ?? null) !== (after.language ?? null)) {
    result.before.language = before.language ?? null;
    result.after.language = after.language ?? null;
  }
  return result;
}

/** The schema's validators over what a write sets (`requireAll` for a new customer). */
function checked(values: CustomerValues, options: { requireAll?: boolean } = {}): CustomerValues {
  checkCustomerFields(values as Record<string, unknown>, options);
  return values;
}

/**
 * The branch a new customer is recorded at. Asked for: it must be one the
 * actor works at (403 otherwise) and exist. Not asked for: the actor's only
 * branch, else the default branch when they work there, else their first;
 * someone who works everywhere gets the default branch. Null only when the
 * business has no branch at all.
 */
export async function resolveCreatedLocation(scope: LocationScope, requested?: string | null): Promise<string | null> {
  if (requested) {
    const id = storedId(requested);
    if (!id) throw new ValidationError({ locationId: ["Not a valid branch"] });
    if (!canAccessLocation(scope, requested)) throw new AuthorizationError("You do not work at this branch");
    const [branch] = await getDb().select({ _id: locations._id }).from(locations).where(eq(locations._id, id)).limit(1);
    if (!branch) throw new ValidationError({ locationId: ["That branch does not exist"] });
    return id;
  }
  const mine = scope.locationIds?.filter((id) => isValidId(id)) ?? null;
  if (mine && mine.length === 1) return mine[0]!.toLowerCase();
  const [fallback] = await getDb().select({ _id: locations._id }).from(locations).where(eq(locations.isDefault, true)).limit(1);
  if (!mine) return fallback?._id ?? null;
  if (fallback && mine.includes(fallback._id)) return fallback._id;
  return mine.length > 0 ? mine[0]!.toLowerCase() : null;
}

/**
 * Inserts a customer and their search keys in `tx`; returns the id. The
 * keys are the schema's hook's: the name's, and the phone's when there is one.
 */
async function insertCustomer(executor: Executor, values: CustomerValues & { name: string }): Promise<string> {
  const now = new Date();
  const [row] = await executor
    .insert(customers)
    .values({ ...values, createdAt: now, updatedAt: now })
    .returning({ _id: customers._id });
  const id = row!._id;
  await writeSearchKeys(executor, "customer", id, {
    name: nameSearchKeys(values.name),
    phone: phoneSearchKeys(values.phone ?? undefined),
  });
  return id;
}

/**
 * Writes an edit's columns and, when the name or phone moved, its search
 * keys, in one transaction; `then` runs in it afterwards (the save's consent,
 * which reads the new phone and email).
 */
async function updateCustomerRow(
  id: string,
  values: CustomerValues,
  keys: SearchKeysUpdate,
  label: string,
  then?: (tx: Tx) => Promise<void>,
): Promise<CustomerRecord | null> {
  return withTransaction(label, async (tx) => {
    const [row] =
      Object.keys(values).length > 0
        ? await tx.update(customers).set(values).where(eq(customers._id, id)).returning()
        : await tx.select().from(customers).where(eq(customers._id, id)).limit(1);
    if (!row) return null;
    await writeSearchKeys(tx, "customer", id, keys);
    if (then) await then(tx);
    return customerRecordOf(row);
  });
}

/**
 * "Add customer" from the back office. A phone or an email someone else
 * already has is refused with who has it (409, `details.customerId`).
 */
export async function createCustomer(
  input: CustomerBody,
  actor: CustomerActor,
  options: { source?: CustomerSource; clientKey?: string | null } = {},
): Promise<CustomerDetail> {
  const defaults = await readPartyDefaults();
  const contact = normalizeContact(input, defaults, input.address?.country);
  const owner = await findContactOwner(contact);
  if (owner) throw contactConflict(owner);
  assertCreditTerms(actor, input, { creditLimit: 0, taxExempt: false, paymentTermsDays: 0 });
  await assertGroupExists(input.groupId);
  await assertBusinessLanguage(input.language);
  await assertPreferredStaff(input.profile?.preferredStaffId);
  const createdLocationId = await resolveCreatedLocation(actor.scope, input.locationId);
  // Gap A: a name someone already has is held (soft, 409 `same_name`) until
  // the form sends it again with `confirmSameName`; checked last, so a hard
  // refusal above is what the form sees first.
  if (!input.confirmSameName) {
    const sameName = await findSameNameCustomers(input.name);
    if (sameName.length > 0) throw sameNameConflict(sameName);
  }

  const { values } = fieldsFrom(input, contact);
  const fields = checked(
    {
      ...values,
      source: options.source ?? "backoffice",
      createdBy: storedId(actor.id),
      createdLocationId,
    },
    { requireAll: true },
  ) as CustomerValues & { name: string };
  const note = input.note?.trim();
  let createdId: string;
  try {
    // The customer, their keys and their first note: all or none, so a note
    // that fails leaves no customer behind for the retry to add a second time.
    createdId = await withTransaction("customer.create", async (tx) => {
      const id = await insertCustomer(tx, fields);
      // §4.2: the form's "agrees to offers" ticks, as the customer gave them in the shop.
      await applySaveConsent(tx, { customerId: id, wanted: wantedConsent(input), source: "in_store", note: input.consentNote, actor });
      if (note) await addCustomerNote(id, note, actor, options.clientKey ? `${options.clientKey}:note` : null, { tx });
      return id;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const raced = await findContactOwner(contact);
      if (raced) throw contactConflict(raced);
    }
    throw error;
  }
  return (await getCustomer(createdId))!;
}

/** What a till typed for a customer, checked and as it is stored: a name, and a phone or an email (one at least). */
async function namedCustomerOf(input: { name: string; phone?: string; email?: string }): Promise<{ name: string; contact: NormalizedContact }> {
  const name = input.name.trim();
  if (!name) throw new ValidationError({ name: ["Customer name is required"] });
  const contact = normalizeContact({ phone: input.phone, email: input.email }, await readPartyDefaults());
  if (!contact.phone && !contact.email) {
    throw new ValidationError({ phone: ["Enter a phone number or an email for the customer"] });
  }
  return { name, contact };
}

async function oneCustomer(condition: SQL): Promise<CustomerRecord | null> {
  const [row] = await getDb().select().from(customers).where(condition).limit(1);
  return row ? customerRecordOf(row) : null;
}

/** The customer on file for what a till typed: by the offline client id first, then the phone, then the email. */
async function matchNamedCustomer(contact: NormalizedContact, clientRequestId: string | undefined): Promise<CustomerRecord | null> {
  if (clientRequestId) {
    const byClient = await oneCustomer(eq(customers.clientRequestId, clientRequestId));
    if (byClient) return byClient;
  }
  if (contact.phone) {
    const byPhone = await oneCustomer(eq(customers.phone, contact.phone));
    if (byPhone) return byPhone;
  }
  if (contact.email) {
    const byEmail = await oneCustomer(eq(customers.email, contact.email));
    if (byEmail) return byEmail;
  }
  return null;
}

/**
 * The customer a sale naming a new one at the counter will be rung up for, without making anyone: `upsertCustomer`'s
 * own checks and its own match. Null: nobody on file yet, the sale will make them. A bill shown before the sale
 * (lib/restaurant/tab-bill.ts) prices for whom the sale will.
 */
export async function findNamedCustomer(input: { name: string; phone?: string; email?: string; clientRequestId?: string }): Promise<CustomerSaleView | null> {
  const { contact } = await namedCustomerOf(input);
  const existing = await matchNamedCustomer(contact, input.clientRequestId);
  return existing ? toSaleView(existing, await groupPricingOf([existing.groupId])) : null;
}

/**
 * Find or make a customer by phone or email: the till's quick add (a name and
 * a number is enough) and an offline till's replayed `customer_create`.
 *
 * Looked up by the offline client id first, then the phone, then the email.
 * A customer found is returned as they are, with only their blanks filled
 * (an email or a phone nobody else holds): a name typed at the counter never
 * renames someone the business already knows — nor moves the branch they
 * were first added at. A new one is recorded at `locationId` (the till's
 * branch; T1 passes it), checked against the actor's scope.
 */
export async function upsertCustomer(
  input: {
    name: string;
    phone?: string;
    email?: string;
    clientRequestId?: string;
    locationId?: string | null;
    /** The till's "agrees to offers" ticks (§4.2), for the number and the email typed. */
    smsConsent?: boolean;
    emailConsent?: boolean;
    /** When they were ticked: an offline till's own time. */
    consentAt?: string;
  },
  actor: NoteAuthor & { scope: LocationScope },
  options: { source?: CustomerSource } = {},
): Promise<{ customer: CustomerSaleView; created: boolean; consent: ConsentMove[] }> {
  const { name, contact } = await namedCustomerOf(input);
  const find = () => matchNamedCustomer(contact, input.clientRequestId);

  const fillBlanks = async (customer: CustomerRecord): Promise<CustomerRecord> => {
    const values: CustomerValues = {};
    const keys: SearchKeysUpdate = {};
    if (!customer.phone && contact.phone && !(await oneCustomer(eq(customers.phone, contact.phone)))) {
      values.phone = contact.phone;
      keys.phone = phoneSearchKeys(contact.phone);
    }
    if (!customer.email && contact.email && !(await oneCustomer(eq(customers.email, contact.email)))) {
      values.email = contact.email;
    }
    if (Object.keys(values).length === 0) return customer;
    try {
      return (await updateCustomerRow(customer._id, values, keys, "customer.fill")) ?? customer;
    } catch (error) {
      // Taken by someone else a moment ago: the customer stays as they were.
      if (isUniqueViolation(error)) return customer;
      throw error;
    }
  };

  // The till's ticks (source `pos`). Given only for the number or the email
  // typed, so a customer found by their email whose number on file is another
  // one is not agreed for that number. Lenient: a tick the rules refuse (they
  // asked for no more offers, and a till takes no note) leaves them as they are.
  const at = input.consentAt ? new Date(Math.min(Date.parse(input.consentAt), Date.now())) : undefined;
  const tillConsent = (tx: Tx, customer: Pick<CustomerRecord, "_id" | "phone" | "email">) =>
    applySaveConsent(tx, {
      customerId: customer._id,
      wanted: {
        ...(input.smsConsent && contact.phone && customer.phone === contact.phone ? { sms: "subscribed" as const } : {}),
        ...(input.emailConsent && contact.email && customer.email === contact.email ? { email: "subscribed" as const } : {}),
      },
      source: "pos",
      actor,
      ...(at ? { at } : {}),
      lenient: true,
    });
  const ticked = input.smsConsent === true || input.emailConsent === true;

  const existing = await find();
  if (existing) {
    const kept = await fillBlanks(existing);
    const consent = ticked ? await withTransaction("customer.consent", (tx) => tillConsent(tx, kept)) : [];
    const current = consent.length > 0 ? ((await readCustomerRecord(kept._id)) ?? kept) : kept;
    return { customer: toSaleView(current, await groupPricingOf([current.groupId])), created: false, consent };
  }
  const createdLocationId = await resolveCreatedLocation(actor.scope, input.locationId);
  try {
    const fields = checked(
      {
        createdLocationId,
        name,
        ...(contact.phone ? { phone: contact.phone } : {}),
        ...(contact.email ? { email: contact.email } : {}),
        ...(input.clientRequestId ? { clientRequestId: input.clientRequestId } : {}),
        source: options.source ?? "pos",
        createdBy: storedId(actor.id),
      },
      { requireAll: true },
    ) as CustomerValues & { name: string };
    let consent: ConsentMove[] = [];
    const id = await withTransaction("customer.quick_add", async (tx) => {
      const made = await insertCustomer(tx, fields);
      if (ticked) consent = await tillConsent(tx, { _id: made, phone: fields.phone ?? undefined, email: fields.email ?? undefined });
      return made;
    });
    return { customer: toSaleView((await readCustomerRecord(id))!), created: true, consent };
  } catch (error) {
    // The same customer made a moment ago, by another till or this one's retry.
    if (isUniqueViolation(error)) {
      const raced = await find();
      if (raced) return { customer: toSaleView(raced, await groupPricingOf([raced.groupId])), created: false, consent: [] };
    }
    throw error;
  }
}

/** An edit from the customer's page. Blank text clears a field; absent keeps it. */
export async function updateCustomer(
  id: string,
  input: CustomerPatch,
  actor: CustomerActor,
): Promise<{
  before: CustomerDetail;
  after: CustomerDetail;
  /** The consent, birthday and language the save changed, for the activity log (the detail does not carry them). */
  marketing: { before: Record<string, unknown>; after: Record<string, unknown> };
}> {
  const current = await requireCustomer(id);
  const before = (await getCustomer(id))!;
  const defaults = await readPartyDefaults();
  const country = input.address?.country ?? current.address?.country ?? null;
  const contact = normalizeContact(input, defaults, country);
  const owner = await findContactOwner(contact, current._id);
  if (owner) throw contactConflict(owner);
  assertCreditTerms(actor, input, {
    creditLimit: Number(current.creditLimit ?? 0),
    taxExempt: current.taxExempt === true,
    taxExemptReference: current.taxExemptReference ?? "",
    taxExemptUntil: current.taxExemptUntil ?? null,
    paymentTermsDays: Number(current.paymentTermsDays ?? 0),
  });
  if (input.groupId) await assertGroupExists(input.groupId);
  await assertBusinessLanguage(input.language);
  await assertPreferredStaff(input.profile?.preferredStaffId);

  const { values, keys } = fieldsFrom(input, contact, current);
  const dueReminders = dueRemindersChange(input, current);
  if (dueReminders) values.dueRemindersOff = dueReminders.off;
  // §4.2: a new number (address) starts its channel again at "not asked",
  // unless this very save ticks that the new one's owner agrees.
  const addressChanged = {
    sms: contact.phone !== undefined && (contact.phone ?? null) !== (current.phone ?? null),
    email: contact.email !== undefined && (contact.email ?? null) !== (current.email ?? null),
  };
  const wanted = wantedConsent(input);
  let moves: ConsentMove[] = [];
  if (Object.keys(values).length > 0 || addressChanged.sms || addressChanged.email || Object.keys(wanted).length > 0) {
    try {
      await updateCustomerRow(current._id, checked(values), keys, "customer.update", async (tx) => {
        moves = await applySaveConsent(tx, {
          customerId: current._id,
          wanted,
          addressChanged,
          source: "in_store",
          note: input.consentNote,
          actor,
        });
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        const raced = await findContactOwner(contact, current._id);
        if (raced) throw contactConflict(raced);
      }
      throw error;
    }
  }
  const saved = (await readCustomerRecord(current._id)) ?? current;
  const marketing = marketingAuditSides(current, saved, moves);
  if (dueReminders) {
    // The tick itself is in the detail on both sides; its note only here.
    marketing.before.dueRemindersNote = null;
    marketing.after.dueRemindersNote = dueReminders.note;
  }
  return { before, after: (await getCustomer(id))!, marketing };
}

/**
 * CRM 2 P25: "no due reminders" moved by this save, with its note; null when
 * it stays as it was. Ticking it needs a note (why this customer is not
 * chased: a relative, a trusted wholesaler); clearing it takes one if given.
 */
function dueRemindersChange(input: CustomerPatch, current: CustomerRecord): { off: boolean; note: string | null } | null {
  if (input.dueRemindersOff === undefined || input.dueRemindersOff === current.dueRemindersOff) return null;
  const note = input.dueRemindersNote?.trim() || null;
  if (input.dueRemindersOff && !note) {
    throw new ValidationError({ dueRemindersNote: ["Say why this customer gets no due reminders"] });
  }
  return { off: input.dueRemindersOff, note };
}

function historyConflict(references: Record<string, number>): ConflictError | null {
  const kinds = Object.entries(references).filter(([, count]) => count > 0);
  if (kinds.length === 0) return null;
  return new ConflictError(
    `This customer has history (${kinds.map(([kind, count]) => `${count} ${kind}`).join(", ")}). Archive them instead.`,
    { references },
  );
}

/**
 * Deletes a customer nothing refers to: no notes, no store credit, no sale,
 * no receipt (any table whose foreign key names a customer counts, found from
 * the schema, lib/locations/references.ts). Anyone with history is archived
 * instead (`isActive: false`).
 */
export async function deleteCustomer(id: string): Promise<CustomerDetail> {
  const customer = await requireCustomer(id);
  const detail = (await getCustomer(id))!;
  const refusal = historyConflict(await countReferences("Customer", customer._id));
  if (refusal) throw refusal;
  try {
    // Their search keys go with them (ON DELETE CASCADE).
    await getDb().delete(customers).where(eq(customers._id, customer._id));
  } catch (error) {
    // Something came to name them between the count and the delete.
    if (sqlState(error) === "23503") {
      const raced = historyConflict(await countReferences("Customer", customer._id));
      if (raced) throw raced;
    }
    throw error;
  }
  return detail;
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

export async function addCustomerNote(
  id: string,
  body: string,
  author: NoteAuthor,
  clientKey?: string | null,
  options: InTx = {},
): Promise<PartyNoteRow> {
  return addPartyNote({
    party: "customer",
    partyId: id,
    exists: (executor) => customerExists(executor, id),
    body,
    author,
    clientKey,
    noun: "Customer",
    tx: options.tx,
  });
}

export async function listCustomerNotes(id: string): Promise<PartyNoteRow[]> {
  return listPartyNotes({ party: "customer", partyId: id });
}

/** Tags in use, most used first, for the list's tag filter. */
export async function listCustomerTags(limit = 100): Promise<string[]> {
  const result = await getDb().execute<{ tag: string }>(
    sql`select t.tag from ${customers} cross join lateral unnest(${customers.tags}) as t(tag)
        group by t.tag order by count(*) desc, t.tag collate "C" asc limit ${limit}`,
  );
  return result.rows.map((row) => row.tag);
}
