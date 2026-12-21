import { asc, eq, inArray, max } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { barcodeRegistry, products, productUnits, productVariants, units } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import type { UnitDimension } from "@/lib/restaurant/till/unit-measures";
import type { ProductKind } from "@/lib/products/product-kinds";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { detectBarcodeFormat } from "@/lib/barcode/standards";
import { normalizeBarcodeForLookup } from "@/lib/catalog/barcodes";
import { uniqueViolation } from "@/lib/catalog/db-helpers";
import { changedSinceReadError } from "@/lib/catalog/edit-version";
import { isValidId } from "@/lib/ids";
import { MAX_PACK_UNITS, measuredPackFactor, PACK_FACTOR_MESSAGES, packFactorProblem, unitMeasureOf } from "./pack-unit-rules";

/**
 * Posmic CG-37 (D-490): a product's pack units, read and written whole (the product editor's Units card).
 *
 * - A pack is a unit of the units list other than the product's own (the base, what stock is kept in), with a factor
 *   to it: a counted unit (a carton, a box) any positive factor; a unit of the base's own dimension the factor the two
 *   measures fix (a kilogram of a product stocked in grams is 1000); a unit of another dimension never.
 * - For the product (every variant follows it) or one variant; a unit once each. Its own barcode, once across the
 *   catalogue (`barcode_registry`, beside the products' and variants'); a product with variants gives one on a
 *   variant's pack, so a scan names the variant. Its own price (none: the base price × factor), and whether it is
 *   bought, sold, and the default unit of a purchase line (one per product and variant).
 * - Only stock items (kind `stock`) have packs. A save replaces them, keeping each pack's id (lines and tills name
 *   it), pinned to the version read; the tills hear of it (the product's sync clock moves, its edit version does not).
 */

export interface PackUnitActor {
  audit: AuditContext;
}

export interface PackUnitMeasure {
  _id: string | null;
  name: string;
  symbol: string;
  decimals: number;
  dimension: UnitDimension;
  factor: number;
}

export interface PackUnitView {
  id: string;
  /** Null: the product's pack, which every variant without its own of the unit follows. */
  variantId: string | null;
  unitId: string;
  unit: PackUnitMeasure;
  factor: number;
  /** The factor the two units' measures fix (a unit of the base's dimension); null for a counted pack. */
  measuredFactor: number | null;
  barcode: string | null;
  price: number | null;
  buy: boolean;
  sell: boolean;
  defaultBuy: boolean;
}

export interface ProductPackUnitsView {
  productId: string;
  name: string;
  kind: ProductKind;
  /** The stock unit: what stock is kept, counted and valued in. */
  baseUnit: PackUnitMeasure;
  variants: Array<{ id: string; name: string }>;
  units: PackUnitView[];
  /** The latest write's time in ms (0: none yet); a save names it. */
  version: number;
}

export interface PackUnitInput {
  /** A pack this product has: kept under its id (lines and tills name it); none: a new one. */
  id?: string | null;
  variantId?: string | null;
  unitId: string;
  factor: number;
  barcode?: string | null;
  price?: number | null;
  buy?: boolean | null;
  sell?: boolean | null;
  defaultBuy?: boolean | null;
}

export interface SavePackUnitsInput {
  units: PackUnitInput[];
  version?: number | null;
}

const PIECE: PackUnitMeasure = { _id: null, name: "Piece", symbol: "pc", decimals: 0, dimension: "count", factor: 1 };
const TAKEN = "Barcode is already assigned to another product, variant or pack";

function problem(field: string, message: string): never {
  throw new ValidationError({ [field]: [message] });
}

function idOrNull(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const id = String(value).trim().toLowerCase();
  return isValidId(id) ? id : "invalid";
}

/** Posify: a unit's measure is its symbol's (./pack-unit-rules.ts `unitMeasureOf`). */
function measureOfRow(row: { _id: string; name: string; symbol: string; decimals: number }): PackUnitMeasure {
  const measure = unitMeasureOf(row);
  return { _id: row._id, name: row.name, symbol: row.symbol, decimals: row.decimals, dimension: measure.dimension, factor: measure.factor };
}

