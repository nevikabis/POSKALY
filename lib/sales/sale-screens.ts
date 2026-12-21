import "server-only";

import * as z from "zod";
import { and, asc, desc, eq, inArray, isNotNull, sql, type AnyColumn } from "drizzle-orm";
import { byBytes } from "@/lib/access/pg-helpers";
import type { LocationScope } from "@/lib/access/scope";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { idOf, inBranches } from "@/lib/accounting/books-db";
import { businessDaysOf } from "@/lib/accounting/journal-read";
import { dayEnd, dayStart } from "@/lib/dates/business-time";
import { parseNumberRange } from "@/lib/filters/number-range";
import { isValidId } from "@/lib/ids";
import { db } from "@/lib/pg/client";
import { locations, registers, registerSessions, saleReturns, sales, users } from "@/lib/pg/schema";
import type { RegisterSessionListQuery } from "@/lib/pos/register-session";
import type { ReturnListFilterQuery, SaleListQuery } from "@/lib/sales/sale-read";
import { EXCHANGE_STATUSES, REFUND_METHODS, RETURN_CONDITIONS, RETURN_REASONS, SALE_CHANNELS, SALE_PAYMENT_STATUSES, SALE_STATUSES, SESSION_COUNT_RESULTS } from "@/lib/sales/sale-types";
import { TENDER_KINDS } from "@/lib/settings/sections/tenders";

/**
 * What the back-office sales screens read from the URL and the branch
 * options their filters offer. The pages parse with `parsePageQuery`, run
 * the same list functions the API routes run, and stream the rows to a
 * DataTable driven by `useListNavigation`.
 */

/** What narrows the sales list, and so its export. */
export const SalesFilterSchema = z.object({
  search: z.string().max(200).optional(),
  channel: z.enum(SALE_CHANNELS).optional(),
  status: z.enum([...SALE_STATUSES, "open_due", "all"]).optional(),
  paymentStatus: z.enum(SALE_PAYMENT_STATUSES).optional(),
  method: z.enum(TENDER_KINDS).optional(),
  location: z.string().max(64).optional(),
  register: z.string().max(64).optional(),
  cashier: z.string().max(64).optional(),
  customer: z.string().max(64).optional(),
  /** The period picker's value (lib/dates/date-filter.ts): a preset id or two days joined by `_`. */
  date: z.string().max(40).optional(),
  /** The total's range (lib/filters/number-range.ts): `100_500`, `100_` or `_500`. */
  total: z.string().max(40).optional(),
  /** Restrict Sales History and its exports to sales settled from a kiosk order. */
  kioskOnly: z.enum(["true"]).optional(),
});

