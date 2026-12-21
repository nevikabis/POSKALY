import "server-only";

import { and, asc, count, eq, inArray, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { serializeRows } from "@/lib/api/list-query";
import { auditCreate, auditDelete, auditUpdate, createSystemAuditContext, type AuditContext } from "@/lib/audit";
import { getSettingsLean } from "@/lib/catalog/business-settings";
import { foreignKeyViolation, sameMillisecond, storedId, uniqueViolation, withoutNulls } from "@/lib/catalog/db-helpers";
import { addDays, businessDay, dayStart, isDay, resolveTimeZone } from "@/lib/dates/business-time";
import { db } from "@/lib/pg/client";
import {
  categories,
  goodsReceiptLines,
  goodsReceipts,
  locations,
  products,
  purchaseOrderLines,
  purchaseOrders,
  taxGroupBranchOverrides,
  taxGroupComponents,
  taxGroups,
  taxRates,
} from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import {
  MAX_TAX_GROUP_COMPONENTS,
  MAX_TAX_PERCENT,
  TAX_RATE_DECIMALS,
  TAX_RATE_KINDS,
  TAX_TREATMENTS,
  type TaxRateKind,
  type TaxTreatment,
} from "@/lib/tax/tax-constants";
import { effectiveRate, fixedPerUnit, fractionToPercent, percentToFraction } from "@/lib/tax/tax-groups";
import { buildCategoryTaxTree, productOwnTaxGroupId } from "@/lib/tax/tax-resolution";
import { scheduledEnd, scheduledStart } from "@/lib/tax/tax-schedule";
import { readTaxSettings } from "@/lib/tax/tax-settings";

/**
 * The writers of `tax_rates` and `tax_groups` (Settings → Tax). Editing a
 * rate's percentage is allowed — every sale and purchase snapshots the rate
 * it was charged — but nothing still referenced may be deleted: a rate a
 * group charges, or a group a product, category, branch, the business
 * default, an open purchase order or goods not billed yet points at.
 * Switching one off (`isActive: false`) hides it from the pickers and leaves
 * what already points at it charging as before — unless the switch also
 * takes the rate out of its groups (G9, `detachFromGroups`).
 *
 * A rate charges a percent (the default), a fixed amount per unit (G4), or is
 * a withholding rate (G16, held back from a supplier's payment, never in a
 * group). A percent may be above 100 (G3, up to MAX_TAX_PERCENT).
 *
 * A rate may also carry one change set ahead (G5): a new percent (amount)
 * from a coming business day, until a last day when it is temporary (G20).
 * Sales charge it from that day's first instant (lib/tax/tax-schedule.ts);
 * `applyDueTaxRates` then moves a lasting change into `rate`, and clears a
 * temporary one once it has ended.
 */

export interface TaxRateInput {
  name?: string;
  code?: string | null;
  kind?: TaxRateKind;
  rate?: number;
  /** A fixed rate's amount per unit. */
  amount?: number | null;
  /** The new percent from `scheduledFrom`; null with `scheduledFrom: null` drops the change. */
  scheduledRate?: number | null;
  /** A fixed rate's new amount from `scheduledFrom`. */
  scheduledAmount?: number | null;
  /** The business day ("YYYY-MM-DD") the new percent starts; it must be after today. */
  scheduledFrom?: string | null;
  /** The last business day the change lasts (G20); null: it stays. */
  scheduledUntil?: string | null;
  description?: string | null;
  isActive?: boolean;
  /** G9: switching the rate off also takes it out of every group charging it. */
  detachFromGroups?: boolean;
}

export interface TaxGroupInput {
  name?: string;
  code?: string | null;
  description?: string | null;
  treatment?: TaxTreatment;
  isActive?: boolean;
  components?: Array<{ rateId: string; compound?: boolean }>;
}

export interface TaxRateRow {
  _id: string;
  name: string;
  code?: string;
  kind: TaxRateKind;
  rate: number;
  /** A fixed rate's amount per unit. */
  amount?: number;
  /** A change set ahead: the new percent… */
  scheduledRate?: number;
  /** …or a fixed rate's new amount… */
  scheduledAmount?: number;
  /** …from this instant (ISO)… */
  scheduledFrom?: string;
  /** …which is the first instant of this business day ("YYYY-MM-DD")… */
  scheduledDay?: string;
  /** …until this last business day (G20), when the change is temporary. */
  scheduledUntilDay?: string;
  /** The temporary change is being charged now (G20). */
  scheduledActive?: boolean;
  description?: string;
  isActive: boolean;
  /** Groups that charge this rate. */
  groupCount: number;
}

export interface TaxGroupRow {
  _id: string;
  name: string;
  code?: string;
  description?: string;
  treatment: TaxTreatment;
  isActive: boolean;
  components: Array<{ rateId: string; compound: boolean; name: string; rate: number; kind: TaxRateKind; amount?: number; isActive: boolean }>;
  /** The group's total rate on the price in percent (compound rates included). */
  effectiveRate: number;
  /** What its fixed rates take per unit (G4); 0 without one. */
  fixedPerUnit: number;
  productCount: number;
  categoryCount: number;
  isDefault: boolean;
}

type StoredRate = typeof taxRates.$inferSelect;
type StoredGroup = typeof taxGroups.$inferSelect;
type Component = { rateId: string; compound: boolean };

const OBJECT_ID = /^[a-f0-9]{24}$/i;
const AMOUNT_DECIMALS = 4;

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

function code(value: unknown): string | undefined {
  const trimmed = text(value, 20)?.toUpperCase();
  if (trimmed && !/^[A-Z0-9_-]+$/.test(trimmed)) {
    throw new ValidationError({ code: ["A code may hold letters, digits, dashes and underscores only"] });
  }
  return trimmed;
}

function percent(value: unknown, field: "rate" | "scheduledRate" = "rate"): number {
  const rate = Number(value);
  const scaled = rate * 10 ** TAX_RATE_DECIMALS;
  if (!Number.isFinite(rate) || rate < 0 || rate > MAX_TAX_PERCENT || Math.abs(scaled - Math.round(scaled)) > 1e-6) {
    throw new ValidationError({ [field]: [`Enter a rate from 0 to ${MAX_TAX_PERCENT}, with at most ${TAX_RATE_DECIMALS} decimals`] });
  }
  return rate;
}

/** A fixed rate's amount per unit (G4): zero or more, at most four decimals. */
function perUnit(value: unknown, field: "amount" | "scheduledAmount" = "amount"): number {
  const amount = Number(value);
  const scaled = amount * 10 ** AMOUNT_DECIMALS;
  if (value === null || value === undefined || !Number.isFinite(amount) || amount < 0 || Math.abs(scaled - Math.round(scaled)) > 1e-6) {
    throw new ValidationError({ [field]: [`Enter an amount per unit, with at most ${AMOUNT_DECIMALS} decimals`] });
  }
  return amount;
}

function kindOf(value: unknown): TaxRateKind {
  return (TAX_RATE_KINDS as readonly unknown[]).includes(value) ? (value as TaxRateKind) : "percent";
}

function treatmentOf(value: unknown): TaxTreatment {
  if (value === undefined) return "standard";
  if (!(TAX_TREATMENTS as readonly unknown[]).includes(value)) throw new ValidationError({ treatment: ["Choose how the group's sales are reported"] });
  return value as TaxTreatment;
}

async function businessTimeZone(): Promise<string> {
  return resolveTimeZone((await getSettingsLean())?.general?.timezone);
}

interface Schedule {
  /** The new value: a percent, or a fixed rate's amount. */
  value: number;
  from: Date;
  /** Exclusive: the first instant after the last day. */
  until: Date | null;
}

/**
 * The change set ahead, as the input asks: undefined when it leaves it
 * alone, null to drop it, else the new value and the instant it starts —
 * the first instant of a business day after today (a change for today is an
 * edit of the rate itself) — and, for a temporary change, the instant after
 * its last day (G20).
 */
async function readSchedule(input: TaxRateInput, kind: TaxRateKind, now: Date): Promise<Schedule | null | undefined> {
  const valueField = kind === "fixed" ? "scheduledAmount" : "scheduledRate";
  const given = input[valueField];
  if (given === undefined && input.scheduledFrom === undefined && input.scheduledUntil === undefined) return undefined;
  const day = typeof input.scheduledFrom === "string" ? input.scheduledFrom.trim() : "";
  const lastDay = typeof input.scheduledUntil === "string" ? input.scheduledUntil.trim() : "";
  const value = given ?? null;
  if (value === null && !day && !lastDay) return null;
  if (value === null) throw new ValidationError({ [valueField]: [kind === "fixed" ? "Enter the new amount" : "Enter the new rate"] });
  if (!day) throw new ValidationError({ scheduledFrom: ["Choose the day the new rate starts"] });
  if (!isDay(day)) throw new ValidationError({ scheduledFrom: ["Choose a real day"] });
  const timeZone = await businessTimeZone();
  const from = dayStart(day, timeZone);
  if (from.getTime() <= now.getTime()) {
    throw new ValidationError({ scheduledFrom: ["Choose a day after today. To change the rate from today, change the rate itself"] });
  }
  let until: Date | null = null;
  if (lastDay) {
    if (!isDay(lastDay)) throw new ValidationError({ scheduledUntil: ["Choose a real day"] });
    if (lastDay < day) throw new ValidationError({ scheduledUntil: ["The last day cannot be before the first"] });
    until = dayStart(addDays(lastDay, 1), timeZone);
  }
  return { value: kind === "fixed" ? perUnit(value, "scheduledAmount") : percent(value, "scheduledRate"), from, until };
}

/** A rate as the screen lists it: the change set ahead, when there is one, with its business days. */
function rateRow(rate: StoredRate, groupCount: number, timeZone: string, now: Date = new Date()): TaxRateRow {
  const { scheduledRate, scheduledAmount, scheduledFrom, scheduledUntil, amount, kind, ...rest } = withoutNulls(rate);
  const from = scheduledStart({ scheduledRate, scheduledAmount, scheduledFrom });
  const until = from ? scheduledEnd({ scheduledUntil }) : null;
  return serializeRows<TaxRateRow>({
    ...rest,
    kind: kindOf(kind),
    ...(typeof amount === "number" ? { amount } : {}),
    ...(from
      ? {
          ...(typeof scheduledRate === "number" ? { scheduledRate } : {}),
          ...(typeof scheduledAmount === "number" ? { scheduledAmount } : {}),
          scheduledFrom: from,
          scheduledDay: businessDay(from, timeZone),
          ...(until ? { scheduledUntilDay: businessDay(new Date(until.getTime() - 1), timeZone) } : {}),
          ...(from.getTime() <= now.getTime() && until && until.getTime() > now.getTime() ? { scheduledActive: true } : {}),
        }
      : {}),
    groupCount,
  });
}

const CLEARED_SCHEDULE = { scheduledRate: null, scheduledAmount: null, scheduledFrom: null, scheduledUntil: null } as const;

/**
 * Moves every lasting change set ahead that has started into `rate` (or
 * `amount`), and clears every temporary one that has ended (G20), logged as
 * the system's work. Sales are right without it — they ask which rate is in
 * force (lib/tax/tax-schedule.ts) — this keeps the stored row, the screen
 * and the activity log saying the same. Run whenever Settings → Tax is read;
 * two readers at once move each change once (the update matches the change
 * it read).
 */
export async function applyDueTaxRates(now: Date = new Date()): Promise<number> {
  const due = await db.select().from(taxRates).where(lte(taxRates.scheduledFrom, now));
  let applied = 0;
  for (const row of due) {
    const sameChange = and(eq(taxRates._id, row._id), sameMillisecond(taxRates.scheduledFrom, row.scheduledFrom!));
    const kind = kindOf(row.kind);
    const value = kind === "fixed" ? row.scheduledAmount : row.scheduledRate;
    if (typeof value !== "number") {
      await db.update(taxRates).set({ ...CLEARED_SCHEDULE, updatedAt: new Date() }).where(sameChange);
      continue;
    }
    if (row.scheduledUntil) {
      // A temporary change: charged until it ends, then the rate's own is back.
      if (row.scheduledUntil.getTime() > now.getTime()) continue;
      const ended = await db
        .update(taxRates)
        .set({ ...CLEARED_SCHEDULE, updatedAt: new Date() })
        .where(and(sameChange, sameMillisecond(taxRates.scheduledUntil, row.scheduledUntil)))
        .returning({ _id: taxRates._id });
      if (ended.length === 0) continue;
      applied += 1;
      await auditUpdate(
        createSystemAuditContext(),
        "taxRate",
        row._id,
        serializeRows({ scheduledRate: row.scheduledRate, scheduledAmount: row.scheduledAmount, scheduledFrom: row.scheduledFrom, scheduledUntil: row.scheduledUntil }),
        { scheduledRate: null, scheduledAmount: null, scheduledFrom: null, scheduledUntil: null },
        row.name,
      );
      continue;
    }
    const moved = await db
      .update(taxRates)
      .set({ ...(kind === "fixed" ? { amount: value } : { rate: value }), ...CLEARED_SCHEDULE, updatedAt: new Date() })
      .where(and(sameChange, kind === "fixed" ? eq(taxRates.scheduledAmount, value) : eq(taxRates.scheduledRate, value)))
      .returning({ _id: taxRates._id });
    if (moved.length === 0) continue;
    applied += 1;
    await auditUpdate(
      createSystemAuditContext(),
      "taxRate",
      row._id,
      serializeRows(
        kind === "fixed"
          ? { amount: row.amount, scheduledAmount: row.scheduledAmount, scheduledFrom: row.scheduledFrom }
          : { rate: row.rate, scheduledRate: row.scheduledRate, scheduledFrom: row.scheduledFrom },
      ),
      kind === "fixed" ? { amount: value } : { rate: value },
      row.name,
    );
  }
  return applied;
}

/** A name or a code another rate or group already has (`tax_*_name_key`, `tax_*_code_key`). */
function duplicate(error: unknown, what: "tax rate" | "tax group"): ApiErrorLike | null {
  const index = uniqueViolation(error);
  if (index === null) return null;
  if (index === "tax_group_components_group_rate_key") return new ValidationError({ components: ["A rate can appear in a group only once"] });
  return new ConflictError(index.endsWith("_code_key") ? `A ${what} with this code exists` : `A ${what} with this name exists`);
}

type ApiErrorLike = ConflictError | ValidationError;

// ---------------------------------------------------------------------------
// Rates
// ---------------------------------------------------------------------------

/** Groups charging each rate, by rate id: a rate appears in a group once. */
async function groupsCharging(): Promise<Map<string, number>> {
  const rows = await db
    .select({ rateId: taxGroupComponents.rateId, count: count() })
    .from(taxGroupComponents)
    .groupBy(taxGroupComponents.rateId);
  return new Map(rows.map((row) => [row.rateId, row.count]));
}

export async function listTaxRates(): Promise<TaxRateRow[]> {
  await applyDueTaxRates();
  const [rates, used, timeZone] = await Promise.all([
    db.select().from(taxRates).orderBy(asc(taxRates.name)),
    groupsCharging(),
    businessTimeZone(),
  ]);
  return rates.map((rate) => rateRow(rate, used.get(rate._id) ?? 0, timeZone));
}

/** The withholding rates, active ones first by name (G16: a supplier payment's picker). */
export async function listWithholdingRates(): Promise<Array<{ _id: string; name: string; rate: number; isActive: boolean }>> {
  const rows = await db
    .select({ _id: taxRates._id, name: taxRates.name, rate: taxRates.rate, isActive: taxRates.isActive })
    .from(taxRates)
    .where(eq(taxRates.kind, "withholding"))
    .orderBy(asc(taxRates.name));
  return rows;
}

/** The value columns for a rate of `kind`: a percent, or a fixed amount per unit. */
function valueColumns(kind: TaxRateKind, input: TaxRateInput, current?: StoredRate): Pick<typeof taxRates.$inferInsert, "rate" | "amount"> {
  if (kind === "fixed") {
    const amount = input.amount !== undefined ? input.amount : current?.amount;
    if (amount === null || amount === undefined) throw new ValidationError({ amount: ["Enter the amount charged per unit"] });
    return { rate: 0, amount: perUnit(amount) };
  }
  const rate = input.rate !== undefined ? input.rate : current && kindOf(current.kind) !== "fixed" ? current.rate : undefined;
  if (rate === undefined || rate === null) throw new ValidationError({ rate: ["Enter the rate"] });
  return { rate: percent(rate), amount: null };
}

export async function createTaxRate(input: TaxRateInput, audit: AuditContext): Promise<TaxRateRow> {
  const name = text(input.name, 60);
  if (!name) throw new ValidationError({ name: ["Tax rate name is required"] });
  const kind = kindOf(input.kind);
  const value = valueColumns(kind, input);
  const schedule = await readSchedule(input, kind, new Date());
  const current = kind === "fixed" ? value.amount : value.rate;
  if (schedule && schedule.value === current) throw new ValidationError({ [kind === "fixed" ? "scheduledAmount" : "scheduledRate"]: ["That is the rate already charged"] });
  const doc = {
    name,
    code: code(input.code),
    kind,
    ...value,
    ...(schedule ? scheduleColumns(kind, schedule) : {}),
    description: text(input.description, 300),
    isActive: input.isActive ?? true,
  };
  try {
    const now = new Date();
    const [created] = await db
      .insert(taxRates)
      .values({ ...doc, createdAt: now, updatedAt: now })
      .returning();
    await auditCreate(
      audit,
      "taxRate",
      created._id,
      {
        name,
        kind,
        rate: doc.rate,
        ...(kind === "fixed" ? { amount: doc.amount } : {}),
        code: doc.code,
        ...(schedule ? serializeRows({ scheduled: schedule.value, scheduledFrom: schedule.from, scheduledUntil: schedule.until }) : {}),
      },
      name,
    );
    return rateRow(created, 0, await businessTimeZone());
  } catch (error) {
    throw duplicate(error, "tax rate") ?? error;
  }
}

function scheduleColumns(kind: TaxRateKind, schedule: Schedule): Partial<typeof taxRates.$inferInsert> {
  return {
    scheduledRate: kind === "fixed" ? null : schedule.value,
    scheduledAmount: kind === "fixed" ? schedule.value : null,
    scheduledFrom: schedule.from,
    scheduledUntil: schedule.until,
  };
}

/** Groups that charge `rateId`, with their rates in order: what a detach rewrites (G9). */
async function groupsChargingRate(executor: Executor, rateId: string): Promise<string[]> {
  const rows = await executor.select({ taxGroupId: taxGroupComponents.taxGroupId }).from(taxGroupComponents).where(eq(taxGroupComponents.rateId, rateId));
  return [...new Set(rows.map((row) => row.taxGroupId))];
}

export async function updateTaxRate(id: string, input: TaxRateInput, audit: AuditContext): Promise<TaxRateRow> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Tax rate");
  const rateId = storedId(id);
  // A change that has started is the rate now: move it over before reading, so an edit builds on it.
  await applyDueTaxRates();
  const [existing] = await db.select().from(taxRates).where(eq(taxRates._id, rateId)).limit(1);
  if (!existing) throw new NotFoundError("Tax rate");
  const now = new Date();
  const kind = input.kind !== undefined ? kindOf(input.kind) : kindOf(existing.kind);
  const charging = await groupsChargingRate(db, rateId);
  if (kind === "withholding" && kindOf(existing.kind) !== "withholding" && charging.length > 0) {
    throw new ConflictError("A tax group charges this rate; take it out of the group first, then make it a withholding rate");
  }
  // A field left empty is removed (null), as `$unset` removed it.
  const set: Partial<typeof taxRates.$inferInsert> = {};
  if (input.name !== undefined) {
    const name = text(input.name, 60);
    if (!name) throw new ValidationError({ name: ["Tax rate name is required"] });
    set.name = name;
  }
  if (input.code !== undefined) set.code = code(input.code) ?? null;
  const kindChanged = kind !== kindOf(existing.kind);
  if (kindChanged) set.kind = kind;
  if (kindChanged || input.rate !== undefined || input.amount !== undefined) Object.assign(set, valueColumns(kind, input, existing));
  if (kindChanged && input.scheduledFrom === undefined) Object.assign(set, CLEARED_SCHEDULE);
  // G20: a temporary change already being charged may have its last day moved (or dropped) on its own.
  const inForce = existing.scheduledFrom && existing.scheduledFrom.getTime() <= now.getTime();
  if (!kindChanged && inForce && input.scheduledUntil !== undefined && input.scheduledFrom === undefined && input.scheduledRate === undefined && input.scheduledAmount === undefined) {
    const lastDay = typeof input.scheduledUntil === "string" ? input.scheduledUntil.trim() : "";
    if (!lastDay) {
      // No end any more: the change is the rate from now on.
      const value = kindOf(existing.kind) === "fixed" ? existing.scheduledAmount : existing.scheduledRate;
      if (typeof value === "number") Object.assign(set, kindOf(existing.kind) === "fixed" ? { amount: value } : { rate: value });
      Object.assign(set, CLEARED_SCHEDULE);
    } else {
      if (!isDay(lastDay)) throw new ValidationError({ scheduledUntil: ["Choose a real day"] });
      const timeZone = await businessTimeZone();
      const until = dayStart(addDays(lastDay, 1), timeZone);
      if (until.getTime() <= now.getTime()) throw new ValidationError({ scheduledUntil: ["Choose today or a later day"] });
      set.scheduledUntil = until;
    }
  } else {
    const schedule = await readSchedule(input, kind, now);
    if (schedule === null) {
      Object.assign(set, CLEARED_SCHEDULE);
    } else if (schedule) {
      const current = kind === "fixed" ? (set.amount !== undefined ? set.amount : existing.amount) : typeof set.rate === "number" ? set.rate : existing.rate;
      if (schedule.value === current) throw new ValidationError({ [kind === "fixed" ? "scheduledAmount" : "scheduledRate"]: ["That is the rate already charged"] });
      Object.assign(set, scheduleColumns(kind, schedule));
    }
  }
  if (input.description !== undefined) set.description = text(input.description, 300) ?? null;
  if (input.isActive !== undefined) set.isActive = Boolean(input.isActive);
  // G9: switched off and taken out of its groups, so nothing charges it any more.
  const detach = input.isActive === false && input.detachFromGroups === true && charging.length > 0;
  try {
    const result = await withTransaction("taxRate.update", async (tx) => {
      const before = detach ? await Promise.all(charging.map(async (groupId) => ({ groupId, components: await componentsOf(tx, groupId) }))) : [];
      const [after] = await tx
        .update(taxRates)
        .set({ ...set, updatedAt: new Date() })
        .where(eq(taxRates._id, rateId))
        .returning();
      if (!after) throw new NotFoundError("Tax rate");
      if (detach) await tx.delete(taxGroupComponents).where(eq(taxGroupComponents.rateId, rateId));
      return { after, before };
    });
    const { after } = result;
    await auditUpdate(audit, "taxRate", rateId, serializeRows(withoutNulls(existing)), serializeRows(withoutNulls(after)), after.name);
    if (detach) {
      const groups = await db.select().from(taxGroups).where(inArray(taxGroups._id, charging));
      for (const group of groups) {
        const before = result.before.find((entry) => entry.groupId === group._id)?.components ?? [];
        await auditUpdate(
          audit,
          "taxGroup",
          group._id,
          auditedGroup(group, before),
          auditedGroup(group, before.filter((component) => component.rateId !== rateId)),
          group.name,
        );
      }
    }
    const [{ groupCount }] = await db
      .select({ groupCount: count() })
      .from(taxGroupComponents)
      .where(eq(taxGroupComponents.rateId, rateId));
    return rateRow(after, groupCount, await businessTimeZone());
  } catch (error) {
    throw duplicate(error, "tax rate") ?? error;
  }
}