async function unitMeasures(ids: readonly string[], executor: Executor): Promise<Map<string, PackUnitMeasure & { isActive: boolean }>> {
  if (ids.length === 0) return new Map();
  const rows = await executor
    .select({ _id: units._id, name: units.name, symbol: units.symbol, decimals: units.decimals, isActive: units.isActive })
    .from(units)
    .where(inArray(units._id, [...new Set(ids)]));
  return new Map(rows.map((row) => [row._id, { ...measureOfRow(row), isActive: row.isActive }]));
}

async function packProduct(productId: string, executor: Executor, lock = false) {
  const query = executor.select({ _id: products._id, name: products.name, kind: products.kind, unitId: products.unitId, barcode: products.barcode }).from(products).where(eq(products._id, productId)).limit(1);
  const [row] = lock ? await query.for("update") : await query;
  if (!row) throw new NotFoundError("Product");
  const variants = await executor
    .select({ _id: productVariants._id, name: productVariants.name, barcode: productVariants.barcode })
    .from(productVariants)
    .where(eq(productVariants.productId, productId))
    .orderBy(asc(productVariants.position));
  const base = row.unitId ? ((await unitMeasures([row.unitId], executor)).get(row.unitId) ?? PIECE) : PIECE;
  return { ...row, variants, base };
}

async function packsVersion(productId: string, executor: Executor): Promise<number> {
  const [row] = await executor.select({ at: max(productUnits.updatedAt) }).from(productUnits).where(eq(productUnits.productId, productId));
  return row?.at ? new Date(row.at).getTime() : 0;
}

/** A product's packs as the editor reads them: the product's own first, then each variant's, in their order. */
export async function readProductPackUnits(id: string, executor: Executor = db): Promise<ProductPackUnitsView> {
  if (!isValidId(id)) throw new NotFoundError("Product");
  const productId = id.toLowerCase();
  const product = await packProduct(productId, executor);
  const rows = await executor
    .select({
      _id: productUnits._id,
      variantId: productUnits.variantId,
      unitId: productUnits.unitId,
      factor: productUnits.factor,
      barcode: productUnits.barcode,
      price: productUnits.price,
      buy: productUnits.buy,
      sell: productUnits.sell,
      defaultBuy: productUnits.defaultBuy,
    })
    .from(productUnits)
    .where(eq(productUnits.productId, productId))
    .orderBy(asc(productUnits.position));
  const measures = await unitMeasures(
    rows.map((row) => row.unitId),
    executor,
  );
  const { base } = product;
  return {
    productId,
    name: product.name,
    kind: product.kind,
    baseUnit: { _id: base._id, name: base.name, symbol: base.symbol, decimals: base.decimals, dimension: base.dimension, factor: base.factor },
    variants: product.variants.map((variant) => ({ id: variant._id, name: variant.name })),
    units: rows.map((row) => {
      const measure = measures.get(row.unitId);
      const unit: PackUnitMeasure = measure
        ? { _id: measure._id, name: measure.name, symbol: measure.symbol, decimals: measure.decimals, dimension: measure.dimension, factor: measure.factor }
        : { ...PIECE, _id: row.unitId };
      return {
        id: row._id,
        variantId: row.variantId,
        unitId: row.unitId,
        unit,
        factor: Number(row.factor),
        measuredFactor: measuredPackFactor(unit, base),
        barcode: row.barcode ?? null,
        price: row.price === null ? null : Number(row.price),
        buy: row.buy,
        sell: row.sell,
        defaultBuy: row.defaultBuy,
      };
    }),
    version: await packsVersion(productId, executor),
  };
}

interface CheckedPack {
  id: string | null;
  variantId: string | null;
  unitId: string;
  factor: number;
  barcode: string | null;
  barcodeNormalized: string | null;
  price: number | null;
  buy: boolean;
  sell: boolean;
  defaultBuy: boolean;
}

function packSummary(packs: ReadonlyArray<{ variantId: string | null; unitId: string; factor: number; price: number | null }>, names: ReadonlyMap<string, string>): string {
  if (packs.length === 0) return "no packs";
  return packs
    .map((pack) => `${pack.variantId ? `${names.get(pack.variantId) ?? pack.variantId}: ` : ""}${names.get(pack.unitId) ?? pack.unitId} = ${pack.factor}${pack.price !== null ? ` at ${pack.price}` : ""}`)
    .join("; ");
}

