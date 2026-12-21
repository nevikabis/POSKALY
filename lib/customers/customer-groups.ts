import "server-only";

import { asc, count, desc, eq, inArray } from "drizzle-orm";
import { byBytes, isUniqueViolation } from "@/lib/access/pg-helpers";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { isGroupDiscountPercent, normalizeGroupDiscountPercent } from "@/lib/customers/group-pricing";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { isValidId } from "@/lib/ids";
import { checkGroupFields } from "@/lib/parties/party-validation";
import { getDb } from "@/lib/pg/client";
import { customerGroups, customers, locations } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { resolveCreatedLocation } from "@/lib/customers/customers";
import { BADGE_COLOURS, type BadgeColour } from "@/lib/marketing/marketing-values";
import { businessLanguages } from "@/lib/customers/customer-marketing";
import type { CustomerFormOptions, CustomerGroupRow } from "@/lib/customers/customer-types";

/**
 * Customer groups: the one writer of the `customer_groups` table. A group is
 * a label (Wholesale, Staff, VIP) the list filters by and the reports group
 * by, and a price: its customers pay a product's own price for the group,
 * else the shelf price less the group's `discountPercent`
 * (lib/customers/group-pricing.ts), which moves only with
 * `customers.manage_credit`. Its name is unique whatever its case. A group with customers in it is
 * not deleted: they are moved first, so nobody's group changes by surprise.
 * Its badge has a colour from a fixed list (docs/CRM_PLAN.md P8), grey when none.
 */

type GroupRecord = typeof customerGroups.$inferSelect;

/** The unique index on the folded name. */
const NAME_KEY = "customer_groups_name_key_key";

/** The name folded for the uniqueness check, as the schema's hook folded it. */
function nameKeyOf(name: unknown): string {
  return String(name ?? "").trim().toLocaleLowerCase("en");
}

function toRow(group: GroupRecord, customerCount: number): CustomerGroupRow {
  return {
    id: group._id,
    name: group.name,
    description: group.description ?? "",
    discountPercent: normalizeGroupDiscountPercent(group.discountPercent),
    colour: group.colour ?? null,
    customerCount,
    createdAt: new Date(group.createdAt ?? 0).toISOString(),
  };
}

/** Who changes a group: its discount is money, so it moves only with `customers.manage_credit`. */
export interface CustomerGroupActor {
  canManageCredit: boolean;
}

/** A group's discount (lib/customers/group-pricing.ts) changes what its customers pay: the credit permission's, like a credit limit. */
function assertGroupDiscount(actor: CustomerGroupActor, wanted: number | undefined, current: number): void {
  if (wanted === undefined) return;
  // Refused, not rounded: 12.345 is a typo the model would refuse too.
  if (!isGroupDiscountPercent(wanted)) throw new ValidationError({ discountPercent: ["Enter a discount from 0 to 100, with at most 2 decimals"] });
  if (normalizeGroupDiscountPercent(wanted) === current) return;
  if (!actor.canManageCredit) throw new AuthorizationError("Setting a group's price discount needs the credit permission");
}

async function counts(ids: string[], executor: Executor = getDb()): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await executor
    .select({ groupId: customers.groupId, count: count() })
    .from(customers)
    .where(inArray(customers.groupId, ids))
    .groupBy(customers.groupId);
  return new Map(rows.map((row) => [String(row.groupId), Number(row.count)]));
}

export async function listCustomerGroups(): Promise<CustomerGroupRow[]> {
  const groups = await getDb().select().from(customerGroups).orderBy(asc(byBytes(customerGroups.nameKey)));
  const counted = await counts(groups.map((group) => group._id));
  return groups.map((group) => toRow(group, counted.get(group._id) ?? 0));
}

async function findGroup(id: string, executor: Executor = getDb()): Promise<GroupRecord | null> {
  if (!isValidId(id)) return null;
  const [group] = await executor.select().from(customerGroups).where(eq(customerGroups._id, id.toLowerCase())).limit(1);
  return group ?? null;
}

async function requireGroup(id: string): Promise<GroupRecord> {
  const group = await findGroup(id);
  if (!group) throw new NotFoundError("Customer group");
  return group;
}