const RATE_CHARGED = "A tax group charges this rate; take it out of the group first";

export async function deleteTaxRate(id: string, audit: AuditContext): Promise<void> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Tax rate");
  const rateId = storedId(id);
  const [existing] = await db.select().from(taxRates).where(eq(taxRates._id, rateId)).limit(1);
  if (!existing) throw new NotFoundError("Tax rate");
  const [charged] = await db
    .select({ taxGroupId: taxGroupComponents.taxGroupId })
    .from(taxGroupComponents)
    .where(eq(taxGroupComponents.rateId, rateId))
    .limit(1);
  if (charged) throw new ConflictError(RATE_CHARGED);
  try {
    await db.delete(taxRates).where(eq(taxRates._id, rateId));
  } catch (error) {
    // A group took the rate on in the same instant.
    if (foreignKeyViolation(error) !== null) throw new ConflictError(RATE_CHARGED);
    throw error;
  }
  await auditDelete(audit, "taxRate", rateId, { name: existing.name, rate: existing.rate, kind: kindOf(existing.kind) }, existing.name);
}

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

async function readComponents(input: TaxGroupInput["components"]): Promise<Component[]> {
  const list = Array.isArray(input) ? input : [];
  if (list.length > MAX_TAX_GROUP_COMPONENTS) {
    throw new ValidationError({ components: [`A tax group may charge at most ${MAX_TAX_GROUP_COMPONENTS} rates`] });
  }
  const raw = list.map((entry) => String(entry?.rateId ?? ""));
  if (raw.some((id) => !OBJECT_ID.test(id))) throw new ValidationError({ components: ["Choose a rate for every line"] });
  const ids = raw.map(storedId);
  if (new Set(ids).size !== ids.length) throw new ValidationError({ components: ["A rate can appear in a group only once"] });
  const found = ids.length ? await db.select({ _id: taxRates._id, kind: taxRates.kind }).from(taxRates).where(inArray(taxRates._id, ids)) : [];
  if (found.length !== ids.length) throw new ValidationError({ components: ["A chosen rate no longer exists"] });
  // G16: a withholding rate is held back from a supplier's payment, never charged on a sale.
  if (found.some((rate) => kindOf(rate.kind) === "withholding")) {
    throw new ValidationError({ components: ["A withholding rate cannot be charged in a tax group"] });
  }
  return list.map((entry, index) => ({ rateId: ids[index]!, compound: Boolean(entry.compound) }));
}

