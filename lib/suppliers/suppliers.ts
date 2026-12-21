import "server-only";

import { and, arrayContains, asc, count, desc, eq, gt, inArray, ne, or, type SQL } from "drizzle-orm";
import { byBytes, isUniqueViolation, sameInstant } from "@/lib/access/pg-helpers";
import { hasPermission } from "@/lib/access/permissions";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { isValidId } from "@/lib/ids";
import { countReferences } from "@/lib/locations/references";
import {
  normalizeEmail,
  normalizePartyAddress,
  normalizePartyPhone,
  normalizeTags,
} from "@/lib/parties/contact";
import { addPartyNote, listPartyNotes, type NoteAuthor, type PartyNoteRow } from "@/lib/parties/party-notes";
import { readPartyDefaults } from "@/lib/parties/party-settings";
import { partySearchCondition, writeSearchKeys, type InTx, type SearchKeysUpdate } from "@/lib/parties/party-store";
import { checkSupplierFields } from "@/lib/parties/party-validation";
import { nameSearchKeys, phoneSearchKeys } from "@/lib/parties/search-keys";
import { getDb } from "@/lib/pg/client";
import { suppliers, users } from "@/lib/pg/schema";
import { sqlState, withTransaction, type Executor } from "@/lib/pg/transaction";
import type { SupplierBody, SupplierListQuery, SupplierPatch } from "@/lib/suppliers/supplier-schemas";
import { supplierPayableWithin } from "@/lib/suppliers/supplier-branch-payable";
import { supplierRecordOf, type SupplierRecord } from "@/lib/suppliers/supplier-record";
import {
  SUPPLIER_BALANCE_PERMISSION,
  type SupplierDetail,
  type SupplierListCounts,
  type SupplierPurchaseView,
  type SupplierRow,
} from "@/lib/suppliers/supplier-types";

/**
 * Suppliers: the one writer of the `suppliers` table (and its search keys),
 * and the readers the screens and P1's purchase documents use. Like
 * customers, suppliers belong to the business, not to a branch.
 *
 * A supplier anything refers to (a purchase order, a bill, a note) is never
 * deleted: it is archived, which keeps its history and takes it off the
 * pickers of new purchases.
 */

function toRow(supplier: SupplierRecord): SupplierRow {
  return {
    id: supplier._id,
    name: supplier.name,
    code: supplier.code ?? "",
    contactName: supplier.contactName ?? "",
    phone: supplier.phone ?? "",
    email: supplier.email ?? "",
    taxId: supplier.taxId ?? "",
    reverseCharge: supplier.reverseCharge === true,
    withholdingRateId: supplier.withholdingRateId ?? null,
    paymentTermsDays: Number(supplier.paymentTermsDays ?? 0),
    payable: Number(supplier.balances?.payable ?? 0),
    tags: supplier.tags ?? [],
    isActive: supplier.isActive !== false,
    createdAt: new Date(supplier.createdAt ?? 0).toISOString(),
    updatedAt: new Date(supplier.updatedAt ?? 0).toISOString(),
  };
}

function toPurchaseView(supplier: SupplierRecord): SupplierPurchaseView {
  return {
    id: supplier._id,
    name: supplier.name,
    code: supplier.code ?? "",
    contactName: supplier.contactName ?? "",
    phone: supplier.phone ?? "",
    email: supplier.email ?? "",
    taxId: supplier.taxId ?? "",
    reverseCharge: supplier.reverseCharge === true,
    withholdingRateId: supplier.withholdingRateId ?? null,
    paymentTermsDays: Number(supplier.paymentTermsDays ?? 0),
    address: supplier.address && Object.keys(supplier.address).length > 0 ? { ...supplier.address } : null,
    payable: Number(supplier.balances?.payable ?? 0),
    isActive: supplier.isActive !== false,
  };
}

/** An id as stored (lower case), or null when it is not one. */
function storedId(id: string): string | null {
  return isValidId(id) ? id.toLowerCase() : null;
}

async function readSupplier(id: string, executor: Executor = getDb()): Promise<SupplierRecord | null> {
  const key = storedId(id);
  if (!key) return null;
  const [row] = await executor.select().from(suppliers).where(eq(suppliers._id, key)).limit(1);
  return row ? supplierRecordOf(row) : null;
}

