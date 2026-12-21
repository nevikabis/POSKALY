import { and, asc, count, desc, eq, ilike, inArray, isNull, ne, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customerContractCustomers, customerContractLines, customerContracts, customers, products, productUnits, productVariants, units } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import {
  CONTRACT_NAME_MAX,
  CONTRACT_NOTES_MAX,
  CONTRACT_STATUSES,
  MAX_CONTRACT_LINES,
  MAX_CUSTOMER_CONTRACT_LINES,
  type ContractStatus,
} from "@/lib/pg/vocab/sales/contract-prices";
import { contractLineInForce } from "@/lib/till-core/contract-prices";
import { listResult, type ListResult } from "../../api/list-query";
import { ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import { likeContains } from "../../api/validate";
import { audit, type AuditContext } from "../../audit";
import { changedSinceReadError } from "../../catalog/edit-version";
import { getSettingsLean } from "../../settings/settings-store";
import { isValidId } from "../../ids";
import { contractDayOf } from "./contract-pricing";

/**
 * CG-43 (D-496): customer contracts, written by a holder of `customers.contracts` and read with `customers.view`.
 *
 * - A contract has a name, notes, its lines and the customers it prices. It is written as a `draft`, made `active`
 *   (it needs a line), `expired` when the agreement ends (it can be made active again) and `archived` to leave the
 *   lists for good (never deleted). Every write names the `version` it read (412 when it moved) and is audited
 *   (`customerContract`).
 * - Lines are saved whole with the contract while it is a draft or active (their ids kept); an expired or archived
 *   contract's lines stay as they were. A line names a product (sold: not a gift card or a combo), optionally one of
 *   its variants and optionally a pack it is sold in, with a price or a percent off, an optional minimum quantity and
 *   its dates.
 * - Customers are put on and taken off one assignment at a time (a row each, taken off by its stamp). A customer's
 *   active contracts hold at most `MAX_CUSTOMER_CONTRACT_LINES` lines between them: the till carries them (D-496).
 */

export interface ContractActor {
  audit: AuditContext;
  /** The staff member writing; null for the owner without a staff row. */
  userId: string | null;
}

export interface ContractLineView {
  id: string;
  productId: string;
  productName: string;
  variantId: string | null;
  variantName: string | null;
  packUnitId: string | null;
  /** The pack's unit name and factor now; null without a pack, or when the pack is gone. */
  pack: { name: string; symbol: string; factor: number } | null;
  price: number | null;
  percentOff: number | null;
  minQty: number | null;
  validFrom: string;
  validTo: string | null;
}

export interface ContractCustomerView {
  customerId: string;
  name: string;
  phone: string | null;
  isActive: boolean;
  assignedAt: string;
}

export interface ContractView {
  id: string;
  name: string;
  notes: string | null;
  status: ContractStatus;
  version: number;
  activatedAt: string | null;
  expiredAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  lines: ContractLineView[];
  customers: ContractCustomerView[];
}

export interface ContractListRow {
  id: string;
  name: string;
  status: ContractStatus;
  lines: number;
  customers: number;
  /** The first day any line prices, and the last (null: a line has no end); null without lines. */
  validFrom: string | null;
  validTo: string | null;
  updatedAt: string;
}

export interface ContractLineInput {
  id?: string | null;
  productId: string;
  variantId?: string | null;
  packUnitId?: string | null;
  price?: number | null;
  percentOff?: number | null;
  minQty?: number | null;
  validFrom: string;
  validTo?: string | null;
}

export interface ContractInput {
  name: string;
  notes?: string | null;
  lines: ContractLineInput[];
}

export type ContractListStatus = ContractStatus | "all" | "live";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ASSIGN = 200;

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

// ---------------------------------------------------------------------------------------------- reads

async function contractRow(id: string, executor: Executor, lock = false) {
  const query = executor.select().from(customerContracts).where(eq(customerContracts._id, id)).limit(1);
  const [row] = lock ? await query.for("update") : await query;
  return row ?? null;
}

async function linesOf(contractId: string, executor: Executor): Promise<ContractLineView[]> {
  const rows = await executor
    .select({
      id: customerContractLines._id,
      productId: customerContractLines.productId,
      productName: products.name,
      variantId: customerContractLines.variantId,
      variantName: productVariants.name,
      packUnitId: customerContractLines.packUnitId,
      packName: sql<string | null>`null`,
      packSymbol: sql<string | null>`null`,
      packFactor: sql<string | null>`null`,
      price: customerContractLines.price,
      percentOff: customerContractLines.percentOff,
      minQty: customerContractLines.minQty,
      validFrom: customerContractLines.validFrom,
      validTo: customerContractLines.validTo,
    })
    .from(customerContractLines)
    .innerJoin(products, eq(products._id, customerContractLines.productId))
    .leftJoin(productVariants, eq(productVariants._id, customerContractLines.variantId))
    .where(eq(customerContractLines.contractId, contractId))
    .orderBy(asc(customerContractLines.position));
  return rows.map((row) => ({
    id: row.id,
    productId: row.productId,
    productName: row.productName,
    variantId: row.variantId ?? null,
    variantName: row.variantName ?? null,
    packUnitId: row.packUnitId ?? null,
    pack: row.packUnitId && row.packName ? { name: row.packName, symbol: row.packSymbol ?? "", factor: Number(row.packFactor) } : null,
    price: num(row.price),
    percentOff: num(row.percentOff),
    minQty: num(row.minQty),
    validFrom: String(row.validFrom),
    validTo: row.validTo ? String(row.validTo) : null,
  }));
}

async function customersOf(contractId: string, executor: Executor): Promise<ContractCustomerView[]> {
  const rows = await executor
    .select({ customerId: customerContractCustomers.customerId, name: customers.name, phone: customers.phone, isActive: customers.isActive, assignedAt: customerContractCustomers.assignedAt })
    .from(customerContractCustomers)
    .innerJoin(customers, eq(customers._id, customerContractCustomers.customerId))
    .where(and(eq(customerContractCustomers.contractId, contractId), isNull(customerContractCustomers.removedAt)))
    .orderBy(asc(customers.name), asc(customers._id));
  return rows.map((row) => ({ customerId: row.customerId, name: row.name, phone: row.phone ?? null, isActive: row.isActive !== false, assignedAt: iso(row.assignedAt)! }));
}

/** One contract with its lines and customers. 404 for an id that is not one of the business's contracts. */
export async function readContract(id: string, executor: Executor = db): Promise<ContractView> {
  const contractId = idOf(id);
  if (!contractId || contractId === "invalid") throw new NotFoundError("Contract");
  const row = await contractRow(contractId, executor);
  if (!row) throw new NotFoundError("Contract");
  const [lines, assigned] = await Promise.all([linesOf(contractId, executor), customersOf(contractId, executor)]);
  return {
    id: row._id,
    name: row.name,
    notes: row.notes ?? null,
    status: row.status,
    version: row.version,
    activatedAt: iso(row.activatedAt),
    expiredAt: iso(row.expiredAt),
    archivedAt: iso(row.archivedAt),
    createdAt: iso(row.createdAt)!,
    updatedAt: iso(row.updatedAt)!,
    lines,
    customers: assigned,
  };
}

/** The business's contracts, the latest changed first: `live` (default) leaves the archived out. */
export async function listContracts(query: { status?: ContractListStatus; search?: string; customerId?: string; page: number; limit: number }): Promise<ListResult<ContractListRow>> {
  const conditions: Array<SQL | undefined> = [];
  const status = query.status ?? "live";
  if (status === "live") conditions.push(ne(customerContracts.status, "archived"));
  else if (status !== "all") conditions.push(eq(customerContracts.status, status));
  if (query.search?.trim()) conditions.push(ilike(customerContracts.name, likeContains(query.search.trim())));
  const customerId = query.customerId ? idOf(query.customerId) : null;
  if (customerId === "invalid") return listResult([], 1, query.limit, 0);
  if (customerId) {
    conditions.push(
      sql`exists (select 1 from ${customerContractCustomers} where ${customerContractCustomers.contractId} = ${customerContracts._id} and ${customerContractCustomers.customerId} = ${customerId} and ${customerContractCustomers.removedAt} is null)`,
    );
  }
  const where = and(...conditions);
  const page = Math.max(1, query.page);
  const limit = Math.min(200, Math.max(1, query.limit));
  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        id: customerContracts._id,
        name: customerContracts.name,
        status: customerContracts.status,
        updatedAt: customerContracts.updatedAt,
        lines: sql<number>`(select count(*)::int from ${customerContractLines} where ${customerContractLines.contractId} = ${customerContracts._id})`,
        customers: sql<number>`(select count(*)::int from ${customerContractCustomers} where ${customerContractCustomers.contractId} = ${customerContracts._id} and ${customerContractCustomers.removedAt} is null)`,
        validFrom: sql<string | null>`(select min(${customerContractLines.validFrom})::text from ${customerContractLines} where ${customerContractLines.contractId} = ${customerContracts._id})`,
        validTo: sql<string | null>`(select case when bool_or(${customerContractLines.validTo} is null) then null else max(${customerContractLines.validTo})::text end from ${customerContractLines} where ${customerContractLines.contractId} = ${customerContracts._id})`,
      })
      .from(customerContracts)
      .where(where)
      .orderBy(desc(customerContracts.updatedAt), desc(customerContracts._id))
      .limit(limit)
      .offset((page - 1) * limit),
    db.select({ total: count() }).from(customerContracts).where(where) as Promise<Array<{ total: number }>>,
  ]);
  return listResult(
    rows.map((row) => ({
      id: row.id,
      name: row.name,
      status: row.status,
      lines: Number(row.lines),
      customers: Number(row.customers),
      validFrom: row.validFrom ?? null,
      validTo: row.validTo ?? null,
      updatedAt: iso(row.updatedAt)!,
    })),
    page,
    limit,
    Number(total),
  );
}