/** A group's rates in the order it charges them. */
async function componentsOf(executor: Executor, groupId: string): Promise<Component[]> {
  return executor
    .select({ rateId: taxGroupComponents.rateId, compound: taxGroupComponents.compound })
    .from(taxGroupComponents)
    .where(eq(taxGroupComponents.taxGroupId, groupId))
    .orderBy(asc(taxGroupComponents.position));
}

/** Writes a group's rates, in order, in place of the ones it had. */
async function writeComponents(executor: Executor, groupId: string, components: Component[], replace: boolean): Promise<void> {
  if (replace) await executor.delete(taxGroupComponents).where(eq(taxGroupComponents.taxGroupId, groupId));
  if (components.length === 0) return;
  await executor.insert(taxGroupComponents).values(components.map((component, position) => ({ taxGroupId: groupId, position, ...component })));
}

/** The group as the audit log compares it: its fields and its rates. */
function auditedGroup(group: StoredGroup, components: Component[]): Record<string, unknown> {
  return serializeRows<Record<string, unknown>>({ ...withoutNulls(group), components });
}

/**
 * A group write's refusal by the rule it broke: a name or code taken, or a
 * rate deleted while the save was on its way.
 */
function groupWriteRefusal(error: unknown): ApiErrorLike | null {
  if (foreignKeyViolation(error) === "tax_group_components_rate_id_tax_rates_id_fkey") {
    return new ValidationError({ components: ["A chosen rate no longer exists"] });
  }
  return duplicate(error, "tax group");
}