/** Whether a viewer with these permissions sees what the business owes suppliers. */
export function canSeeSupplierBalance(permissions: readonly string[]): boolean {
  return hasPermission(permissions, SUPPLIER_BALANCE_PERMISSION);
}

/** A supplier as a viewer without `suppliers.view_balance` gets it: no payable. */
export function withoutBalance<T extends { payable: number | null }>(supplier: T): Omit<T, "payable"> & { payable: null } {
  return { ...supplier, payable: null };
}

function statusCondition(status: SupplierListQuery["status"]): SQL | undefined {
  switch (status) {
    case "active":
      return eq(suppliers.isActive, true);
    case "archived":
      return eq(suppliers.isActive, false);
    case "owed":
      return gt(suppliers.balancePayable, 0);
    default:
      return undefined;
  }
}

export function supplierListFilter(query: Pick<SupplierListQuery, "search" | "tag">): SQL | undefined {
  const conditions: SQL[] = [];
  const search = query.search ? partySearchCondition("supplier", query.search) : null;
  if (search) conditions.push(search);
  // One of the supplier's tags is `tag` (Mongo's `{ tags: tag }`).
  if (query.tag) conditions.push(arrayContains(suppliers.tags, [query.tag]));
  return conditions.length > 0 ? and(...conditions) : undefined;
}

/** The list's filter with a status tab ("owed" here is the business-wide cache's). */
export function supplierListCondition(query: Pick<SupplierListQuery, "search" | "tag" | "status">): SQL | undefined {
  return and(supplierListFilter(query), statusCondition(query.status));
}

const SORTS = {
  createdAt: suppliers.createdAt,
  name: byBytes(suppliers.name),
  payable: suppliers.balancePayable,
} as const;

async function countSuppliers(condition: SQL | undefined): Promise<number> {
  const [row] = await getDb().select({ n: count() }).from(suppliers).where(condition);
  return Number(row?.n ?? 0);
}

/**
 * The supplier list. Without `showBalance` (the viewer may not see what is
 * owed) the rows carry no payable, and filtering or sorting by it is refused:
 * the "owed" tab would name whom the business owes all the same.
 */
export async function listSuppliers(
  query: SupplierListQuery,
  /**
   * `locationIds` (G8): a viewer limited to some branches reads what those
   * branches owe (`supplierPayableWithin`): the column, the "owed" tab and
   * the sort by it. Null or absent: the business-wide cache.
   */
  options: { showBalance?: boolean; locationIds?: readonly string[] | null; currency?: string } = {},
): Promise<ListResult<SupplierRow> & { counts: SupplierListCounts }> {
  const showBalance = options.showBalance ?? true;
  if (!showBalance && (query.status === "owed" || query.sortBy === "payable")) {
    throw new AuthorizationError("You may not see what is owed to suppliers");
  }
  const scopedTo = showBalance && options.locationIds ? options.locationIds : null;
  if (scopedTo) return listSuppliersWithin(query, scopedTo, options.currency ?? "USD");
  const page = query.page ?? 1;
  const limit = query.limit ?? 20;
  const base = supplierListFilter(query);
  const filter = and(base, statusCondition(query.status));
  const field = SORTS[(query.sortBy ?? "createdAt") as keyof typeof SORTS] ?? SORTS.createdAt;
  const order = query.sortOrder === "asc" ? asc : desc;
  const [rows, total, all, active, archived, owed] = await Promise.all([
    getDb()
      .select()
      .from(suppliers)
      .where(filter)
      .orderBy(order(field), order(suppliers._id))
      .offset((page - 1) * limit)
      .limit(limit),
    countSuppliers(filter),
    countSuppliers(base),
    countSuppliers(and(base, statusCondition("active"))),
    countSuppliers(and(base, statusCondition("archived"))),
    showBalance ? countSuppliers(and(base, statusCondition("owed"))) : Promise.resolve(null),
  ]);
  const items = rows
    .map(supplierRecordOf)
    .map(toRow)
    .map((row) => (showBalance ? row : withoutBalance(row)));
  return { ...listResult(items, page, limit, total), counts: { all, active, archived, owed } };
}