function nameTaken(): ConflictError {
  return new ConflictError("Another group already has this name");
}

/** A badge colour as stored: one of the list, or null for grey (P8). */
function colourOf(value: string | null | undefined): BadgeColour | null {
  if (value === null || value === undefined || value === "") return null;
  if (!(BADGE_COLOURS as readonly string[]).includes(value)) throw new ValidationError({ colour: ["Choose one of the colours"] });
  return value as BadgeColour;
}

/** A new group's row, through the schema's setters, validators and name-key hook. */
async function insertGroup(
  executor: Executor,
  input: { name: string; description?: string; discountPercent?: number; colour?: BadgeColour | null },
): Promise<GroupRecord> {
  const values: Record<string, unknown> = {
    name: input.name,
    ...(input.description !== undefined ? { description: input.description } : {}),
    discountPercent: input.discountPercent ?? 0,
  };
  checkGroupFields(values, { requireAll: true });
  const now = new Date();
  const [group] = await executor
    .insert(customerGroups)
    .values({
      name: values.name as string,
      nameKey: nameKeyOf(values.name),
      description: (values.description as string | undefined) ?? null,
      discountPercent: values.discountPercent as number,
      colour: input.colour ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return group!;
}

export async function createCustomerGroup(
  input: { name: string; description?: string; discountPercent?: number; colour?: string | null },
  actor: CustomerGroupActor = { canManageCredit: false },
): Promise<CustomerGroupRow> {
  const name = input.name.trim();
  if (!name) throw new ValidationError({ name: ["Group name is required"] });
  assertGroupDiscount(actor, input.discountPercent, 0);
  try {
    const group = await insertGroup(getDb(), {
      name,
      description: input.description?.trim() || undefined,
      discountPercent: normalizeGroupDiscountPercent(input.discountPercent),
      colour: colourOf(input.colour),
    });
    return toRow(group, 0);
  } catch (error) {
    if (isUniqueViolation(error, NAME_KEY)) throw nameTaken();
    throw error;
  }
}

export async function updateCustomerGroup(
  id: string,
  input: { name?: string; description?: string; discountPercent?: number; colour?: string | null },
  actor: CustomerGroupActor = { canManageCredit: false },
): Promise<{ before: CustomerGroupRow; after: CustomerGroupRow }> {
  const current = await requireGroup(id);
  const counted = await counts([current._id]);
  const before = toRow(current, counted.get(current._id) ?? 0);
  assertGroupDiscount(actor, input.discountPercent, before.discountPercent);
  // What the document would hold after the edit; only what differs is written, as `save()` did.
  const next: Record<string, unknown> = {};
  if (input.discountPercent !== undefined) next.discountPercent = normalizeGroupDiscountPercent(input.discountPercent);
  if (input.name !== undefined) {
    if (!input.name.trim()) throw new ValidationError({ name: ["Group name is required"] });
    next.name = input.name.trim();
  }
  if (input.description !== undefined) next.description = input.description.trim() || undefined;
  checkGroupFields(next);
  const changes: Partial<typeof customerGroups.$inferInsert> = {};
  if (next.name !== undefined && next.name !== current.name) {
    changes.name = next.name as string;
    changes.nameKey = nameKeyOf(next.name);
  }
  if ("description" in next && ((next.description as string | undefined) ?? null) !== current.description) {
    changes.description = (next.description as string | undefined) ?? null;
  }
  if (next.discountPercent !== undefined && Number(next.discountPercent) !== Number(current.discountPercent)) {
    changes.discountPercent = next.discountPercent as number;
  }
  if (input.colour !== undefined) {
    const colour = colourOf(input.colour);
    if (colour !== (current.colour ?? null)) changes.colour = colour;
  }
  let saved = current;
  if (Object.keys(changes).length > 0) {
    try {
      const [row] = await getDb().update(customerGroups).set(changes).where(eq(customerGroups._id, current._id)).returning();
      saved = row ?? current;
    } catch (error) {
      if (isUniqueViolation(error, NAME_KEY)) throw nameTaken();
      throw error;
    }
  }
  return { before, after: toRow(saved, before.customerCount) };
}

/**
 * Deletes a group. One with customers in it is refused (409,
 * `details.customerCount`) unless `moveTo` says where they go — another
 * group's id, or "none" for No group — and then they are moved and the group
 * deleted in one transaction (gap B). Returns the group as it was, with how
 * many customers were in it, and where they went.
 */
export async function deleteCustomerGroup(
  id: string,
  options: { moveTo?: string | null } = {},
): Promise<CustomerGroupRow & { movedTo: string | null }> {
  const group = await requireGroup(id);
  const moveTo = options.moveTo ?? null;
  if (moveTo && moveTo !== "none") {
    if (moveTo === id) throw new ValidationError({ moveTo: ["Choose another group to move its customers to"] });
    if (!(await findGroup(moveTo))) {
      throw new ValidationError({ moveTo: ["That group does not exist"] });
    }
  }
  return withTransaction("customerGroup.delete", async (tx) => {
    const [counted] = await tx.select({ n: count() }).from(customers).where(eq(customers.groupId, group._id));
    const inGroup = Number(counted?.n ?? 0);
    if (inGroup > 0 && !moveTo) {
      throw new ConflictError(
        `${inGroup} customer${inGroup === 1 ? " is" : "s are"} in this group. Move them to another group first.`,
        { customerCount: inGroup },
      );
    }
    if (inGroup > 0) {
      const target = moveTo === "none" ? null : moveTo!.toLowerCase();
      await tx.update(customers).set({ groupId: target }).where(eq(customers.groupId, group._id));
    }
    // A product's prices for the group go with it (ON DELETE CASCADE), as before: nothing checked them.
    await tx.delete(customerGroups).where(eq(customerGroups._id, group._id));
    return { ...toRow(group, inGroup), movedTo: inGroup > 0 ? moveTo : null };
  });
}

/** Groups by folded name, for the import's "Group" column; missing ones are made. */
export async function resolveGroupsByName(
  names: readonly string[],
  options: { create: boolean },
): Promise<Map<string, string | null>> {
  const wanted = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
  const result = new Map<string, string | null>();
  if (wanted.length === 0) return result;
  const db = getDb();
  const keys = wanted.map((name) => name.toLocaleLowerCase("en"));
  const found = await db
    .select({ _id: customerGroups._id, nameKey: customerGroups.nameKey })
    .from(customerGroups)
    .where(inArray(customerGroups.nameKey, keys));
  const byKey = new Map(found.map((group) => [group.nameKey, group._id]));
  for (const name of wanted) {
    const key = name.toLocaleLowerCase("en");
    let id = byKey.get(key) ?? null;
    if (!id && options.create) {
      try {
        id = (await insertGroup(db, { name: name.slice(0, 60) }))._id;
      } catch (error) {
        if (!isUniqueViolation(error, NAME_KEY)) throw error;
        const [raced] = await db
          .select({ _id: customerGroups._id })
          .from(customerGroups)
          .where(eq(customerGroups.nameKey, key))
          .limit(1);
        id = raced?._id ?? null;
      }
      if (id) byKey.set(key, id);
    }
    result.set(key, id);
  }
  return result;
}

/** The groups, branches and languages the customer form and the list's filters offer. */
export async function customerFormOptions(scope: LocationScope): Promise<CustomerFormOptions> {
  const [groups, branchRows, fallback, languages] = await Promise.all([
    listCustomerGroups(),
    getDb()
      .select({ _id: locations._id, name: locations.name, isActive: locations.isActive })
      .from(locations)
      .orderBy(desc(locations.isDefault), asc(byBytes(locations.name))),
    resolveCreatedLocation(scope),
    businessLanguages(),
  ]);
  const branches = branchRows.map((location) => ({
    id: location._id,
    name: location.name,
    isActive: location.isActive !== false,
  }));
  return {
    groups,
    branches,
    myBranchIds: branches.filter((branch) => branch.isActive && canAccessLocation(scope, branch.id)).map((branch) => branch.id),
    defaultLocationId: fallback ? String(fallback) : null,
    languages: languages.languages,
    defaultLanguage: languages.defaultLanguage,
  };
}