export async function listTaxGroups(): Promise<TaxGroupRow[]> {
  // The total each group shows is what it charges today.
  await applyDueTaxRates();
  const [groups, components, rates, productCounts, categoryCounts, settings] = await Promise.all([
    db.select().from(taxGroups).orderBy(asc(taxGroups.name)),
    db
      .select({ taxGroupId: taxGroupComponents.taxGroupId, rateId: taxGroupComponents.rateId, compound: taxGroupComponents.compound })
      .from(taxGroupComponents)
      .orderBy(asc(taxGroupComponents.taxGroupId), asc(taxGroupComponents.position)),
    db
      .select({ _id: taxRates._id, name: taxRates.name, rate: taxRates.rate, kind: taxRates.kind, amount: taxRates.amount, isActive: taxRates.isActive })
      .from(taxRates),
    db
      .select({ groupId: products.taxGroupId, count: count() })
      .from(products)
      .where(isNotNull(products.taxGroupId))
      .groupBy(products.taxGroupId),
    db
      .select({ groupId: categories.taxGroupId, count: count() })
      .from(categories)
      .where(isNotNull(categories.taxGroupId))
      .groupBy(categories.taxGroupId),
    getSettingsLean(),
  ]);
  const rateById = new Map(rates.map((rate) => [rate._id, rate]));
  const componentsByGroup = new Map<string, Component[]>();
  for (const { taxGroupId, ...component } of components) {
    componentsByGroup.set(taxGroupId, [...(componentsByGroup.get(taxGroupId) ?? []), component]);
  }
  const productCount = new Map(productCounts.map((row) => [String(row.groupId), row.count]));
  const categoryCount = new Map(categoryCounts.map((row) => [String(row.groupId), row.count]));
  const defaultId = readTaxSettings(settings?.tax).defaultTaxGroupId;
  return serializeRows<TaxGroupRow[]>(
    groups.map((group) => {
      const charged = (componentsByGroup.get(group._id) ?? []).map((component) => {
        const rate = rateById.get(component.rateId);
        const kind = kindOf(rate?.kind);
        return {
          rateId: component.rateId,
          compound: Boolean(component.compound),
          name: rate?.name ?? "",
          rate: rate?.rate ?? 0,
          kind,
          ...(kind === "fixed" && typeof rate?.amount === "number" ? { amount: rate.amount } : {}),
          isActive: rate?.isActive !== false,
        };
      });
      const engine = {
        components: charged.map((c) => ({
          ...c,
          rate: c.kind === "fixed" ? 0 : percentToFraction(c.rate),
          ...(c.kind === "fixed" ? { fixed: c.amount ?? 0 } : {}),
        })),
      };
      const id = group._id;
      return {
        ...withoutNulls(group),
        treatment: treatmentOf(group.treatment ?? undefined),
        components: charged,
        effectiveRate: fractionToPercent(effectiveRate(engine)),
        fixedPerUnit: fixedPerUnit(engine),
        productCount: productCount.get(id) ?? 0,
        categoryCount: categoryCount.get(id) ?? 0,
        isDefault: defaultId === id,
      };
    }),
  );
}

