import "server-only";
import { isValidId } from "@/lib/ids";

import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { applyFieldRules, type FieldRule } from "@/lib/access/field-rules";
import {
  canAccessLocation,
  canAccessRegister,
  type LocationScope,
} from "@/lib/access/scope";
import {
  decideRegisterDeletion,
  decideRegisterPlacement,
  type Decision,
} from "@/lib/locations/location-rules";
import { countReferences } from "@/lib/locations/references";
import { getDb } from "@/lib/pg/client";
import { locations, registers } from "@/lib/pg/schema";
import { sqlState } from "@/lib/pg/transaction";

/**
 * Registers: the one writer of the `registers` table (Settings →
 * Registers), the reader the staff form and the till's register picker use.
 *
 * A register replaces main-app's device `terminalId`: a device picks one
 * (T1 keeps the pick in localStorage), a register session belongs to one, and
 * its code and receipt prefix go on what it prints. It stays at the branch it
 * was made for.
 *
 * Scope: a register is visible when its branch is in the caller's branch
 * scope and the register itself in their register scope (lib/access/scope.ts).
 */

export interface RegisterRow {
  id: string;
  locationId: string;
  locationName: string;
  /** The branch is switched on and sells over a counter: the till may open here. */
  locationSells: boolean;
  name: string;
  code: string;
  receiptPrefix: string;
  printerProfile: string;
  drawerKick: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RegisterInput {
  locationId?: string;
  name?: string;
  code?: string;
  receiptPrefix?: string;
  printerProfile?: string;
  drawerKick?: boolean;
  isActive?: boolean;
}

type RegisterRecord = typeof registers.$inferSelect;
type BranchFacts = { _id: string; name: string; isActive?: boolean; sellsAtCounter?: boolean };

/** What the register schema did to a value on its way in (models/register.model.ts). */
const REGISTER_RULES: Record<string, FieldRule> = {
  locationId: { required: "A register belongs to a branch" },
  name: { required: "Register name is required", trim: true, maxlength: [100, "Register name cannot exceed 100 characters"] },
  code: {
    required: "Register code is required",
    trim: true,
    uppercase: true,
    maxlength: [10, "Register code cannot exceed 10 characters"],
    match: [/^[A-Z0-9-]+$/, "Register code may hold letters, digits and dashes only"],
  },
  receiptPrefix: {
    trim: true,
    uppercase: true,
    maxlength: [10, "Receipt prefix cannot exceed 10 characters"],
    match: [/^[A-Z0-9-]*$/, "Receipt prefix may hold letters, digits and dashes only"],
  },
  printerProfile: { trim: true, maxlength: 100 },
};

function toRow(register: RegisterRecord, branch: BranchFacts | undefined): RegisterRow {
  return {
    id: register._id,
    locationId: register.locationId,
    locationName: branch?.name ?? "",
    locationSells: Boolean(branch && branch.isActive !== false && branch.sellsAtCounter !== false),
    name: register.name,
    code: register.code,
    receiptPrefix: register.receiptPrefix ?? "",
    printerProfile: register.printerProfile ?? "",
    drawerKick: register.drawerKick !== false,
    isActive: register.isActive !== false,
    createdAt: (register.createdAt ?? new Date(0)).toISOString(),
    updatedAt: (register.updatedAt ?? new Date(0)).toISOString(),
  };
}

function enforce(decision: Decision): void {
  if (!decision.allowed) throw new ValidationError(decision.reason);
}

function registerScopeConditions(scope: LocationScope): Array<SQL | undefined> {
  const validIds = (ids: readonly string[]) => ids.filter((id) => isValidId(id));
  return [
    scope.registerIds === null
      ? undefined
      : validIds(scope.registerIds).length > 0
        ? inArray(registers._id, validIds(scope.registerIds))
        : sql`false`,
    scope.locationIds === null
      ? undefined
      : validIds(scope.locationIds).length > 0
        ? inArray(registers.locationId, validIds(scope.locationIds))
        : sql`false`,
  ];
}

async function withBranches(rows: RegisterRecord[]): Promise<RegisterRow[]> {
  const ids = [...new Set(rows.map((register) => register.locationId))];
  const branches = ids.length
    ? await getDb()
        .select({ _id: locations._id, name: locations.name, isActive: locations.isActive, sellsAtCounter: locations.sellsAtCounter })
        .from(locations)
        .where(inArray(locations._id, ids))
    : [];
  const byId = new Map(branches.map((branch) => [branch._id, branch]));
  return rows.map((register) => toRow(register, byId.get(register.locationId)));
}

/** The registers the caller may see, by branch then name. */
export async function listRegisters(
  scope: LocationScope,
  options: { locationId?: string; includeInactive?: boolean } = {},
): Promise<RegisterRow[]> {
  const conditions = registerScopeConditions(scope);
  if (options.locationId) {
    if (!isValidId(options.locationId) || !canAccessLocation(scope, options.locationId)) return [];
    conditions[1] = eq(registers.locationId, options.locationId);
  }
  if (options.includeInactive === false) conditions.push(eq(registers.isActive, true));
  const rows = await getDb()
    .select()
    .from(registers)
    .where(and(...conditions))
    .orderBy(asc(registers.locationId), asc(sql`${registers.name} collate "C"`));
  const withNames = await withBranches(rows);
  return withNames.sort((a, b) => a.locationName.localeCompare(b.locationName) || a.name.localeCompare(b.name));
}

export async function findRegister(scope: LocationScope, id: string): Promise<RegisterRow | null> {
  if (!isValidId(id) || !canAccessRegister(scope, id)) return null;
  const [register] = await getDb().select().from(registers).where(eq(registers._id, id)).limit(1);
  if (!register || !canAccessLocation(scope, register.locationId)) return null;
  return (await withBranches([register]))[0] ?? null;
}

async function requireRegister(scope: LocationScope, id: string): Promise<RegisterRow> {
  const register = await findRegister(scope, id);
  if (!register) throw new NotFoundError("Register not found");
  return register;
}

async function assertPlacement(scope: LocationScope, locationId: string): Promise<void> {
  if (!isValidId(locationId) || !canAccessLocation(scope, locationId)) {
    throw new NotFoundError("Branch not found");
  }
  const [branch] = await getDb()
    .select({ isActive: locations.isActive, sellsAtCounter: locations.sellsAtCounter })
    .from(locations)
    .where(eq(locations._id, locationId))
    .limit(1);
  enforce(
    decideRegisterPlacement(
      branch ? { isActive: branch.isActive !== false, sellsAtCounter: branch.sellsAtCounter !== false } : null,
    ),
  );
}

/** The unique key on (branch, code) refused the write. */
function isDuplicateKey(error: unknown): boolean {
  return sqlState(error) === "23505";
}

function writableFields(input: RegisterInput): Partial<RegisterRecord> {
  const set: Record<string, unknown> = {};
  for (const key of ["name", "code", "receiptPrefix", "printerProfile", "drawerKick", "isActive"] as const) {
    if (input[key] !== undefined) set[key] = input[key];
  }
  return set as Partial<RegisterRecord>;
}

export async function createRegister(scope: LocationScope, input: RegisterInput): Promise<RegisterRow> {
  if (!input.locationId) throw new ValidationError("A register belongs to a branch");
  if (!input.name?.trim()) throw new ValidationError("Register name is required");
  if (!input.code?.trim()) throw new ValidationError("Register code is required");
  await assertPlacement(scope, input.locationId);
  const fields = { ...writableFields(input), locationId: input.locationId } as Record<string, unknown>;
  applyFieldRules(fields, REGISTER_RULES, { requireAll: true });
  try {
    const [register] = await getDb()
      .insert(registers)
      .values(fields as typeof registers.$inferInsert)
      .returning({ _id: registers._id });
    return requireRegister({ locationIds: null, registerIds: null }, register!._id);
  } catch (error) {
    if (isDuplicateKey(error)) throw new ConflictError("This branch already has a register with this code");
    throw error;
  }
}

/**
 * Edits a register. It stays at its branch: its sessions and sales are that
 * branch's, so a move would rewrite where past money was taken.
 */
export async function updateRegister(
  scope: LocationScope,
  id: string,
  input: RegisterInput,
): Promise<{ before: RegisterRow; after: RegisterRow }> {
  const before = await requireRegister(scope, id);
  if (input.locationId !== undefined && input.locationId !== before.locationId) {
    throw new ValidationError("A register stays at its branch; add a new one at the other branch instead");
  }
  if (input.name !== undefined && !input.name.trim()) throw new ValidationError("Register name is required");
  if (input.code !== undefined && !input.code.trim()) throw new ValidationError("Register code is required");
  if (input.isActive === true && !before.isActive) await assertPlacement(scope, before.locationId);
  const set = writableFields(input);
  if (Object.keys(set).length > 0) {
    applyFieldRules(set as Record<string, unknown>, REGISTER_RULES);
    try {
      await getDb().update(registers).set(set).where(eq(registers._id, id));
    } catch (error) {
      if (isDuplicateKey(error)) throw new ConflictError("This branch already has a register with this code");
      throw error;
    }
  }
  return { before, after: await requireRegister(scope, id) };
}

export async function deleteRegister(scope: LocationScope, id: string): Promise<RegisterRow> {
  const register = await requireRegister(scope, id);
  enforce(decideRegisterDeletion(await countReferences("Register", id)));
  await getDb().delete(registers).where(eq(registers._id, id));
  return register;
}

/** Throws unless every id is a register in the caller's scope at one of `locationIds` (when given). */
export async function assertRegistersInScope(
  scope: LocationScope,
  ids: readonly string[],
  locationIds: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  const rows = await Promise.all(ids.map((id) => findRegister(scope, id)));
  if (rows.some((row) => !row)) throw new ValidationError("One of these registers does not exist");
  if (locationIds.length > 0 && rows.some((row) => !locationIds.includes(row!.locationId))) {
    throw new ValidationError("A register must stand at one of the branches given");
  }
}

/** One branch's registers for the till's picker. */
export interface TillBranch {
  id: string;
  name: string;
  code: string;
  registers: Array<Pick<RegisterRow, "id" | "name" | "code" | "receiptPrefix" | "printerProfile" | "drawerKick">>;
}

/**
 * Where this account may stand: active registers at active branches that
 * sell over a counter, inside its scope, grouped by branch. The till's
 * register picker (T1) offers exactly these and keeps the pick per device.
 */
export async function listRegistersForTill(scope: LocationScope): Promise<TillBranch[]> {
  const rows = (await listRegisters(scope, { includeInactive: false })).filter((row) => row.locationSells);
  const branches = new Map<string, TillBranch>();
  if (rows.length === 0) return [];
  const codes = await getDb()
    .select({ _id: locations._id, code: locations.code })
    .from(locations)
    .where(inArray(locations._id, [...new Set(rows.map((row) => row.locationId))]));
  const codeById = new Map(codes.map((row) => [row._id, row.code ?? ""]));
  for (const row of rows) {
    const branch =
      branches.get(row.locationId) ??
      { id: row.locationId, name: row.locationName, code: codeById.get(row.locationId) ?? "", registers: [] };
    branch.registers.push({
      id: row.id,
      name: row.name,
      code: row.code,
      receiptPrefix: row.receiptPrefix,
      printerProfile: row.printerProfile,
      drawerKick: row.drawerKick,
    });
    branches.set(row.locationId, branch);
  }
  return [...branches.values()];
}
