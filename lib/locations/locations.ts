import "server-only";
import { isValidId } from "@/lib/ids";

import { and, asc, count, desc, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import { ApiError, AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { applyFieldRules, type FieldRule } from "@/lib/access/field-rules";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import {
  decideBranchAdministration,
  decideBranchDeletion,
  decideBranchFlags,
  decideStockSource,
  decideStockSourceFlags,
  type Decision,
} from "@/lib/locations/location-rules";
import { countReferences } from "@/lib/locations/references";
import { assertTaxGroupExists } from "@/lib/locations/branch-tax";
import { getDb } from "@/lib/pg/client";
import { locations, registers } from "@/lib/pg/schema";
import { sqlState, withTransaction } from "@/lib/pg/transaction";

/**
 * Branches: the one writer of the `locations` table (Settings → Branches),
 * and the reader every screen that offers a branch uses.
 *
 * Every function takes the caller's scope (lib/access/scope.ts). A branch
 * outside it does not exist for them (404), and adding, deleting or moving
 * the default is for an account that works at every branch. The rules
 * themselves are pure (lib/locations/location-rules.ts).
 */

export interface LocationRow {
  id: string;
  name: string;
  code: string;
  address: string;
  phone: string;
  email: string;
  receiptHeader: string;
  receiptFooter: string;
  isDefault: boolean;
  isActive: boolean;
  sellsAtCounter: boolean;
  stocksInventory: boolean;
  /** Kiosk mode: the branch whose stock this one sells (it holds none); null otherwise. */
  stockFromLocationId: string | null;
  acceptsReturns: boolean;
  defaultTaxGroupId: string | null;
  /** G1: the branch's own tax registration number; "" prints the business's. */
  taxRegistrationNumber: string;
  /** Roles review 12: this branch's clock for staff sign-in hours; "" is the business's. */
  timezone: string;
  notes: string;
  /** Registers standing here, active or not. */
  registerCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface LocationInput {
  name?: string;
  code?: string;
  address?: string;
  phone?: string;
  email?: string;
  receiptHeader?: string;
  receiptFooter?: string;
  isDefault?: boolean;
  isActive?: boolean;
  sellsAtCounter?: boolean;
  stocksInventory?: boolean;
  stockFromLocationId?: string | null;
  acceptsReturns?: boolean;
  defaultTaxGroupId?: string | null;
  taxRegistrationNumber?: string;
  timezone?: string;
  notes?: string;
}

type LocationRecord = typeof locations.$inferSelect;

/** What the branch schema did to a value on its way in (models/location.model.ts). */
const LOCATION_RULES: Record<string, FieldRule> = {
  name: { required: "Branch name is required", trim: true, maxlength: [100, "Branch name cannot exceed 100 characters"] },
  code: {
    trim: true,
    uppercase: true,
    maxlength: [10, "Branch code cannot exceed 10 characters"],
    match: [/^[A-Z0-9-]*$/, "Branch code may hold letters, digits and dashes only"],
  },
  address: { trim: true, maxlength: 500 },
  phone: { trim: true, maxlength: 40 },
  email: { trim: true, lowercase: true, maxlength: 254 },
  receiptHeader: { trim: true, maxlength: 500 },
  receiptFooter: { trim: true, maxlength: 500 },
  notes: { trim: true, maxlength: 1000 },
  timezone: { trim: true, maxlength: 64 },
  taxRegistrationNumber: { trim: true, maxlength: 50 },
};

function toRow(location: LocationRecord, registerCount: number): LocationRow {
  return {
    id: location._id,
    name: location.name,
    code: location.code ?? "",
    address: location.address ?? "",
    phone: location.phone ?? "",
    email: location.email ?? "",
    receiptHeader: location.receiptHeader ?? "",
    receiptFooter: location.receiptFooter ?? "",
    isDefault: location.isDefault === true,
    isActive: location.isActive !== false,
    sellsAtCounter: location.sellsAtCounter !== false,
    stocksInventory: location.stocksInventory !== false,
    stockFromLocationId: location.stocksInventory === false && location.stockFromLocationId ? location.stockFromLocationId : null,
    acceptsReturns: location.acceptsReturns !== false,
    defaultTaxGroupId: location.defaultTaxGroupId ?? null,
    taxRegistrationNumber: location.taxRegistrationNumber ?? "",
    timezone: location.timezone ?? "",
    notes: location.notes ?? "",
    registerCount,
    createdAt: (location.createdAt ?? new Date(0)).toISOString(),
    updatedAt: (location.updatedAt ?? new Date(0)).toISOString(),
  };
}

function enforce(decision: Decision): void {
  if (!decision.allowed) throw new ValidationError(decision.reason);
}

/** Text sorted byte by byte, as MongoDB sorted it, whatever the database's collation. */
const byName = (column: SQL | typeof locations.name) => sql`${column} collate "C"`;

function scopeCondition(scope: LocationScope): SQL | undefined {
  if (scope.locationIds === null) return undefined;
  const ids = scope.locationIds.filter((id) => isValidId(id));
  return ids.length > 0 ? inArray(locations._id, ids) : sql`false`;
}

async function registerCounts(ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await getDb()
    .select({ locationId: registers.locationId, count: count() })
    .from(registers)
    .where(inArray(registers.locationId, ids))
    .groupBy(registers.locationId);
  return new Map(rows.map((row) => [row.locationId, row.count]));
}

/** The branches the caller may see: the default first, then by name. */
export async function listLocations(
  scope: LocationScope,
  options: { includeInactive?: boolean } = {},
): Promise<LocationRow[]> {
  const rows = await getDb()
    .select()
    .from(locations)
    .where(and(scopeCondition(scope), options.includeInactive === false ? eq(locations.isActive, true) : undefined))
    .orderBy(desc(locations.isDefault), asc(byName(locations.name)));
  const counts = await registerCounts(rows.map((location) => location._id));
  return rows.map((location) => toRow(location, counts.get(location._id) ?? 0));
}

/** One branch the caller may see, or null (a 404 to them). */
export async function findLocation(scope: LocationScope, id: string): Promise<LocationRow | null> {
  if (!isValidId(id) || !canAccessLocation(scope, id)) return null;
  const [location] = await getDb().select().from(locations).where(eq(locations._id, id)).limit(1);
  if (!location) return null;
  const counts = await registerCounts([location._id]);
  return toRow(location, counts.get(id) ?? 0);
}

async function requireLocation(scope: LocationScope, id: string): Promise<LocationRow> {
  const location = await findLocation(scope, id);
  if (!location) throw new NotFoundError("Branch not found");
  return location;
}

/** Fields written as given; empty text clears a field. */
function writableFields(input: LocationInput): Partial<LocationRecord> {
  const set: Record<string, unknown> = {};
  for (const key of [
    "name",
    "code",
    "address",
    "phone",
    "email",
    "receiptHeader",
    "receiptFooter",
    "timezone",
    "notes",
  ] as const) {
    if (input[key] !== undefined) set[key] = input[key];
  }
  // G1: empty prints the business's number.
  if (input.taxRegistrationNumber !== undefined) set.taxRegistrationNumber = input.taxRegistrationNumber.trim() || null;
  for (const key of ["isActive", "sellsAtCounter", "stocksInventory", "acceptsReturns"] as const) {
    if (input[key] !== undefined) set[key] = input[key];
  }
  if (input.defaultTaxGroupId !== undefined) set.defaultTaxGroupId = input.defaultTaxGroupId || null;
  if (input.stockFromLocationId !== undefined) set.stockFromLocationId = input.stockFromLocationId || null;
  // A branch that holds its own stock sells from it: no source left behind.
  if (input.stocksInventory === true) set.stockFromLocationId = null;
  return set as Partial<LocationRecord>;
}

/**
 * Kiosk mode: the source a branch would sell from after this write, checked
 * (lib/locations/location-rules.ts `decideStockSource`).
 */
async function assertStockSource(branch: { id?: string; stocksInventory: boolean }, sourceId: string | null): Promise<void> {
  if (!sourceId) return;
  const [source] = isValidId(sourceId)
    ? await getDb()
        .select({ _id: locations._id, isActive: locations.isActive, stocksInventory: locations.stocksInventory })
        .from(locations)
        .where(eq(locations._id, sourceId))
        .limit(1)
    : [];
  if (!source) throw new ValidationError({ stockFromLocationId: ["That branch does not exist"] });
  const decision = decideStockSource(branch, { id: source._id, isActive: source.isActive !== false, stocksInventory: source.stocksInventory !== false });
  if (!decision.allowed) throw new ValidationError({ stockFromLocationId: [decision.reason] });
}

async function assertCodeFree(code: string | undefined, exceptId?: string): Promise<void> {
  if (!code) return;
  const [clash] = await getDb()
    .select({ _id: locations._id })
    .from(locations)
    .where(and(eq(locations.code, code.trim().toUpperCase()), exceptId ? ne(locations._id, exceptId) : undefined))
    .limit(1);
  if (clash) throw new ConflictError("Another branch already has this code");
}

/**
 * A second branch with the same code, an empty one included, as the unique
 * key refuses it: the 409 a MongoDB duplicate key answered with.
 */
function duplicateCode(error: unknown): ApiError | null {
  if (sqlState(error) !== "23505") return null;
  return new ApiError("A record with this code already exists", 409, "DUPLICATE_KEY");
}

/** Makes `id` the one default inside a transaction, so two defaults never coexist. */
async function moveDefaultTo(id: string, set: Partial<LocationRecord>): Promise<void> {
  await withTransaction("locations:set-default", async (tx) => {
    await tx
      .update(locations)
      .set({ isDefault: false })
      .where(and(ne(locations._id, id), eq(locations.isDefault, true)));
    await tx
      .update(locations)
      .set({ ...set, isDefault: true })
      .where(eq(locations._id, id));
  });
}

/**
 * A new branch. The first one a business makes is its default whatever the
 * form said; a later one becomes the default only when asked.
 */
export async function createLocation(scope: LocationScope, input: LocationInput): Promise<LocationRow> {
  enforce(decideBranchAdministration(scope));
  if (!input.name?.trim()) throw new ValidationError("Branch name is required");
  await assertCodeFree(input.code);
  if (input.defaultTaxGroupId) await assertTaxGroupExists(input.defaultTaxGroupId);

  const stocks = input.stocksInventory ?? true;
  await assertStockSource({ stocksInventory: stocks }, stocks ? null : (input.stockFromLocationId ?? null));

  const [anyBranch] = await getDb().select({ _id: locations._id }).from(locations).limit(1);
  const isFirst = !anyBranch;
  const wantsDefault = isFirst || input.isDefault === true;
  enforce(decideBranchFlags({ isDefault: false, isActive: true }, { isDefault: wantsDefault, isActive: input.isActive ?? true }));

  const fields = writableFields({ ...input, isActive: input.isActive ?? true, stocksInventory: stocks });
  applyFieldRules(fields as Record<string, unknown>, LOCATION_RULES, { requireAll: true });
  // Saved as not-default, then moved: the move clears the old default in the
  // same transaction that sets the new one.
  let created: { _id: string } | undefined;
  try {
    [created] = await getDb()
      .insert(locations)
      .values({ ...(fields as typeof locations.$inferInsert), name: fields.name!, isDefault: false })
      .returning({ _id: locations._id });
  } catch (error) {
    throw duplicateCode(error) ?? error;
  }
  if (wantsDefault) await moveDefaultTo(created!._id, {});
  return requireLocation({ locationIds: null, registerIds: null }, created!._id);
}

/** Edits a branch in the caller's scope; default and active flags go through the rules. */
export async function updateLocation(
  scope: LocationScope,
  id: string,
  input: LocationInput,
): Promise<{ before: LocationRow; after: LocationRow }> {
  const before = await requireLocation(scope, id);
  if (input.name !== undefined && !input.name.trim()) throw new ValidationError("Branch name is required");
  if (input.isDefault === true && !before.isDefault) enforce(decideBranchAdministration(scope));
  enforce(decideBranchFlags(before, { isDefault: input.isDefault, isActive: input.isActive }));
  if (input.code !== undefined) await assertCodeFree(input.code, id);
  if (input.defaultTaxGroupId) await assertTaxGroupExists(input.defaultTaxGroupId);
  // Kiosk mode: the source this branch sells from, and the kiosks that sell from this one.
  const stocks = input.stocksInventory ?? before.stocksInventory;
  const source = stocks ? null : input.stockFromLocationId !== undefined ? input.stockFromLocationId : before.stockFromLocationId;
  await assertStockSource({ id, stocksInventory: stocks }, source);
  if (input.isActive === false || input.stocksInventory === false) {
    const [dependents] = await getDb()
      .select({ count: count() })
      .from(locations)
      .where(and(eq(locations.stockFromLocationId, id), eq(locations.isActive, true), eq(locations.stocksInventory, false)));
    enforce(decideStockSourceFlags({ isActive: input.isActive, stocksInventory: input.stocksInventory }, dependents?.count ?? 0));
  }

  const set = writableFields(input);
  if (stocks && input.stockFromLocationId !== undefined) set.stockFromLocationId = null;
  applyFieldRules(set as Record<string, unknown>, LOCATION_RULES);
  try {
    if (input.isDefault === true && !before.isDefault) {
      await moveDefaultTo(id, set);
    } else if (Object.keys(set).length > 0) {
      await getDb().update(locations).set(set).where(eq(locations._id, id));
    }
  } catch (error) {
    throw duplicateCode(error) ?? error;
  }
  return { before, after: await requireLocation(scope, id) };
}

/** Deletes a branch nothing refers to; anything in use is switched off instead. */
export async function deleteLocation(scope: LocationScope, id: string): Promise<LocationRow> {
  enforce(decideBranchAdministration(scope));
  const location = await requireLocation(scope, id);
  enforce(decideBranchDeletion(location, await countReferences("Location", id)));
  await getDb().delete(locations).where(eq(locations._id, id));
  return location;
}

/** Throws unless every id is a branch in the caller's scope. */
export async function assertLocationsInScope(scope: LocationScope, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  if (ids.some((id) => !isValidId(id) || !canAccessLocation(scope, id))) {
    throw new AuthorizationError("You do not have access to one of these branches");
  }
  const [found] = await getDb()
    .select({ count: count() })
    .from(locations)
    .where(inArray(locations._id, [...ids]));
  if ((found?.count ?? 0) !== new Set(ids).size) throw new ValidationError("One of these branches does not exist");
}