async function groupRow(id: string): Promise<TaxGroupRow> {
  const row = (await listTaxGroups()).find((group) => group._id === id);
  if (!row) throw new NotFoundError("Tax group");
  return row;
}

export async function createTaxGroup(input: TaxGroupInput, audit: AuditContext): Promise<TaxGroupRow> {
  const name = text(input.name, 60);
  if (!name) throw new ValidationError({ name: ["Tax group name is required"] });
  const components = await readComponents(input.components);
  const treatment = treatmentOf(input.treatment);
  try {
    const created = await withTransaction("taxGroup.create", async (tx) => {
      const now = new Date();
      const [group] = await tx
        .insert(taxGroups)
        .values({
          name,
          code: code(input.code),
          description: text(input.description, 300),
          treatment,
          isActive: input.isActive ?? true,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ _id: taxGroups._id });
      await writeComponents(tx, group._id, components, false);
      return group;
    });
    await auditCreate(audit, "taxGroup", created._id, { name, treatment, components: serializeRows(components) }, name);
    return groupRow(created._id);
  } catch (error) {
    throw groupWriteRefusal(error) ?? error;
  }
}

export async function updateTaxGroup(id: string, input: TaxGroupInput, audit: AuditContext): Promise<TaxGroupRow> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Tax group");
  const groupId = storedId(id);
  const [existing] = await db.select().from(taxGroups).where(eq(taxGroups._id, groupId)).limit(1);
  if (!existing) throw new NotFoundError("Tax group");
  const existingComponents = await componentsOf(db, groupId);
  // A field left empty is removed (null), as `$unset` removed it.
  const set: Partial<typeof taxGroups.$inferInsert> = {};
  if (input.name !== undefined) {
    const name = text(input.name, 60);
    if (!name) throw new ValidationError({ name: ["Tax group name is required"] });
    set.name = name;
  }
  if (input.code !== undefined) set.code = code(input.code) ?? null;
  if (input.description !== undefined) set.description = text(input.description, 300) ?? null;
  if (input.treatment !== undefined) set.treatment = treatmentOf(input.treatment);
  if (input.isActive !== undefined) set.isActive = Boolean(input.isActive);
  const components = input.components !== undefined ? await readComponents(input.components) : undefined;
  try {
    const after = await withTransaction("taxGroup.update", async (tx) => {
      const [group] = await tx
        .update(taxGroups)
        .set({ ...set, updatedAt: new Date() })
        .where(eq(taxGroups._id, groupId))
        .returning();
      if (!group) throw new NotFoundError("Tax group");
      if (components) await writeComponents(tx, groupId, components, true);
      return { group, components: components ?? (await componentsOf(tx, groupId)) };
    });
    await auditUpdate(
      audit,
      "taxGroup",
      groupId,
      auditedGroup(existing, existingComponents),
      auditedGroup(after.group, after.components),
      after.group.name,
    );
    return groupRow(groupId);
  } catch (error) {
    throw groupWriteRefusal(error) ?? error;
  }
}

