import "server-only";

import { asc, desc, eq, ilike, inArray, isNull, or } from "drizzle-orm";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import type { CommissionRuleFacts } from "@/lib/hr/commission-rules";
import type { CommissionRuleInput } from "@/lib/hr/commission-schemas";
import { getDb } from "@/lib/pg/client";
import { brands, categories, commissionRules, products, roles, users } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";

/**
 * HR → Payroll → Commission rules (docs/HRM_PLAN.md P28 b): the rules kept,
 * written by those holding `hr.run_payroll`, read with `hr.view_pay`. The
 * calculation (lib/hr/commission.ts) reads them whatever the HR switch says;
 * only managing them is behind it.
 *
 * A rule changed or deleted moves the commission the reports show for the
 * days it covered; an approved pay run keeps what it paid (§9). To stop a rule
 * from a day on, give it a last day.
 *
 * The activity log names what changed, never a sum of money (P34): the bonus
 * amounts and targets are left out of its snapshot.
 */

export interface CommissionRuleView extends CommissionRuleFacts {
  name: string;
  /** The role, the person and the category, brand or product, by name. */
  roleName: string | null;
  userName: string | null;
  scopeName: string | null;
  byName: string | null;
  updatedAt: string;
}

const num = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

type RuleRow = typeof commissionRules.$inferSelect;

function factsOf(row: RuleRow): CommissionRuleFacts {
  return {
    id: row._id,
    kind: row.kind,
    appliesTo: row.appliesTo,
    roleId: row.roleId ?? null,
    userId: row.userId ?? null,
    scope: row.scope,
    scopeId: row.scopeId ?? null,
    rate: num(row.rate),
    period: row.period ?? null,
    threshold: num(row.threshold),
    bonusAmount: num(row.bonusAmount),
    bonusRate: num(row.bonusRate),
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo ?? null,
    isActive: row.isActive,
  };
}

/** Every rule, as the calculation reads them (switched off ones too: it skips those itself). */
export async function listCommissionRuleFacts(): Promise<CommissionRuleFacts[]> {
  const rows = await getDb().select().from(commissionRules).orderBy(asc(commissionRules.effectiveFrom), asc(commissionRules._id));
  return rows.map(factsOf);
}

/** The names a rule's ids point at, for the list. */
async function namesFor(rows: readonly RuleRow[]): Promise<Map<string, string>> {
  const pick = (predicate: (row: RuleRow) => string | null | undefined) => [...new Set(rows.map(predicate).filter((id): id is string => Boolean(id)))];
  const roleIds = pick((row) => row.roleId);
  const userIds = pick((row) => row.userId);
  const scoped = (scope: RuleRow["scope"]) => pick((row) => (row.scope === scope ? row.scopeId : null));
  const [roleRows, userRows, categoryRows, brandRows, productRows] = await Promise.all([
    roleIds.length ? getDb().select({ id: roles._id, name: roles.name }).from(roles).where(inArray(roles._id, roleIds)) : [],
    userIds.length ? getDb().select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds)) : [],
    scoped("category").length ? getDb().select({ id: categories._id, name: categories.name }).from(categories).where(inArray(categories._id, scoped("category"))) : [],
    scoped("brand").length ? getDb().select({ id: brands._id, name: brands.name }).from(brands).where(inArray(brands._id, scoped("brand"))) : [],
    scoped("product").length ? getDb().select({ id: products._id, name: products.name }).from(products).where(inArray(products._id, scoped("product"))) : [],
  ]);
  return new Map([...roleRows, ...userRows, ...categoryRows, ...brandRows, ...productRows].map((row) => [row.id, row.name]));
}

function viewOf(row: RuleRow, names: ReadonlyMap<string, string>): CommissionRuleView {
  return {
    ...factsOf(row),
    name: row.name,
    roleName: row.roleId ? (names.get(row.roleId) ?? null) : null,
    userName: row.userId ? (names.get(row.userId) ?? null) : null,
    scopeName: row.scopeId ? (names.get(row.scopeId) ?? null) : null,
    byName: row.byName ?? null,
    updatedAt: new Date(row.updatedAt ?? row.createdAt).toISOString(),
  };
}