/** G8: the list as a viewer at some branches reads it: their payable, owed tab and sort. */
async function listSuppliersWithin(
  query: SupplierListQuery,
  locationIds: readonly string[],
  currency: string,
): Promise<ListResult<SupplierRow> & { counts: SupplierListCounts }> {
  const page = query.page ?? 1;
  const limit = query.limit ?? 20;
  const base = supplierListFilter(query);
  const within = await supplierPayableWithin(locationIds, { currency });
  const owedIds = [...within.entries()].filter(([, value]) => value > 0).map(([id]) => id);
  const owedOnly = inArray(suppliers._id, owedIds);
  const filter = query.status === "owed" ? and(base, owedOnly) : and(base, statusCondition(query.status));
  const order = query.sortOrder === "asc" ? asc : desc;
  const direction = query.sortOrder === "asc" ? 1 : -1;
  const counts = Promise.all([
    countSuppliers(base),
    countSuppliers(and(base, statusCondition("active"))),
    countSuppliers(and(base, statusCondition("archived"))),
    countSuppliers(and(base, owedOnly)),
  ]);
  let rows: SupplierRecord[];
  let total: number;
  if (query.sortBy === "payable") {
    // By what these branches owe, which no index holds: order the matching ids in memory, then read one page.
    const ids = (await getDb().select({ _id: suppliers._id }).from(suppliers).where(filter)).map((row) => row._id);
    const ordered = ids
      .sort((a, b) => ((within.get(a) ?? 0) - (within.get(b) ?? 0) || a.localeCompare(b)) * direction)
      .slice((page - 1) * limit, page * limit);
    const found = ordered.length > 0 ? (await getDb().select().from(suppliers).where(inArray(suppliers._id, ordered))).map(supplierRecordOf) : [];
    const byId = new Map(found.map((row) => [row._id, row]));
    rows = ordered.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
    total = ids.length;
  } else {
    const field = SORTS[(query.sortBy ?? "createdAt") as keyof typeof SORTS] ?? SORTS.createdAt;
    const [found, counted] = await Promise.all([
      getDb()
        .select()
        .from(suppliers)
        .where(filter)
        .orderBy(order(field), order(suppliers._id))
        .offset((page - 1) * limit)
        .limit(limit),
      countSuppliers(filter),
    ]);
    rows = found.map(supplierRecordOf);
    total = counted;
  }
  const [all, active, archived, owed] = await counts;
  const items = rows.map(toRow).map((row) => ({ ...row, payable: within.get(row.id) ?? 0 }));
  return { ...listResult(items, page, limit, total), counts: { all, active, archived, owed } };
}

export async function getSupplier(id: string): Promise<SupplierDetail | null> {
  const supplier = await readSupplier(id);
  if (!supplier) return null;
  const [creator] = supplier.createdBy
    ? await getDb().select({ name: users.name }).from(users).where(eq(users.id, supplier.createdBy)).limit(1)
    : [];
  return {
    ...toRow(supplier),
    website: supplier.website ?? "",
    address: supplier.address && Object.keys(supplier.address).length > 0 ? { ...supplier.address } : null,
    createdByName: creator?.name ?? null,
  };
}

/**
 * The supplier a purchase document names, checked on the server (P1), or
 * null. The new-document pages call it beside the form options, with no
 * route handler in front; the pool connects on first use.
 */
export async function findSupplierForPurchase(id: string, options: InTx = {}): Promise<SupplierPurchaseView | null> {
  const supplier = await readSupplier(id, options.tx ?? getDb());
  return supplier ? toPurchaseView(supplier) : null;
}

/**
 * P1's supplier picker: a name, code, phone or email prefix, on indexes;
 * active suppliers only unless asked.
 */
export async function searchSuppliers(
  rawTerm: string,
  options: { limit?: number; includeArchived?: boolean } = {},
): Promise<SupplierPurchaseView[]> {
  const term = rawTerm.trim();
  const limit = Math.min(25, Math.max(1, options.limit ?? 10));
  const active = options.includeArchived ? undefined : eq(suppliers.isActive, true);
  if (!term) {
    const recent = await getDb()
      .select()
      .from(suppliers)
      .where(active)
      .orderBy(desc(suppliers.updatedAt), desc(suppliers._id))
      .limit(limit);
    return recent.map(supplierRecordOf).map(toPurchaseView);
  }
  const prefix = partySearchCondition("supplier", term);
  const branches: SQL[] = [];
  if (prefix) branches.push(prefix);
  if (/^[A-Za-z0-9-]+$/.test(term)) branches.push(eq(suppliers.code, term.toUpperCase()));
  if (branches.length === 0) return [];
  // The order MongoDB returned them in when nothing sorted them: as they were added.
  const found = (
    await getDb()
      .select()
      .from(suppliers)
      .where(and(active, or(...branches)))
      .orderBy(asc(suppliers._id))
      .limit(limit * 3)
  ).map(supplierRecordOf);
  const upper = term.toUpperCase();
  return found
    .sort((a, b) => Number(b.code === upper) - Number(a.code === upper) || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(toPurchaseView);
}

async function requireSupplier(id: string): Promise<SupplierRecord> {
  const supplier = await readSupplier(id);
  if (!supplier) throw new NotFoundError("Supplier");
  return supplier;
}

/** A duplicate on the code index (the first note's own key is another index). */
const isCodeTaken = (error: unknown) => isUniqueViolation(error, "suppliers_code_key");

async function codeHeldBy(code: string, exceptId?: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ _id: suppliers._id })
    .from(suppliers)
    .where(and(eq(suppliers.code, code), exceptId ? ne(suppliers._id, exceptId) : undefined))
    .limit(1);
  return Boolean(row);
}