/**
 * Replaces a product's packs (an empty list: it has none). Refused: a product that is not a stock item; a unit that
 * is the stock unit, of another dimension, at a factor its measure does not give, or twice for one variant; a barcode
 * twice, held elsewhere in the catalogue, or on a product-wide pack of a product with variants; a default buying pack
 * that is not bought in, or two for one variant. Pinned to `version`: 412 when the packs were written since.
 */
export async function saveProductPackUnits(id: string, input: SavePackUnitsInput, actor: PackUnitActor): Promise<ProductPackUnitsView> {
  if (!isValidId(id)) throw new NotFoundError("Product");
  const productId = id.toLowerCase();
  if (!Array.isArray(input?.units)) problem("units", "Send the packs");
  if (input.units.length > MAX_PACK_UNITS) problem("units", `At most ${MAX_PACK_UNITS} packs`);
  await withTransaction("pack-units.save", async (tx) => {
    const product = await packProduct(productId, tx, true);
    if (input.version !== undefined && input.version !== null && (await packsVersion(productId, tx)) !== Number(input.version)) throw changedSinceReadError("product's units");
    if (input.units.length > 0 && product.kind !== "stock") problem("units", "Only stock items are bought and sold in packs");
    const variantIds = new Set(product.variants.map((variant) => variant._id));
    const measures = await unitMeasures(
      input.units.map((unit) => String(unit?.unitId ?? "").toLowerCase()).filter(isValidId),
      tx,
    );
    const before = await tx
      .select({ _id: productUnits._id, variantId: productUnits.variantId, unitId: productUnits.unitId, factor: productUnits.factor, price: productUnits.price })
      .from(productUnits)
      .where(eq(productUnits.productId, productId));
    const existing = new Set(before.map((row) => row._id));
    const seenUnits = new Set<string>();
    const seenIds = new Set<string>();
    const seenBarcodes = new Map<string, number>();
    const defaults = new Set<string>();
    const ownBarcodes = new Set(
      [product.barcode, ...product.variants.map((variant) => variant.barcode)].map((value) => normalizeBarcodeForLookup(value ?? "")).filter(Boolean),
    );
    const checked: CheckedPack[] = input.units.map((raw, index) => {
      const at = `units.${index}`;
      const id = idOrNull(raw?.id);
      const keep = id && id !== "invalid" && existing.has(id) && !seenIds.has(id) ? id : null;
      if (keep) seenIds.add(keep);
      const variantId = idOrNull(raw?.variantId);
      if (variantId === "invalid" || (variantId !== null && !variantIds.has(variantId))) problem(`${at}.variantId`, `Not a variant of ${product.name}`);
      const unitId = idOrNull(raw?.unitId);
      const measure = unitId && unitId !== "invalid" ? measures.get(unitId) : undefined;
      if (!unitId || unitId === "invalid" || !measure) problem(`${at}.unitId`, "Choose a unit from the units list");
      const key = `${variantId ?? ""}:${unitId}`;
      if (seenUnits.has(key)) problem(`${at}.unitId`, `${measure.name} is a pack ${variantId ? "of this variant" : "of the product"} already`);
      seenUnits.add(key);
      const factor = Number(raw?.factor);
      const why = packFactorProblem(measure, product.base, factor, unitId === product.base._id || (product.base._id === null && measure.symbol.trim().toLowerCase() === "pc" && measure.factor === 1));
      if (why) problem(why === "range" ? `${at}.factor` : why === "measured" ? `${at}.factor` : `${at}.unitId`, PACK_FACTOR_MESSAGES[why]);
      const priceValue = raw?.price === null || raw?.price === undefined || (raw.price as unknown) === "" ? null : Number(raw.price);
      if (priceValue !== null && !(Number.isFinite(priceValue) && priceValue >= 0 && priceValue < 1e15)) problem(`${at}.price`, "Enter a price of 0 or more, or leave it empty");
      const buy = raw?.buy !== false;
      const sell = raw?.sell !== false;
      if (!buy && !sell) problem(`${at}.sell`, "A pack is bought in, sold in, or both");
      const defaultBuy = raw?.defaultBuy === true;
      if (defaultBuy && !buy) problem(`${at}.defaultBuy`, "The default for buying must be bought in");
      if (defaultBuy) {
        const variantKey = variantId ?? "";
        if (defaults.has(variantKey)) problem(`${at}.defaultBuy`, variantId ? "This variant has a default buying pack already" : "The product has a default buying pack already");
        defaults.add(variantKey);
      }
      const barcode = typeof raw?.barcode === "string" && raw.barcode.trim() ? raw.barcode.trim().slice(0, 120) : null;
      const barcodeNormalized = barcode ? normalizeBarcodeForLookup(barcode) || null : null;
      if (barcode && !barcodeNormalized) problem(`${at}.barcode`, "Not a barcode");
      if (barcodeNormalized) {
        if (variantId === null && product.variants.length > 0) problem(`${at}.barcode`, "On a product with variants, give the barcode to a variant's pack, so a scan names the variant");
        if (seenBarcodes.has(barcodeNormalized)) problem(`${at}.barcode`, `The same barcode as pack ${seenBarcodes.get(barcodeNormalized)! + 1}`);
        if (ownBarcodes.has(barcodeNormalized)) problem(`${at}.barcode`, "That is the product's or a variant's own barcode");
        seenBarcodes.set(barcodeNormalized, index);
      }
      return { id: keep, variantId, unitId, factor, barcode, barcodeNormalized, price: priceValue, buy, sell, defaultBuy };
    });

    // Everything this product's packs held goes (their barcodes with them, ON DELETE CASCADE); each comes back under its id.
    await tx.delete(productUnits).where(eq(productUnits.productId, productId));
    const barcodes = checked.flatMap((pack) => (pack.barcodeNormalized ? [pack.barcodeNormalized] : []));
    if (barcodes.length > 0) {
      const [held] = await tx.select({ _id: barcodeRegistry._id }).from(barcodeRegistry).where(inArray(barcodeRegistry.valueNormalized, barcodes)).limit(1);
      if (held) throw new ConflictError(TAKEN);
    }
    const now = new Date();
    try {
      for (const [position, pack] of checked.entries()) {
        const [row] = await tx
          .insert(productUnits)
          .values({
            ...(pack.id ? { _id: pack.id } : {}),
            productId,
            variantId: pack.variantId,
            position,
            unitId: pack.unitId,
            factor: pack.factor,
            barcode: pack.barcode,
            barcodeNormalized: pack.barcodeNormalized,
            price: pack.price,
            buy: pack.buy,
            sell: pack.sell,
            defaultBuy: pack.defaultBuy,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ _id: productUnits._id });
        if (pack.barcode && pack.barcodeNormalized) {
          await tx.insert(barcodeRegistry).values({
            value: pack.barcode,
            valueNormalized: pack.barcodeNormalized,
            productId,
            variantId: pack.variantId,
            productUnitId: row!._id,
            format: detectBarcodeFormat(pack.barcode),
            source: null,
            active: true,
            createdAt: now,
            updatedAt: now,
          });
        }
      }
    } catch (error) {
      if (uniqueViolation(error) === "barcode_registry_value_normalized_key") throw new ConflictError(TAKEN);
      throw error;
    }
    // Posify: the tills read the catalogue afresh (its packs ride on each product); the product's edit version stays, so an
    // open product form saves as before.

    const names = new Map<string, string>([...product.variants.map((variant) => [variant._id, variant.name] as const), ...[...measures.values()].map((unit) => [unit._id ?? "", unit.name] as const)]);
    const beforeMeasures = await unitMeasures(
      before.map((row) => row.unitId),
      tx,
    );
    for (const unit of beforeMeasures.values()) if (unit._id) names.set(unit._id, unit.name);
    const beforeSummary = packSummary(
      before.map((row) => ({ variantId: row.variantId, unitId: row.unitId, factor: Number(row.factor), price: row.price === null ? null : Number(row.price) })),
      names,
    );
    const afterSummary = packSummary(checked, names);
    await audit(
      actor.audit,
      {
        action: "UPDATE",
        resource: "product",
        resourceId: productId,
        resourceName: product.name,
        changes: { summary: `Packs of ${product.name}: ${afterSummary}`, before: { packs: beforeSummary }, after: { packs: afterSummary } },
        metadata: { packs: checked.map(({ barcodeNormalized: _normalized, ...pack }) => pack) },
      },
      { tx },
    );
  });
  return readProductPackUnits(productId);
}