const IS_DEFAULT = "This is the business's default tax group; choose another default first";
const TAXES_PRODUCTS = "Products are taxed at this group; change them first";
const USED_BY_CATEGORIES = "Categories use this group; change them first";
const BRANCH_DEFAULT = "A branch uses this group as its default; change the branch first";
const BRANCH_OVERRIDE = "A branch charges this group in place of another; change the branch's tax overrides first";

export async function deleteTaxGroup(id: string, audit: AuditContext): Promise<void> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Tax group");
  const groupId = storedId(id);
  const [existing] = await db.select().from(taxGroups).where(eq(taxGroups._id, groupId)).limit(1);
  if (!existing) throw new NotFoundError("Tax group");
  const settings = await getSettingsLean();
  if (readTaxSettings(settings?.tax).defaultTaxGroupId === groupId) throw new ConflictError(IS_DEFAULT);
  const taken = async (query: Promise<unknown[]>) => (await query).length > 0;
  if (await taken(db.select({ _id: products._id }).from(products).where(eq(products.taxGroupId, groupId)).limit(1))) {
    throw new ConflictError(TAXES_PRODUCTS);
  }
  if (await taken(db.select({ _id: categories._id }).from(categories).where(eq(categories.taxGroupId, groupId)).limit(1))) {
    throw new ConflictError(USED_BY_CATEGORIES);
  }
  // M2's branch default (`locations.default_tax_group_id`).
  if (await taken(db.select({ _id: locations._id }).from(locations).where(eq(locations.defaultTaxGroupId, groupId)).limit(1))) {
    throw new ConflictError(BRANCH_DEFAULT);
  }
  // G14: a branch charging it in place of another (an override it is the source of goes with it).
  if (await taken(db.select({ _id: taxGroupBranchOverrides._id }).from(taxGroupBranchOverrides).where(eq(taxGroupBranchOverrides.toGroupId, groupId)).limit(1))) {
    throw new ConflictError(BRANCH_OVERRIDE);
  }
  // Goods not billed yet, and open orders, carry the group their bill starts from: without it that bill would be tax-free.
  if (
    await taken(
      db
        .select({ _id: goodsReceipts._id })
        .from(goodsReceipts)
        .innerJoin(goodsReceiptLines, eq(goodsReceiptLines.goodsReceiptId, goodsReceipts._id))
        .where(
          and(
            inArray(goodsReceipts.billingStatus, ["unbilled", "partially_billed"]),
            ne(goodsReceipts.status, "reversed"),
            eq(goodsReceiptLines.taxGroupId, groupId),
          ),
        )
        .limit(1),
    )
  ) {
    throw new ConflictError("Goods received but not billed yet carry this group; bill them first, or switch the group off instead");
  }
  if (
    await taken(
      db
        .select({ _id: purchaseOrders._id })
        .from(purchaseOrders)
        .innerJoin(purchaseOrderLines, eq(purchaseOrderLines.purchaseOrderId, purchaseOrders._id))
        .where(
          and(
            inArray(purchaseOrders.status, ["draft", "sent", "partially_received"]),
            sql`${purchaseOrderLines.tax} ->> 'groupId' = ${groupId}`,
          ),
        )
        .limit(1),
    )
  ) {
    throw new ConflictError("Open purchase orders carry this group; close them first, or switch the group off instead");
  }
  try {
    await db.delete(taxGroups).where(eq(taxGroups._id, groupId));
  } catch (error) {
    // Something took the group on in the same instant: the foreign key names what.
    const key = foreignKeyViolation(error);
    if (key === "products_tax_group_id_tax_groups_id_fkey") throw new ConflictError(TAXES_PRODUCTS);
    if (key === "categories_tax_group_id_tax_groups_id_fkey") throw new ConflictError(USED_BY_CATEGORIES);
    if (key === "locations_default_tax_group_id_tax_groups_id_fkey") throw new ConflictError(BRANCH_DEFAULT);
    if (key === "tax_group_branch_overrides_to_group_id_tax_groups_id_fkey") throw new ConflictError(BRANCH_OVERRIDE);
    throw error;
  }
  await auditDelete(audit, "taxGroup", groupId, { name: existing.name }, existing.name);
}