export interface CustomerContractView {
  id: string;
  name: string;
  status: ContractStatus;
  /** The lines that price the customer's sales today (an active contract's lines in their dates). */
  linesInForce: number;
  lines: number;
  validFrom: string | null;
  validTo: string | null;
}

/**
 * The contracts a customer is on (not archived), the active ones first, for their page: each with how many of its lines
 * price their sales today. 404 for a customer that is not the business's.
 */
export async function contractsOfCustomer(customerId: string): Promise<CustomerContractView[]> {
  const id = idOf(customerId);
  if (!id || id === "invalid") throw new NotFoundError("Customer");
  const [customer] = await db.select({ id: customers._id }).from(customers).where(eq(customers._id, id)).limit(1);
  if (!customer) throw new NotFoundError("Customer");
  const rows = await db
    .select({ id: customerContracts._id, name: customerContracts.name, status: customerContracts.status })
    .from(customerContractCustomers)
    .innerJoin(customerContracts, eq(customerContracts._id, customerContractCustomers.contractId))
    .where(and(eq(customerContractCustomers.customerId, id), isNull(customerContractCustomers.removedAt), ne(customerContracts.status, "archived")))
    .orderBy(asc(customerContracts.name));
  if (rows.length === 0) return [];
  const lines = await db
    .select({ contractId: customerContractLines.contractId, validFrom: customerContractLines.validFrom, validTo: customerContractLines.validTo })
    .from(customerContractLines)
    .where(inArray(customerContractLines.contractId, rows.map((row) => row.id)));
  const today = contractDayOf(new Date(), (await getSettingsLean()).general?.timezone);
  const order: Record<ContractStatus, number> = { active: 0, draft: 1, expired: 2, archived: 3 };
  return rows
    .map((row) => {
      const own = lines.filter((line) => line.contractId === row.id).map((line) => ({ validFrom: String(line.validFrom), validTo: line.validTo ? String(line.validTo) : null }));
      return {
        id: row.id,
        name: row.name,
        status: row.status,
        lines: own.length,
        linesInForce: row.status === "active" ? own.filter((line) => contractLineInForce(line, today)).length : 0,
        validFrom: own.length ? own.map((line) => line.validFrom).sort()[0]! : null,
        validTo: own.length === 0 || own.some((line) => line.validTo === null) ? null : own.map((line) => line.validTo!).sort().at(-1)!,
      };
    })
    .sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------------------------- writes

interface CheckedLine {
  id: string | null;
  productId: string;
  variantId: string | null;
  packUnitId: string | null;
  price: number | null;
  percentOff: number | null;
  minQty: number | null;
  validFrom: string;
  validTo: string | null;
}

function checkedHeader(input: { name?: unknown; notes?: unknown }): { name: string; notes: string | null } {
  const name = typeof input?.name === "string" ? input.name.trim() : "";
  if (!name) problem("name", "Name the contract");
  if (name.length > CONTRACT_NAME_MAX) problem("name", `A contract's name takes at most ${CONTRACT_NAME_MAX} characters`);
  const notes = typeof input?.notes === "string" && input.notes.trim() ? input.notes.trim() : null;
  if (notes && notes.length > CONTRACT_NOTES_MAX) problem("notes", `Notes take at most ${CONTRACT_NOTES_MAX} characters`);
  return { name, notes };
}

/** The lines as they will be stored: each item, pack, price and date checked against the catalogue. */
async function checkedLines(raw: unknown, existing: ReadonlySet<string>, executor: Executor): Promise<CheckedLine[]> {
  if (!Array.isArray(raw)) problem("lines", "Send the contract's lines");
  if (raw.length > MAX_CONTRACT_LINES) problem("lines", `A contract holds at most ${MAX_CONTRACT_LINES} lines`);
  const productIds = [...new Set(raw.map((line) => idOf((line as ContractLineInput)?.productId)).filter((id): id is string => Boolean(id) && id !== "invalid"))];
  const [productRows, variantRows, packRows] = productIds.length
    ? await Promise.all([
        executor.select({ id: products._id, name: products.name, kind: products.kind, status: products.status }).from(products).where(inArray(products._id, productIds)),
        executor.select({ id: productVariants._id, productId: productVariants.productId }).from(productVariants).where(inArray(productVariants.productId, productIds)),
        // Posmic CG-37 (D-490): the products' packs, a contract line may price one it is sold in.
        executor.select({ id: productUnits._id, productId: productUnits.productId, variantId: productUnits.variantId, sell: productUnits.sell }).from(productUnits).where(inArray(productUnits.productId, productIds)),
      ])
    : [[], [], []];
  const productsById = new Map(productRows.map((row) => [row.id, row]));
  const seenIds = new Set<string>();
  const seenKeys = new Map<string, number>();
  return raw.map((entry, index): CheckedLine => {
    const line = (entry ?? {}) as ContractLineInput;
    const at = `lines.${index}`;
    const id = idOf(line.id);
    const keep = id && id !== "invalid" && existing.has(id) && !seenIds.has(id) ? id : null;
    if (keep) seenIds.add(keep);
    const productId = idOf(line.productId);
    const product = productId && productId !== "invalid" ? productsById.get(productId) : undefined;
    if (!productId || productId === "invalid" || !product) problem(`${at}.productId`, "Choose a product");
    if (product.kind === "gift_card" || product.kind === "combo") problem(`${at}.productId`, `${product.name} is not priced by contract: a gift card sells at its value and a combo at its own price`);
    const variantId = idOf(line.variantId);
    if (variantId === "invalid" || (variantId && !variantRows.some((row) => row.id === variantId && row.productId === productId))) problem(`${at}.variantId`, `Not a variant of ${product.name}`);
    const packUnitId = idOf(line.packUnitId);
    if (packUnitId) {
      const pack = packUnitId === "invalid" ? undefined : packRows.find((row) => row.id === packUnitId && row.productId === productId);
      if (!pack || !pack.sell) problem(`${at}.packUnitId`, `Not a pack ${product.name} is sold in`);
      if (pack.variantId && pack.variantId !== variantId) problem(`${at}.packUnitId`, "That pack is a variant's: choose its variant too");
    }
    const price = line.price === null || line.price === undefined || (line.price as unknown) === "" ? null : Number(line.price);
    const percentOff = line.percentOff === null || line.percentOff === undefined || (line.percentOff as unknown) === "" ? null : Number(line.percentOff);
    if ((price === null) === (percentOff === null)) problem(`${at}.price`, "Give a price or a percent off, not both");
    if (price !== null && !(Number.isFinite(price) && price >= 0 && price < 1e15)) problem(`${at}.price`, "Enter a price of 0 or more");
    if (percentOff !== null && !(Number.isFinite(percentOff) && percentOff > 0 && percentOff <= 100 && Math.abs(Math.round(percentOff * 10_000) - percentOff * 10_000) < 1e-6)) {
      problem(`${at}.percentOff`, "A percent off is more than 0 and at most 100");
    }
    const minQty = line.minQty === null || line.minQty === undefined || (line.minQty as unknown) === "" ? null : Number(line.minQty);
    if (minQty !== null && !(Number.isFinite(minQty) && minQty > 0 && minQty < 1e12)) problem(`${at}.minQty`, "A minimum quantity is more than 0, or empty");
    if (!isDay(line.validFrom)) problem(`${at}.validFrom`, "Choose the first day it prices");
    const validTo = line.validTo === null || line.validTo === undefined || line.validTo === "" ? null : line.validTo;
    if (validTo !== null && !isDay(validTo)) problem(`${at}.validTo`, "Choose the last day it prices, or leave it empty");
    if (validTo !== null && validTo < line.validFrom) problem(`${at}.validTo`, "The last day is on or after the first");
    const key = `${productId}:${variantId ?? ""}:${packUnitId ?? ""}:${minQty ?? 0}:${line.validFrom}`;
    if (seenKeys.has(key)) problem(`${at}.productId`, `The same item, minimum and first day as line ${seenKeys.get(key)! + 1}`);
    seenKeys.set(key, index);
    return { id: keep, productId, variantId: variantId ?? null, packUnitId: packUnitId ?? null, price, percentOff, minQty, validFrom: line.validFrom, validTo };
  });
}

async function writeLines(tx: Tx, contractId: string, lines: readonly CheckedLine[], now: Date): Promise<void> {
  await tx.delete(customerContractLines).where(eq(customerContractLines.contractId, contractId));
  if (lines.length === 0) return;
  await tx.insert(customerContractLines).values(
    lines.map((line, position) => ({
      ...(line.id ? { _id: line.id } : {}),
      contractId,
      position,
      productId: line.productId,
      variantId: line.variantId,
      packUnitId: line.packUnitId,
      price: line.price,
      percentOff: line.percentOff,
      minQty: line.minQty,
      validFrom: line.validFrom,
      validTo: line.validTo,
      createdAt: now,
      updatedAt: now,
    })),
  );
}

/**
 * Refuses a write that would leave a customer's active contracts holding more lines than the till carries
 * (`MAX_CUSTOMER_CONTRACT_LINES`). Read in the writing transaction, after its own rows.
 */
async function assertLineBudget(tx: Tx, customerIds?: readonly string[]): Promise<void> {
  const over = await tx.execute<{ customer_id: string; name: string; lines: number }>(sql`
    select a.customer_id, c.name, count(l.id)::int as lines
    from ${customerContractCustomers} a
    join ${customerContracts} k on k.id = a.contract_id and k.tenant_id = a.tenant_id and k.status = 'active'
    join ${customerContractLines} l on l.contract_id = k.id and l.tenant_id = k.tenant_id
    join ${customers} c on c.id = a.customer_id and c.tenant_id = a.tenant_id
    where a.removed_at is null ${customerIds ? sql`and a.customer_id in (${sql.join(customerIds.map((id) => sql`${id}`), sql`, `)})` : sql``}
    group by a.customer_id, c.name
    having count(l.id) > ${MAX_CUSTOMER_CONTRACT_LINES}
    limit 1`);
  const first = over.rows[0];
  if (first) {
    throw new ConflictError(`${first.name}'s active contracts would hold ${first.lines} lines; a customer's active contracts hold at most ${MAX_CUSTOMER_CONTRACT_LINES}`, {
      contractRefusal: "customer_line_limit",
      customerId: first.customer_id,
    });
  }
}

async function customersOnContract(tx: Tx, contractId: string): Promise<string[]> {
  const rows = await tx
    .select({ customerId: customerContractCustomers.customerId })
    .from(customerContractCustomers)
    .where(and(eq(customerContractCustomers.contractId, contractId), isNull(customerContractCustomers.removedAt)));
  return rows.map((row) => row.customerId);
}

/**
 * The tills carry a customer's contract lines on their row (D-496): a change to what prices their sales moves their
 * sync clock, so the next delta sends them again (the trigger stamps `now()`).
 */
async function touchCustomers(tx: Tx, customerIds: readonly string[]): Promise<void> {
  if (customerIds.length === 0) return;
  await tx.update(customers).set({ updatedAt: sql`now()` }).where(inArray(customers._id, [...customerIds]));
}

function pinnedVersion(row: { version: number }, expected: number | null | undefined): void {
  if (expected !== undefined && expected !== null && Number(expected) !== row.version) throw changedSinceReadError("contract");
}

function linesSummary(lines: readonly CheckedLine[]): string {
  return `${lines.length} line${lines.length === 1 ? "" : "s"}`;
}

/** A new draft contract with its lines. */
export async function createContract(input: ContractInput, actor: ContractActor): Promise<ContractView> {
  const header = checkedHeader(input);
  const id = await withTransaction("customer-contracts.create", async (tx) => {
    const lines = await checkedLines(input?.lines ?? [], new Set(), tx);
    const now = new Date();
    const [row] = await tx
      .insert(customerContracts)
      .values({ name: header.name, notes: header.notes, status: "draft", version: 1, createdBy: actor.userId, updatedBy: actor.userId, createdAt: now, updatedAt: now })
      .returning({ id: customerContracts._id });
    await writeLines(tx, row!.id, lines, now);
    await audit(
      actor.audit,
      {
        action: "CREATE",
        resource: "customerContract",
        resourceId: row!.id,
        resourceName: header.name,
        changes: { summary: `Contract ${header.name} made, ${linesSummary(lines)}`, after: { name: header.name, status: "draft", lines: lines.length } },
        metadata: { lines },
      },
      { tx },
    );
    return row!.id;
  });
  return readContract(id);
}

/** The name, notes and lines saved whole (a draft or an active contract), pinned to `version`. */
export async function updateContract(id: string, input: ContractInput & { version?: number | null }, actor: ContractActor): Promise<ContractView> {
  const contractId = idOf(id);
  if (!contractId || contractId === "invalid") throw new NotFoundError("Contract");
  const header = checkedHeader(input);
  await withTransaction("customer-contracts.update", async (tx) => {
    const row = await contractRow(contractId, tx, true);
    if (!row) throw new NotFoundError("Contract");
    pinnedVersion(row, input.version);
    if (row.status !== "draft" && row.status !== "active") throw new ConflictError(`An ${row.status} contract is not changed: make it active again first`, { contractRefusal: "not_editable" });
    const before = await tx.select({ id: customerContractLines._id }).from(customerContractLines).where(eq(customerContractLines.contractId, contractId));
    const lines = await checkedLines(input?.lines ?? [], new Set(before.map((line) => line.id)), tx);
    if (row.status === "active" && lines.length === 0) problem("lines", "An active contract keeps at least one line");
    const now = new Date();
    await tx.update(customerContracts).set({ name: header.name, notes: header.notes, version: row.version + 1, updatedBy: actor.userId, updatedAt: now }).where(eq(customerContracts._id, contractId));
    await writeLines(tx, contractId, lines, now);
    if (row.status === "active") {
      const onIt = await customersOnContract(tx, contractId);
      await assertLineBudget(tx, onIt);
      await touchCustomers(tx, onIt);
    }
    await audit(
      actor.audit,
      {
        action: "UPDATE",
        resource: "customerContract",
        resourceId: contractId,
        resourceName: header.name,
        changes: {
          summary: `Contract ${header.name} saved, ${linesSummary(lines)}`,
          before: { name: row.name, notes: row.notes, lines: before.length },
          after: { name: header.name, notes: header.notes, lines: lines.length },
        },
        metadata: { lines },
      },
      { tx },
    );
  });
  return readContract(contractId);
}

const MOVES: Record<"active" | "expired" | "archived", readonly ContractStatus[]> = {
  active: ["draft", "expired"],
  expired: ["active"],
  archived: ["draft", "active", "expired"],
};

/**
 * Moves a contract: `active` (from a draft or an expired one; it needs a line), `expired` (from active), `archived`
 * (from any other; final). Pinned to `version`.
 */
export async function setContractStatus(id: string, input: { status: "active" | "expired" | "archived"; version?: number | null }, actor: ContractActor): Promise<ContractView> {
  const contractId = idOf(id);
  if (!contractId || contractId === "invalid") throw new NotFoundError("Contract");
  const status = input?.status;
  if (status !== "active" && status !== "expired" && status !== "archived") problem("status", "Choose active, expired or archived");
  await withTransaction("customer-contracts.status", async (tx) => {
    const row = await contractRow(contractId, tx, true);
    if (!row) throw new NotFoundError("Contract");
    pinnedVersion(row, input.version);
    if (!MOVES[status].includes(row.status)) throw new ConflictError(`A ${row.status} contract cannot be made ${status}`, { contractRefusal: "status" });
    if (status === "active") {
      const [{ lines }] = (await tx.select({ lines: count() }).from(customerContractLines).where(eq(customerContractLines.contractId, contractId))) as Array<{ lines: number }>;
      if (Number(lines) === 0) problem("lines", "Add a line before making the contract active");
    }
    const now = new Date();
    await tx
      .update(customerContracts)
      .set({
        status,
        version: row.version + 1,
        updatedBy: actor.userId,
        updatedAt: now,
        ...(status === "active" ? { activatedAt: now } : status === "expired" ? { expiredAt: now } : { archivedAt: now }),
      })
      .where(eq(customerContracts._id, contractId));
    const onIt = await customersOnContract(tx, contractId);
    if (status === "active") await assertLineBudget(tx, onIt);
    if (status === "active" || row.status === "active") await touchCustomers(tx, onIt);
    await audit(
      actor.audit,
      {
        action: "STATUS_CHANGE",
        resource: "customerContract",
        resourceId: contractId,
        resourceName: row.name,
        changes: { summary: `Contract ${row.name} ${status === "active" ? "made active" : status}`, before: { status: row.status }, after: { status } },
      },
      { tx },
    );
  });
  return readContract(contractId);
}

/** Puts customers on a contract (not an archived one); one already on it stays as is. */
export async function assignContractCustomers(id: string, input: { customerIds: string[]; version?: number | null }, actor: ContractActor): Promise<ContractView> {
  const contractId = idOf(id);
  if (!contractId || contractId === "invalid") throw new NotFoundError("Contract");
  if (!Array.isArray(input?.customerIds) || input.customerIds.length === 0) problem("customerIds", "Choose the customers");
  if (input.customerIds.length > MAX_ASSIGN) problem("customerIds", `At most ${MAX_ASSIGN} customers at once`);
  const ids = [...new Set(input.customerIds.map((value) => idOf(value)))];
  if (ids.some((value) => !value || value === "invalid")) problem("customerIds", "A customer was not found");
  await withTransaction("customer-contracts.assign", async (tx) => {
    const row = await contractRow(contractId, tx, true);
    if (!row) throw new NotFoundError("Contract");
    pinnedVersion(row, input.version);
    if (row.status === "archived") throw new ConflictError("An archived contract takes no customers", { contractRefusal: "status" });
    const found = await tx.select({ id: customers._id, name: customers.name, isActive: customers.isActive }).from(customers).where(inArray(customers._id, ids as string[]));
    if (found.length !== ids.length) problem("customerIds", "A customer was not found");
    const archived = found.find((customer) => customer.isActive === false);
    if (archived) problem("customerIds", `${archived.name} is archived`);
    const already = new Set(await customersOnContract(tx, contractId));
    const added = found.filter((customer) => !already.has(customer.id));
    const now = new Date();
    if (added.length > 0) {
      await tx.insert(customerContractCustomers).values(added.map((customer) => ({ contractId, customerId: customer.id, assignedAt: now, assignedBy: actor.userId })));
    }
    await tx.update(customerContracts).set({ version: row.version + 1, updatedBy: actor.userId, updatedAt: now }).where(eq(customerContracts._id, contractId));
    if (row.status === "active" && added.length > 0) {
      await assertLineBudget(tx, added.map((customer) => customer.id));
      await touchCustomers(tx, added.map((customer) => customer.id));
    }
    if (added.length > 0) {
      await audit(
        actor.audit,
        {
          action: "UPDATE",
          resource: "customerContract",
          resourceId: contractId,
          resourceName: row.name,
          changes: { summary: `${added.map((customer) => customer.name).join(", ")} put on contract ${row.name}`, after: { customers: added.map((customer) => customer.id) } },
        },
        { tx },
      );
    }
  });
  return readContract(contractId);
}

/** Takes a customer off a contract (their assignment is stamped, not deleted). */
export async function removeContractCustomer(id: string, customerId: string, input: { version?: number | null }, actor: ContractActor): Promise<ContractView> {
  const contractId = idOf(id);
  if (!contractId || contractId === "invalid") throw new NotFoundError("Contract");
  const customer = idOf(customerId);
  if (!customer || customer === "invalid") throw new NotFoundError("Customer");
  await withTransaction("customer-contracts.remove-customer", async (tx) => {
    const row = await contractRow(contractId, tx, true);
    if (!row) throw new NotFoundError("Contract");
    pinnedVersion(row, input?.version);
    const now = new Date();
    const [taken] = await tx
      .update(customerContractCustomers)
      .set({ removedAt: now, removedBy: actor.userId })
      .where(and(eq(customerContractCustomers.contractId, contractId), eq(customerContractCustomers.customerId, customer), isNull(customerContractCustomers.removedAt)))
      .returning({ id: customerContractCustomers._id });
    if (!taken) throw new NotFoundError("Customer on this contract");
    if (row.status === "active") await touchCustomers(tx, [customer]);
    await tx.update(customerContracts).set({ version: row.version + 1, updatedBy: actor.userId, updatedAt: now }).where(eq(customerContracts._id, contractId));
    const [named] = await tx.select({ name: customers.name }).from(customers).where(eq(customers._id, customer)).limit(1);
    await audit(
      actor.audit,
      {
        action: "UPDATE",
        resource: "customerContract",
        resourceId: contractId,
        resourceName: row.name,
        changes: { summary: `${named?.name ?? customer} taken off contract ${row.name}`, before: { customers: [customer] } },
      },
      { tx },
    );
  });
  return readContract(contractId);
}

/** The statuses a list may be filtered by. */
export const CONTRACT_LIST_STATUSES = [...CONTRACT_STATUSES, "all", "live"] as const;

export interface ContractItemOption {
  id: string;
  name: string;
  sku: string | null;
  kind: string;
  /** The list price (the product's own; a branch may sell it at its own). */
  price: number;
  variants: Array<{ id: string; name: string; price: number }>;
  /** The packs it is sold in: the product's (`variantId` null) and each variant's. */
  packs: Array<{ id: string; variantId: string | null; name: string; symbol: string; factor: number; price: number | null }>;
}

/** The items a contract's line may name, for its form: active products (not gift cards or combos) by name or SKU, 20 at most. */
export async function contractItemOptions(search: string | null | undefined): Promise<ContractItemOption[]> {
  const term = String(search ?? "").trim();
  const conditions: Array<SQL | undefined> = [eq(products.status, "active"), sql`${products.kind} not in ('gift_card', 'combo')`];
  if (term) conditions.push(sql`(${products.name} ilike ${likeContains(term)} or ${products.sku} ilike ${likeContains(term)})`);
  const found = await db
    .select({ id: products._id, name: products.name, sku: products.sku, kind: products.kind, price: products.price })
    .from(products)
    .where(and(...conditions))
    .orderBy(asc(products.name), asc(products._id))
    .limit(20);
  if (found.length === 0) return [];
  const ids = found.map((row) => row.id);
  const [variantRows, packRows] = await Promise.all([
    db.select({ id: productVariants._id, productId: productVariants.productId, name: productVariants.name, price: productVariants.price }).from(productVariants).where(inArray(productVariants.productId, ids)).orderBy(asc(productVariants.position)),
    // Posmic CG-37 (D-490): the packs each is sold in, a contract line may price.
    db
      .select({ id: productUnits._id, productId: productUnits.productId, variantId: productUnits.variantId, name: units.name, symbol: units.symbol, factor: productUnits.factor, price: productUnits.price })
      .from(productUnits)
      .innerJoin(units, eq(units._id, productUnits.unitId))
      .where(and(inArray(productUnits.productId, ids), eq(productUnits.sell, true)))
      .orderBy(asc(productUnits.position)),
  ]);
  return found.map((row) => ({
    id: row.id,
    name: row.name,
    sku: row.sku ?? null,
    kind: row.kind,
    price: Number(row.price),
    variants: variantRows.filter((variant) => variant.productId === row.id).map((variant) => ({ id: variant.id, name: variant.name, price: Number(variant.price) })),
    packs: packRows
      .filter((pack) => pack.productId === row.id)
      .map((pack) => ({ id: pack.id, variantId: pack.variantId ?? null, name: pack.name, symbol: pack.symbol, factor: Number(pack.factor), price: num(pack.price) })),
  }));
}