/** The rules for the tab: in force and coming first, then the ended and switched off; the newest start first within each. */
export async function listCommissionRules(options: { userId?: string } = {}): Promise<CommissionRuleView[]> {
  const rows = await getDb().select().from(commissionRules).orderBy(desc(commissionRules.effectiveFrom), desc(commissionRules._id));
  const names = await namesFor(rows);
  return rows.map((row) => viewOf(row, names)).filter((rule) => !options.userId || rule.appliesTo !== "person" || rule.userId === options.userId);
}

/** The role, person and item a rule points at must exist. */
async function assertTargets(input: CommissionRuleInput): Promise<void> {
  const exists = async (table: typeof roles | typeof categories | typeof brands | typeof products, id: string) =>
    (await getDb().select({ id: table._id }).from(table).where(eq(table._id, id)).limit(1)).length > 0;
  if (input.appliesTo === "role" && !(await exists(roles, input.roleId!))) throw new ValidationError({ roleId: ["That role no longer exists"] });
  if (input.appliesTo === "person" && (await getDb().select({ id: users.id }).from(users).where(eq(users.id, input.userId!)).limit(1)).length === 0) {
    throw new ValidationError({ userId: ["That login no longer exists"] });
  }
  if (input.scope !== "all") {
    const table = input.scope === "category" ? categories : input.scope === "brand" ? brands : products;
    if (!(await exists(table, input.scopeId!))) throw new ValidationError({ scopeId: ["That item no longer exists"] });
  }
}

/** The columns a rule's input writes: only the fields its kind, audience and scope use. */
function valuesOf(input: CommissionRuleInput) {
  const bonus = input.kind === "target_bonus";
  // BT port wave 5: a `service` rule pays a percent of the service (`rate`) or a fixed amount per service (`bonusAmount`).
  const service = input.kind === "service";
  const serviceRate = service && input.rate !== null && input.rate !== undefined;
  return {
    name: input.name,
    kind: input.kind,
    appliesTo: input.appliesTo,
    roleId: input.appliesTo === "role" ? input.roleId! : null,
    userId: input.appliesTo === "person" ? input.userId! : null,
    scope: input.scope,
    scopeId: input.scope === "all" ? null : input.scopeId!,
    rate: bonus ? null : (input.rate ?? null),
    period: bonus ? (input.period ?? null) : null,
    threshold: bonus ? (input.threshold ?? null) : null,
    bonusAmount: bonus ? input.bonusAmount || null : service && !serviceRate ? input.bonusAmount || null : null,
    bonusRate: bonus ? input.bonusRate || null : null,
    effectiveFrom: input.effectiveFrom,
    effectiveTo: input.effectiveTo ?? null,
    isActive: input.isActive ?? true,
  };
}

/** What the activity log keeps of a rule: what it is and when, never a sum of money (P34). */
function auditSnapshot(row: RuleRow): Record<string, unknown> {
  return {
    name: row.name,
    kind: row.kind,
    appliesTo: row.appliesTo,
    roleId: row.roleId ?? null,
    userId: row.userId ?? null,
    scope: row.scope,
    scopeId: row.scopeId ?? null,
    period: row.period ?? null,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo ?? null,
    isActive: row.isActive,
  };
}

/** The money fields that changed, by name only. */
function changedAmounts(before: RuleRow | null, after: RuleRow | null): string[] {
  const keys = ["rate", "threshold", "bonusAmount", "bonusRate"] as const;
  return keys.filter((key) => num(before?.[key]) !== num(after?.[key]));
}

export interface RuleActor {
  userId: string;
  name: string | null;
  audit: AuditContext;
}

