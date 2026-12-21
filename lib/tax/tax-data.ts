import "server-only";

import { asc, eq } from "drizzle-orm";
import { requestMemo } from "@/lib/api/request-scope";
import { getSettingsLean } from "@/lib/catalog/business-settings";
import { storedId } from "@/lib/catalog/db-helpers";
import { db } from "@/lib/pg/client";
import { categories, locations, taxGroupBranchOverrides, taxGroupComponents, taxGroups, taxRates } from "@/lib/pg/schema";
import type { TaxRateKind, TaxRoundingMode, TaxTreatment } from "@/lib/tax/tax-constants";
import { percentToFraction, type ResolvedTaxGroup, type TaxComponent } from "@/lib/tax/tax-groups";
import {
  buildCategoryTaxTree,
  resolveProductTaxGroupId,
  type CategoryTaxNode,
  type CategoryTaxTree,
  type TaxableProduct,
  type TaxDefaults,
} from "@/lib/tax/tax-resolution";
import { amountInForce, pendingRateChange, rateInForce } from "@/lib/tax/tax-schedule";
import { readTaxSettings } from "@/lib/tax/tax-settings";

/**
 * The tax data a sale or a purchase is priced with, read from the database:
 * every group with its rates, the category tree's groups, and the business's
 * defaults. One read of each per request (`requestMemo`), so a sale with a
 * hundred lines costs a few small queries.
 *
 * The arithmetic is client-safe (lib/tax/document-tax.ts, sale-totals.ts);
 * this file and lib/tax/tax-admin.ts are the ones in lib/tax that read the
 * database.
 *
 * Active flags only decide what the pickers offer: a product already pointing
 * at a group whose rate was switched off keeps being charged it until someone
 * changes the product, so a sale never quietly loses its tax.
 */

export interface TaxTables {
  groups: Map<string, ResolvedTaxGroup>;
  categories: CategoryTaxTree;
  /** Settings → Tax default group, when it still exists. */
  storeGroupId: string | null;
  pricesIncludeTax: boolean;
  rounding: TaxRoundingMode;
  exemptReasons: string[];
}

/** The same tables as plain data: the till's offline snapshot and the client's pickers. */
export interface TaxTablesSnapshot {
  groups: ResolvedTaxGroup[];
  categories: CategoryTaxNode[];
  storeGroupId: string | null;
  pricesIncludeTax: boolean;
  rounding: TaxRoundingMode;
  exemptReasons: string[];
}

type RateRow = {
  _id: unknown;
  name: string;
  code?: string | null;
  /** Absent: a percent (rows written before G4). */
  kind?: TaxRateKind | string | null;
  rate: number;
  amount?: number | null;
  scheduledRate?: number | null;
  scheduledAmount?: number | null;
  scheduledFrom?: Date | string | null;
  scheduledUntil?: Date | string | null;
};
type GroupRow = {
  _id: unknown;
  name: string;
  code?: string | null;
  treatment?: TaxTreatment | string | null;
  components?: Array<{ rateId: unknown; compound?: boolean }>;
};

const OBJECT_ID = /^[a-f0-9]{24}$/i;

const TREATMENTS: readonly string[] = ["standard", "zero_rated", "exempt", "out_of_scope"] satisfies readonly TaxTreatment[];

/**
 * Groups as the engine reads them, from the stored rows, charging what is in
 * force at `at` (a rate's scheduled change, once started and until it ends);
 * the next switch still ahead rides along as `next` for the till. A rate that
 * no longer exists, or a withholding rate (never charged on a sale), is
 * skipped. A fixed rate (G4) charges its amount per unit.
 */