// ---------------------------------------------------------------------------
// The default group's reach (G10)
// ---------------------------------------------------------------------------

export interface DefaultGroupImpact {
  /** Products taxed at the business default today: no group of their own or on their category chain. */
  products: number;
  /** Branches with a default group of their own: the business default does not reach them. */
  branchesWithOwnDefault: string[];
}

/**
 * How far the business default reaches (G10): the products that take their
 * tax from it (taxable, not archived, no group of their own and none on their
 * category chain), so changing it says how many it re-taxes. Branches with
 * their own default keep theirs.
 */
export async function defaultGroupImpact(): Promise<DefaultGroupImpact> {
  const [byCategory, categoryRows, branches] = await Promise.all([
    db
      .select({ categoryId: products.categoryId, count: count() })
      .from(products)
      .where(and(isNull(products.taxGroupId), eq(products.chargeTax, true), ne(products.kind, "gift_card"), ne(products.status, "archived")))
      .groupBy(products.categoryId),
    db.select({ _id: categories._id, parentId: categories.parentId, taxGroupId: categories.taxGroupId }).from(categories),
    db
      .select({ name: locations.name })
      .from(locations)
      .where(and(isNotNull(locations.defaultTaxGroupId), eq(locations.isActive, true)))
      .orderBy(asc(sql`${locations.name} collate "C"`)),
  ]);
  const tree = buildCategoryTaxTree(categoryRows);
  let reached = 0;
  for (const row of byCategory) {
    if (!productOwnTaxGroupId({ categoryId: row.categoryId }, tree)) reached += row.count;
  }
  return { products: reached, branchesWithOwnDefault: branches.map((branch) => branch.name) };
}