type SupplierValues = Partial<typeof suppliers.$inferInsert>;

/** The columns an input writes (null clears one, as `$unset` did) and the search keys that follow. */
async function fieldsFrom(input: SupplierPatch, countryHint: string | null): Promise<{ values: SupplierValues; keys: SearchKeysUpdate }> {
  const values: SupplierValues = {};
  const keys: SearchKeysUpdate = {};
  if (input.name !== undefined) {
    values.name = input.name.trim();
    keys.name = nameSearchKeys(values.name);
  }
  if (input.code !== undefined) values.code = input.code || null;
  if (input.phone !== undefined) {
    const raw = input.phone.trim();
    if (!raw) {
      values.phone = null;
      keys.phone = [];
    } else {
      const { defaultCountry } = await readPartyDefaults();
      const phone = normalizePartyPhone(raw, { country: countryHint, defaultCountry });
      if (!phone) {
        throw new ValidationError({
          phone: [defaultCountry ? "Enter a valid phone number" : "Enter the phone number with its country code (+…)"],
        });
      }
      values.phone = phone;
      keys.phone = phoneSearchKeys(phone);
    }
  }
  if (input.email !== undefined) {
    const raw = input.email.trim();
    if (!raw) values.email = null;
    else {
      const email = normalizeEmail(raw);
      if (!email) throw new ValidationError({ email: ["Enter a valid email address"] });
      values.email = email;
    }
  }
  for (const key of ["contactName", "website", "taxId"] as const) {
    if (input[key] === undefined) continue;
    values[key] = input[key]!.trim() || null;
  }
  // G17/G16: what their bills and payments start with; both optional.
  if (input.reverseCharge !== undefined) values.reverseCharge = input.reverseCharge;
  if (input.withholdingRateId !== undefined) values.withholdingRateId = input.withholdingRateId ? input.withholdingRateId.toLowerCase() : null;
  if (input.address !== undefined) {
    let address;
    try {
      address = normalizePartyAddress(input.address);
    } catch (error) {
      throw new ValidationError({ address: [(error as Error).message] });
    }
    values.address = address ?? null;
  }
  if (input.paymentTermsDays !== undefined) values.paymentTermsDays = input.paymentTermsDays;
  if (input.tags !== undefined) values.tags = normalizeTags(input.tags);
  if (input.isActive !== undefined) values.isActive = input.isActive;
  return { values, keys };
}

function codeTaken(): ConflictError {
  return new ConflictError("Another supplier already has this code", { field: "code" });
}

/** An edit made on a copy someone has saved over since: 409 `SUPPLIER_CHANGED`. */
export class SupplierChangedError extends ConflictError {
  constructor() {
    super("Someone else changed this supplier while you were editing. Reload to see their changes, then make yours again.", {
      field: "expectedUpdatedAt",
    });
    this.code = "SUPPLIER_CHANGED";
  }
}