export function resolveTaxGroups(groups: GroupRow[], rates: RateRow[], at: Date = new Date()): Map<string, ResolvedTaxGroup> {
  const rateById = new Map(rates.map((rate) => [String(rate._id), rate]));
  return new Map(
    groups.map((group) => {
      const components: TaxComponent[] = [];
      for (const component of group.components ?? []) {
        const rate = rateById.get(String(component.rateId));
        if (!rate || rate.kind === "withholding") continue;
        const fixed = rate.kind === "fixed";
        const pending = pendingRateChange(rate, at);
        const next = pending
          ? {
              rate: fixed ? 0 : percentToFraction(pending.rate),
              ...(fixed ? { fixed: Math.max(0, pending.amount ?? 0) } : {}),
              from: pending.from.toISOString(),
              ...(pending.until ? { until: pending.until.toISOString() } : {}),
            }
          : null;
        components.push({
          rateId: String(rate._id),
          name: rate.name,
          ...(rate.code ? { code: rate.code } : {}),
          rate: fixed ? 0 : percentToFraction(rateInForce(rate, at)),
          compound: Boolean(component.compound),
          ...(fixed ? { fixed: Math.max(0, amountInForce(rate, at) ?? 0) } : {}),
          ...(next ? { next } : {}),
        });
      }
      const id = String(group._id);
      const treatment = TREATMENTS.includes(String(group.treatment)) ? (group.treatment as TaxTreatment) : null;
      return [
        id,
        { id, name: group.name, ...(group.code ? { code: group.code } : {}), ...(treatment ? { treatment } : {}), components },
      ];
    }),
  );
}

/**
 * Every group with its components in their order (a compound rate is charged
 * on the ones before it), the oldest group first.
 */
async function readGroupRows(): Promise<GroupRow[]> {
  const [groups, components] = await Promise.all([
    db
      .select({ _id: taxGroups._id, name: taxGroups.name, code: taxGroups.code, treatment: taxGroups.treatment })
      .from(taxGroups)
      .orderBy(asc(taxGroups._id)),
    db
      .select({ taxGroupId: taxGroupComponents.taxGroupId, rateId: taxGroupComponents.rateId, compound: taxGroupComponents.compound })
      .from(taxGroupComponents)
      .orderBy(asc(taxGroupComponents.taxGroupId), asc(taxGroupComponents.position)),
  ]);
  const byGroup = new Map<string, Array<{ rateId: string; compound: boolean }>>();
  for (const { taxGroupId, ...component } of components) {
    byGroup.set(taxGroupId, [...(byGroup.get(taxGroupId) ?? []), component]);
  }
  return groups.map((group) => ({ ...group, components: byGroup.get(group._id) ?? [] }));
}

async function readTaxTables(at: Date): Promise<TaxTables> {
  const [settings, rates, groups, categoryRows] = await Promise.all([
    getSettingsLean(),
    db
      .select({
        _id: taxRates._id,
        name: taxRates.name,
        code: taxRates.code,
        kind: taxRates.kind,
        rate: taxRates.rate,
        amount: taxRates.amount,
        scheduledRate: taxRates.scheduledRate,
        scheduledAmount: taxRates.scheduledAmount,
        scheduledFrom: taxRates.scheduledFrom,
        scheduledUntil: taxRates.scheduledUntil,
      })
      .from(taxRates),
    readGroupRows(),
    db.select({ _id: categories._id, parentId: categories.parentId, taxGroupId: categories.taxGroupId }).from(categories),
  ]);
  const tax = readTaxSettings(settings?.tax);
  const resolved = resolveTaxGroups(groups, rates, at);
  return {
    groups: resolved,
    categories: buildCategoryTaxTree(categoryRows),
    storeGroupId: tax.defaultTaxGroupId && resolved.has(tax.defaultTaxGroupId) ? tax.defaultTaxGroupId : null,
    pricesIncludeTax: settings?.general?.pricesIncludeTax === true,
    rounding: tax.rounding,
    exemptReasons: tax.exemptReasons,
  };
}

/**
 * The tax tables, read once per request: the rates in force now, or at `at`
 * — an offline sale replayed after a rate changed is charged what was in
 * force when it was rung up, as the till did.
 */
export function loadTaxTables(at?: Date): Promise<TaxTables> {
  if (!at) return requestMemo("tax:tables", () => readTaxTables(new Date()));
  return requestMemo(`tax:tables:${at.getTime()}`, () => readTaxTables(at));
}