// ---------------------------------------------------------------------------
// Branch overrides (G14)
// ---------------------------------------------------------------------------

export interface TaxBranchOverrideRow {
  fromGroupId: string;
  /** Null: tax-free at this branch. */
  toGroupId: string | null;
}

async function requireBranch(locationId: string): Promise<{ _id: string; name: string }> {
  const [branch] = OBJECT_ID.test(locationId)
    ? await db.select({ _id: locations._id, name: locations.name }).from(locations).where(eq(locations._id, storedId(locationId))).limit(1)
    : [];
  if (!branch) throw new NotFoundError("Branch");
  return branch;
}

/** A branch's overrides, in the groups' name order. */
export async function listBranchTaxOverrides(locationId: string): Promise<TaxBranchOverrideRow[]> {
  const branch = await requireBranch(locationId);
  const rows = await db
    .select({ fromGroupId: taxGroupBranchOverrides.fromGroupId, toGroupId: taxGroupBranchOverrides.toGroupId, name: taxGroups.name })
    .from(taxGroupBranchOverrides)
    .innerJoin(taxGroups, eq(taxGroups._id, taxGroupBranchOverrides.fromGroupId))
    .where(eq(taxGroupBranchOverrides.locationId, branch._id))
    .orderBy(asc(taxGroups.name));
  return rows.map((row) => ({ fromGroupId: row.fromGroupId, toGroupId: row.toGroupId ?? null }));
}

/** Every branch's override count, for the card's list. */
export async function branchTaxOverrideCounts(): Promise<Map<string, number>> {
  const rows = await db
    .select({ locationId: taxGroupBranchOverrides.locationId, count: count() })
    .from(taxGroupBranchOverrides)
    .groupBy(taxGroupBranchOverrides.locationId);
  return new Map(rows.map((row) => [row.locationId, row.count]));
}

/**
 * Replaces a branch's overrides with `overrides` (G14): each a group the
 * branch charges something else for — another group, or nothing. A group
 * swapped for itself is no override and is dropped.
 */
export async function setBranchTaxOverrides(
  locationId: string,
  overrides: ReadonlyArray<{ fromGroupId: string; toGroupId: string | null }>,
  audit: AuditContext,
): Promise<TaxBranchOverrideRow[]> {
  const branch = await requireBranch(locationId);
  const wanted = overrides
    .map((entry) => ({ fromGroupId: storedId(entry.fromGroupId), toGroupId: entry.toGroupId ? storedId(entry.toGroupId) : null }))
    .filter((entry) => entry.fromGroupId !== entry.toGroupId);
  const froms = wanted.map((entry) => entry.fromGroupId);
  if (new Set(froms).size !== froms.length) throw new ValidationError({ overrides: ["A group can be overridden once per branch"] });
  const ids = [...new Set([...froms, ...wanted.map((entry) => entry.toGroupId).filter((id): id is string => Boolean(id))])];
  const found = ids.length ? await db.select({ _id: taxGroups._id }).from(taxGroups).where(inArray(taxGroups._id, ids)) : [];
  if (found.length !== ids.length) throw new ValidationError({ overrides: ["A chosen tax group no longer exists"] });
  const before = await listBranchTaxOverrides(branch._id);
  await withTransaction("taxOverrides.set", async (tx) => {
    await tx.delete(taxGroupBranchOverrides).where(eq(taxGroupBranchOverrides.locationId, branch._id));
    if (wanted.length > 0) {
      const now = new Date();
      await tx.insert(taxGroupBranchOverrides).values(wanted.map((entry) => ({ locationId: branch._id, ...entry, createdAt: now, updatedAt: now })));
    }
  });
  const after = await listBranchTaxOverrides(branch._id);
  await auditUpdate(audit, "location", branch._id, { taxOverrides: before }, { taxOverrides: after }, branch.name);
  return after;
}

/** The active branches for the overrides card (G14): each with its own default group and how many overrides it has. */
export async function branchTaxSummaries(): Promise<Array<{ _id: string; name: string; defaultTaxGroupId: string | null; overrideCount: number }>> {
  const [branches, counts] = await Promise.all([
    db
      .select({ _id: locations._id, name: locations.name, defaultTaxGroupId: locations.defaultTaxGroupId })
      .from(locations)
      .where(eq(locations.isActive, true))
      .orderBy(asc(sql`${locations.name} collate "C"`)),
    branchTaxOverrideCounts(),
  ]);
  return branches.map((branch) => ({ ...branch, defaultTaxGroupId: branch.defaultTaxGroupId ?? null, overrideCount: counts.get(branch._id) ?? 0 }));
}