async function readRule(id: string): Promise<RuleRow> {
  const [row] = await getDb().select().from(commissionRules).where(eq(commissionRules._id, id.toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Commission rule");
  return row;
}

async function viewById(id: string): Promise<CommissionRuleView> {
  const row = await readRule(id);
  return viewOf(row, await namesFor([row]));
}

export async function createCommissionRule(input: CommissionRuleInput, actor: RuleActor): Promise<CommissionRuleView> {
  await assertTargets(input);
  const [row] = await withTransaction("hr.commission-rule.create", (tx) =>
    tx
      .insert(commissionRules)
      .values({ ...valuesOf(input), byUserId: actor.userId, byName: actor.name })
      .returning(),
  );
  await audit(actor.audit, {
    action: "CREATE",
    resource: "commissionRule",
    resourceId: row!._id,
    resourceName: row!.name,
    changes: { after: auditSnapshot(row!), fields: changedAmounts(null, row!), summary: `Added the commission rule ${row!.name}` },
  });
  return viewById(row!._id);
}

export async function updateCommissionRule(id: string, input: CommissionRuleInput, actor: RuleActor): Promise<CommissionRuleView> {
  const before = await readRule(id);
  await assertTargets(input);
  const [row] = await withTransaction("hr.commission-rule.update", (tx) =>
    tx
      .update(commissionRules)
      .set({ ...valuesOf(input), byUserId: actor.userId, byName: actor.name, updatedAt: new Date() })
      .where(eq(commissionRules._id, before._id))
      .returning(),
  );
  if (!row) throw new NotFoundError("Commission rule");
  const fields = [
    ...Object.keys(auditSnapshot(row)).filter((key) => JSON.stringify(auditSnapshot(before)[key]) !== JSON.stringify(auditSnapshot(row)[key])),
    ...changedAmounts(before, row),
  ];
  if (fields.length > 0) {
    await audit(actor.audit, {
      action: "UPDATE",
      resource: "commissionRule",
      resourceId: row._id,
      resourceName: row.name,
      changes: { before: auditSnapshot(before), after: auditSnapshot(row), fields, summary: `Changed the commission rule ${row.name}: ${fields.join(", ")}` },
    });
  }
  return viewById(row._id);
}

export async function deleteCommissionRule(id: string, actor: RuleActor): Promise<void> {
  const before = await readRule(id);
  await withTransaction("hr.commission-rule.delete", (tx) => tx.delete(commissionRules).where(eq(commissionRules._id, before._id)));
  await audit(actor.audit, {
    action: "DELETE",
    resource: "commissionRule",
    resourceId: before._id,
    resourceName: before.name,
    changes: { before: auditSnapshot(before), summary: `Deleted the commission rule ${before.name}` },
  });
}

export interface CommissionRuleOptions {
  roles: Array<{ id: string; name: string }>;
  people: Array<{ id: string; name: string }>;
  categories: Array<{ id: string; name: string }>;
  brands: Array<{ id: string; name: string }>;
  /** BT port wave 5: the shop has appointments, so a rule may be of the kind `service`. */
  serviceKind?: boolean;
}

/**
 * What a rule can point at, for the rule dialog: roles in use, logins,
 * categories and brands. Products are searched (`searchRuleProducts`), there
 * can be thousands.
 */
export async function commissionRuleOptions(): Promise<CommissionRuleOptions> {
  const [roleRows, people, categoryRows, brandRows] = await Promise.all([
    getDb().select({ id: roles._id, name: roles.name }).from(roles).where(isNull(roles.archivedAt)).orderBy(asc(roles.name)),
    getDb().select({ id: users.id, name: users.name }).from(users).orderBy(asc(users.name)),
    getDb().select({ id: categories._id, name: categories.name }).from(categories).orderBy(asc(categories.name)),
    getDb().select({ id: brands._id, name: brands.name }).from(brands).orderBy(asc(brands.name)),
  ]);
  return { roles: roleRows, people, categories: categoryRows, brands: brandRows };
}

/** Up to 20 products whose name or SKU holds the text. */
export async function searchRuleProducts(text: string): Promise<Array<{ id: string; name: string }>> {
  const term = text.trim().slice(0, 80);
  if (!term) return [];
  const like = `%${term.replace(/[\%_]/g, (char) => `\${char}`)}%`;
  return getDb()
    .select({ id: products._id, name: products.name })
    .from(products)
    .where(or(ilike(products.name, like), ilike(products.sku, like)))
    .orderBy(asc(products.name))
    .limit(20);
}