/**
 * A branch's default group, or null. M2 stores it on the branch
 * (`locations.default_tax_group_id`); this is the one place the tax engine
 * reads it, so moving it means changing this function only.
 */
export async function branchDefaultTaxGroupId(locationId: string | null | undefined): Promise<string | null> {
  if (!locationId || !OBJECT_ID.test(locationId)) return null;
  const [branch] = await db
    .select({ defaultTaxGroupId: locations.defaultTaxGroupId })
    .from(locations)
    .where(eq(locations._id, storedId(locationId)))
    .limit(1);
  const id = branch?.defaultTaxGroupId ?? "";
  return OBJECT_ID.test(id) ? id : null;
}

/**
 * A branch's tax overrides (G14): the groups it charges something else for,
 * → that group or null (tax-free there). Empty for no branch or none set.
 */
export async function branchTaxOverrides(locationId: string | null | undefined): Promise<Map<string, string | null>> {
  if (!locationId || !OBJECT_ID.test(locationId)) return new Map();
  return requestMemo(`tax:overrides:${locationId}`, async () => {
    const rows = await db
      .select({ fromGroupId: taxGroupBranchOverrides.fromGroupId, toGroupId: taxGroupBranchOverrides.toGroupId })
      .from(taxGroupBranchOverrides)
      .where(eq(taxGroupBranchOverrides.locationId, storedId(locationId)));
    return new Map(rows.map((row) => [row.fromGroupId, row.toGroupId ?? null]));
  });
}

/**
 * What a product falls back to at a branch, and what the branch swaps (G14):
 * its default group, the business's, and its overrides, each only while the
 * group it names still exists.
 */
export async function branchTaxDefaults(locationId: string | null | undefined, tables: TaxTables): Promise<TaxDefaults> {
  const [branchGroupId, overrides] = await Promise.all([branchDefaultTaxGroupId(locationId), branchTaxOverrides(locationId)]);
  const known = new Map([...overrides].filter(([from, to]) => tables.groups.has(from) && (to === null || tables.groups.has(to))));
  return {
    branchGroupId: branchGroupId && tables.groups.has(branchGroupId) ? branchGroupId : null,
    storeGroupId: tables.storeGroupId,
    ...(known.size > 0 ? { overrides: known } : {}),
  };
}

/** Every tax group's id, name and code (when it has one): how a file names a group, the import's and the export's. */
export async function taxGroupLabels(): Promise<Array<{ _id: string; name: string; code?: string }>> {
  const rows = await db.select({ _id: taxGroups._id, name: taxGroups.name, code: taxGroups.code }).from(taxGroups).orderBy(asc(taxGroups._id));
  return rows.map((row) => ({ _id: row._id, name: row.name, ...(row.code ? { code: row.code } : {}) }));
}

/** A group by id from the tables, or null (tax-free) when unknown. */
export function taxGroupFrom(tables: TaxTables, groupId: string | null | undefined): ResolvedTaxGroup | null {
  return groupId ? (tables.groups.get(groupId) ?? null) : null;
}

/**
 * Each product's group for a sale or purchase at a branch: product → category
 * chain → the branch's default → the business's default, then the branch's
 * override (G14); null = tax-free. Keyed by product id.
 */
export async function resolveProductTaxGroups(
  products: ReadonlyArray<TaxableProduct & { _id: unknown }>,
  options: { locationId?: string | null; tables?: TaxTables } = {},
): Promise<Map<string, ResolvedTaxGroup | null>> {
  const tables = options.tables ?? (await loadTaxTables());
  const defaults = await branchTaxDefaults(options.locationId, tables);
  return new Map(
    products.map((product) => [
      String(product._id),
      taxGroupFrom(tables, resolveProductTaxGroupId(product, tables.categories, defaults)),
    ]),
  );
}

export function snapshotTaxTables(tables: TaxTables): TaxTablesSnapshot {
  return {
    groups: [...tables.groups.values()],
    categories: [...tables.categories.values()],
    storeGroupId: tables.storeGroupId,
    pricesIncludeTax: tables.pricesIncludeTax,
    rounding: tables.rounding,
    exemptReasons: tables.exemptReasons,
  };
}