export const SalesPageQuerySchema = SalesFilterSchema.extend({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/** What narrows the returns list, and so its export. */
export const ReturnsFilterSchema = z.object({
  search: z.string().max(200).optional(),
  location: z.string().max(64).optional(),
  date: z.string().max(40).optional(),
  method: z.enum([...REFUND_METHODS, "all"]).optional(),
  reason: z.enum([...RETURN_REASONS, "all"]).optional(),
  condition: z.enum([...RETURN_CONDITIONS, "all"]).optional(),
  exchange: z.enum([...EXCHANGE_STATUSES, "all"]).optional(),
  cashier: z.string().max(64).optional(),
  /** The refund's range (lib/filters/number-range.ts): `100_500`, `100_` or `_500`. */
  amount: z.string().max(40).optional(),
});

export const ReturnsPageQuerySchema = ReturnsFilterSchema.extend({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/** What narrows the register sessions list, and so its export. */
export const SessionsFilterSchema = z.object({
  search: z.string().max(200).optional(),
  status: z.enum(["open", "closed", "all"]).optional(),
  location: z.string().max(64).optional(),
  register: z.string().max(64).optional(),
  /** The period picker's value (lib/dates/date-filter.ts), read as the day the drawer was opened. */
  date: z.string().max(40).optional(),
  openedBy: z.string().max(64).optional(),
  closedBy: z.string().max(64).optional(),
  result: z.enum([...SESSION_COUNT_RESULTS, "all"]).optional(),
});

export const SessionsPageQuerySchema = SessionsFilterSchema.extend({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export interface BranchOption {
  _id: string;
  name: string;
}

/** The active branches inside the viewer's scope, for a filter. */
export async function branchOptions(scope: LocationScope): Promise<BranchOption[]> {
  const rows = await db
    .select({ _id: locations._id, name: locations.name })
    .from(locations)
    .where(and(eq(locations.isActive, true), inBranches(scope, locations._id)))
    .orderBy(desc(locations.isDefault), asc(byBytes(locations.name)));
  return rows.map((row) => ({ _id: String(row._id), name: row.name }));
}

/** People by id as a filter lists them, by name (`name`, else their email). */
async function peopleOptions(ids: readonly unknown[]): Promise<CashierOption[]> {
  const valid = [...new Set(ids.filter(Boolean).map(String))].filter((id) => isValidId(id)).map(idOf);
  if (valid.length === 0) return [];
  const rows = await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, valid));
  return rows.map((user) => ({ _id: user.id, name: user.name || user.email || "" })).sort((a, b) => a.name.localeCompare(b.name));
}

/** The distinct values of a column over the viewer's branches' rows (Mongo `distinct`). */
async function distinctIn(column: AnyColumn, locationColumn: AnyColumn, table: typeof sales | typeof saleReturns | typeof registerSessions, scope: LocationScope) {
  const rows = await db.selectDistinct({ value: sql<string | null>`${column}` }).from(table).where(inBranches(scope, locationColumn));
  return rows.map((row) => row.value);
}

/** "all" (the DataTable's no-filter value) reads as absent. */
export function filterValue<T extends string>(value?: T): Exclude<T, "all"> | undefined {
  return value && value !== "all" ? (value as Exclude<T, "all">) : undefined;
}

/**
 * The instants a returns `date` filter stands for: the first moment of its
 * first business day to the start of the day after its last. A bare list, or
 * "all", has no window.
 */
export function returnDateWindow(value: string | undefined, now: Date, timezone: string): { from?: Date; to?: Date } {
  const days = businessDaysOf(value, now, timezone);
  if (!days) return {};
  return { from: dayStart(days.from, timezone), to: new Date(dayEnd(days.to, timezone).getTime() + 1) };
}

/** The returns list's URL (or its export's) as the query `returnListFilter` reads. */
export async function returnFilterQuery(query: z.infer<typeof ReturnsFilterSchema>, now = new Date()): Promise<ReturnListFilterQuery> {
  const { timezone } = await accountingContext();
  const amount = parseNumberRange(query.amount);
  return {
    search: query.search,
    locationId: filterValue(query.location),
    cashierId: filterValue(query.cashier),
    method: filterValue(query.method),
    reason: filterValue(query.reason),
    condition: filterValue(query.condition),
    exchange: filterValue(query.exchange),
    minAmount: amount?.min,
    maxAmount: amount?.max,
    ...returnDateWindow(query.date, now, timezone),
  };
}

export interface CashierOption {
  _id: string;
  name: string;
}

/** Who took the returns inside the viewer's branches, for a filter. */
export async function returnCashierOptions(scope: LocationScope): Promise<CashierOption[]> {
  return peopleOptions(await distinctIn(saleReturns.cashierId, saleReturns.locationId, saleReturns, scope));
}

/** The sales list's URL (or its export's) as the query `saleListFilter` reads; "all" and unusable values read as absent. */
export async function saleFilterQuery(query: z.infer<typeof SalesFilterSchema>, now = new Date()): Promise<Omit<SaleListQuery, "page" | "limit">> {
  const { timezone } = await accountingContext();
  const total = parseNumberRange(query.total);
  return {
    search: query.search,
    channel: query.channel,
    status: filterValue(query.status),
    paymentStatus: query.paymentStatus,
    method: query.method,
    locationId: filterValue(query.location),
    registerId: filterValue(query.register),
    cashierId: filterValue(query.cashier),
    customerId: filterValue(query.customer),
    kioskOnly: query.kioskOnly === "true",
    minTotal: total?.min,
    maxTotal: total?.max,
    // The same business-day window the returns list reads.
    ...returnDateWindow(query.date, now, timezone),
  };
}

/** The register sessions list's URL (or its export's) as the query `registerSessionListFilter` reads. */
export async function sessionFilterQuery(
  query: z.infer<typeof SessionsFilterSchema>,
  now = new Date(),
): Promise<Pick<RegisterSessionListQuery, "locationId" | "registerId" | "status" | "from" | "to" | "openedBy" | "closedBy" | "result" | "search">> {
  const { timezone } = await accountingContext();
  return {
    search: query.search,
    status: filterValue(query.status) as "open" | "closed" | undefined,
    locationId: filterValue(query.location),
    registerId: filterValue(query.register),
    openedBy: filterValue(query.openedBy),
    closedBy: filterValue(query.closedBy),
    result: filterValue(query.result),
    // The day the drawer was opened, on the business's calendar: the window the sales and returns lists read.
    ...returnDateWindow(query.date, now, timezone),
  };
}

/** Who opened or closed a drawer inside the viewer's branches, for a filter. */
export async function sessionUserOptions(scope: LocationScope): Promise<CashierOption[]> {
  const [openers, closers] = await Promise.all([
    distinctIn(registerSessions.openedBy, registerSessions.locationId, registerSessions, scope),
    distinctIn(registerSessions.closedBy, registerSessions.locationId, registerSessions, scope),
  ]);
  return peopleOptions([...openers, ...closers]);
}

export type RegisterOption = BranchOption;

/** The registers at the viewer's branches, for a filter. With several branches each says which it is at. */
export async function saleRegisterOptions(scope: LocationScope): Promise<RegisterOption[]> {
  const rows = await db
    .select({ _id: registers._id, name: registers.name, locationId: registers.locationId })
    .from(registers)
    .where(inBranches(scope, registers.locationId))
    .orderBy(asc(byBytes(registers.name)));
  const branchIds = [...new Set(rows.map((register) => String(register.locationId)))];
  if (branchIds.length < 2) return rows.map((register) => ({ _id: String(register._id), name: register.name }));
  const branches = await db.select({ _id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, branchIds));
  const branchName = new Map(branches.map((branch) => [String(branch._id), branch.name]));
  return rows.map((register) => ({ _id: String(register._id), name: `${register.name} · ${branchName.get(String(register.locationId)) ?? ""}` }));
}

/** Who took sales inside the viewer's branches, for a filter. */
export async function saleCashierOptions(scope: LocationScope): Promise<CashierOption[]> {
  return peopleOptions(await distinctIn(sales.cashierId, sales.locationId, sales, scope));
}

export type CustomerOption = BranchOption;

/** How many customers the filter lists; past that, the search box finds one by name or phone. */
const CUSTOMER_OPTION_LIMIT = 200;
/** How many of the latest sales are read for their customers. */
const CUSTOMER_OPTION_SALES = 1_000;

/**
 * The customers the latest sales inside the viewer's branches were made to,
 * most recent first in the read and by name in the list. Read from the sales
 * rather than the customer list: a name here is one the viewer already sees on
 * a sale, whatever else their role may read. The customer the URL names stays
 * in the list even when their last sale is older than the read reaches.
 */
export async function saleCustomerOptions(scope: LocationScope, selectedId?: string): Promise<CustomerOption[]> {
  const inScope = inBranches(scope, sales.locationId);
  const recent = await db
    .select({ customerId: sales.customerId, customerName: sales.customerName })
    .from(sales)
    .where(and(inScope, isNotNull(sales.customerId)))
    .orderBy(desc(sales._id))
    .limit(CUSTOMER_OPTION_SALES);
  const byId = new Map<string, string>();
  for (const sale of recent) {
    const id = String(sale.customerId);
    if (!byId.has(id) && sale.customerName && byId.size < CUSTOMER_OPTION_LIMIT) byId.set(id, sale.customerName);
  }
  if (selectedId && isValidId(selectedId) && !byId.has(selectedId)) {
    const [sale] = await db
      .select({ customerName: sales.customerName })
      .from(sales)
      .where(and(inScope, eq(sales.customerId, idOf(selectedId))))
      .limit(1);
    if (sale?.customerName) byId.set(selectedId, sale.customerName);
  }
  return [...byId].map(([_id, name]) => ({ _id, name })).sort((a, b) => a.name.localeCompare(b.name));
}