export async function createSupplier(
  input: SupplierBody,
  author: NoteAuthor,
  options: { clientKey?: string | null } = {},
): Promise<SupplierDetail> {
  if (input.code && (await codeHeldBy(input.code))) throw codeTaken();
  const { values } = await fieldsFrom(input, input.address?.country ?? null);
  const fields = { ...values, createdBy: storedId(author.id) } as SupplierValues & { name: string };
  checkSupplierFields(fields as Record<string, unknown>, { requireAll: true });
  const note = input.note?.trim();
  let id: string;
  try {
    // The supplier, their keys and their first note: all or none, so a note
    // that fails leaves no supplier behind for the retry to add a second time.
    id = await withTransaction("supplier.create", async (tx) => {
      const now = new Date();
      const [row] = await tx
        .insert(suppliers)
        .values({ ...fields, createdAt: now, updatedAt: now })
        .returning({ _id: suppliers._id });
      const createdId = row!._id;
      await writeSearchKeys(tx, "supplier", createdId, {
        name: nameSearchKeys(fields.name),
        phone: phoneSearchKeys(fields.phone ?? undefined),
      });
      if (note) await addSupplierNote(createdId, note, author, options.clientKey ? `${options.clientKey}:note` : null, { tx });
      return createdId;
    });
  } catch (error) {
    if (isCodeTaken(error)) throw codeTaken();
    throw error;
  }
  return (await getSupplier(id))!;
}

/**
 * An edit. With `expectedUpdatedAt` (the editor's copy) it lands only on that
 * copy: the check and the write are one conditional update, so two people
 * saving the same supplier cannot both win and silently undo each other.
 */
export async function updateSupplier(
  id: string,
  input: SupplierPatch,
): Promise<{ before: SupplierDetail; after: SupplierDetail }> {
  const { expectedUpdatedAt, ...patch } = input;
  const current = await requireSupplier(id);
  const before = (await getSupplier(id))!;
  const guarded = expectedUpdatedAt !== undefined;
  if (guarded && new Date(current.updatedAt).getTime() !== new Date(expectedUpdatedAt).getTime()) {
    throw new SupplierChangedError();
  }
  if (patch.code && (await codeHeldBy(patch.code, current._id))) throw codeTaken();
  const { values, keys } = await fieldsFrom(patch, patch.address?.country ?? current.address?.country ?? null);
  if (Object.keys(values).length > 0) {
    checkSupplierFields(values as Record<string, unknown>);
    let matched: number;
    try {
      matched = await withTransaction("supplier.update", async (tx) => {
        const rows = await tx
          .update(suppliers)
          .set(values)
          .where(and(eq(suppliers._id, current._id), guarded ? sameInstant(suppliers.updatedAt, current.updatedAt) : undefined))
          .returning({ _id: suppliers._id });
        if (rows.length > 0) await writeSearchKeys(tx, "supplier", current._id, keys);
        return rows.length;
      });
    } catch (error) {
      if (isCodeTaken(error)) throw codeTaken();
      throw error;
    }
    // Someone saved between the read above and this write.
    if (matched === 0) {
      if (guarded) throw new SupplierChangedError();
      throw new NotFoundError("Supplier");
    }
  }
  return { before, after: (await getSupplier(id))! };
}

function historyConflict(references: Record<string, number>): ConflictError | null {
  const kinds = Object.entries(references).filter(([, count]) => count > 0);
  if (kinds.length === 0) return null;
  return new ConflictError(
    `This supplier has history (${kinds.map(([kind, count]) => `${count} ${kind}`).join(", ")}). Archive them instead.`,
    { references },
  );
}

/** Deletes a supplier nothing refers to; anyone with history is archived instead. */
export async function deleteSupplier(id: string): Promise<SupplierDetail> {
  const supplier = await requireSupplier(id);
  const detail = (await getSupplier(id))!;
  const refusal = historyConflict(await countReferences("Supplier", supplier._id));
  if (refusal) throw refusal;
  try {
    // Their search keys go with them (ON DELETE CASCADE).
    await getDb().delete(suppliers).where(eq(suppliers._id, supplier._id));
  } catch (error) {
    // Something came to name them between the count and the delete.
    if (sqlState(error) === "23503") {
      const raced = historyConflict(await countReferences("Supplier", supplier._id));
      if (raced) throw raced;
    }
    throw error;
  }
  return detail;
}

export async function addSupplierNote(
  id: string,
  body: string,
  author: NoteAuthor,
  clientKey?: string | null,
  options: InTx = {},
): Promise<PartyNoteRow> {
  return addPartyNote({
    party: "supplier",
    partyId: id,
    exists: async (executor) => Boolean(await readSupplier(id, executor)),
    body,
    author,
    clientKey,
    noun: "Supplier",
    tx: options.tx,
  });
}

export async function listSupplierNotes(id: string): Promise<PartyNoteRow[]> {
  return listPartyNotes({ party: "supplier", partyId: id });
}
