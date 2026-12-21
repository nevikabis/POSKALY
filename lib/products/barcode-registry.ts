import { and, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { ConflictError } from "@/lib/api/errors";
import { normalizeBarcodeForLookup } from "@/lib/catalog/barcodes";
import { executorFor, uniqueViolation } from "@/lib/catalog/db-helpers";
import { barcodeRegistry } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import {
  detectBarcodeFormat,
  type BarcodeFormat,
  type BarcodeSource,
} from "@/lib/barcode/standards";

/**
 * Every barcode in the catalogue, once (`barcode_registry`): its unique
 * `value_normalized` makes "a barcode exists once across products and
 * variants" a database fact rather than a check two concurrent saves can
 * both pass. Written only here, in the product write's transaction, after the
 * product and its variants (the rows point at them); read by the till's
 * scanner lookup.
 */

type LooseBarcodeTarget = {
  _id?: unknown;
  barcode?: unknown;
  barcodeFormat?: unknown;
  barcodeSource?: unknown;
};

type LooseProduct = LooseBarcodeTarget & {
  variants?: readonly LooseBarcodeTarget[] | null;
};

type RegistryEntry = {
  value: string;
  valueNormalized: string;
  variantId?: string;
  format: BarcodeFormat;
  source?: BarcodeSource;
};

function toEntry(
  target: LooseBarcodeTarget,
  variant = false,
): RegistryEntry | null {
  const value = typeof target.barcode === "string" ? target.barcode.trim() : "";
  const valueNormalized = normalizeBarcodeForLookup(value);
  if (!value || !valueNormalized) return null;
  const variantId = variant && target._id ? String(target._id) : undefined;
  return {
    value,
    valueNormalized,
    variantId,
    format:
      typeof target.barcodeFormat === "string"
        ? (target.barcodeFormat as BarcodeFormat)
        : detectBarcodeFormat(value),
    source:
      typeof target.barcodeSource === "string"
        ? (target.barcodeSource as BarcodeSource)
        : undefined,
  };
}

export function buildBarcodeRegistryEntries(
  product: LooseProduct,
): RegistryEntry[] {
  const entries: RegistryEntry[] = [];
  const productEntry = toEntry(product);
  if (productEntry) entries.push(productEntry);
  for (const variant of product.variants || []) {
    const entry = toEntry(variant, true);
    if (entry) entries.push(entry);
  }
  return entries;
}

const TAKEN = "Barcode is already assigned to another product or variant";

/**
 * Refuses the product's barcodes when one repeats, or another product or
 * variant holds one. A read: the product's own write follows, then
 * `reserveProductBarcodeRegistry` claims them.
 */
export async function assertProductBarcodesFree(
  productId: string,
  product: LooseProduct,
  tx?: Tx | null,
): Promise<RegistryEntry[]> {
  const entries = buildBarcodeRegistryEntries(product);
  const values = entries.map((entry) => entry.valueNormalized);
  if (new Set(values).size !== values.length) {
    throw new ConflictError(
      "A barcode can only be assigned to one product or variant",
    );
  }
  if (values.length > 0) {
    const [held] = await executorFor(tx)
      .select({ _id: barcodeRegistry._id })
      .from(barcodeRegistry)
      // Posmic CG-37 (D-490): a pack's barcode (this product's packs too) is no product's or variant's.
      .where(and(inArray(barcodeRegistry.valueNormalized, values), or(ne(barcodeRegistry.productId, productId), isNotNull(barcodeRegistry.productUnitId))))
      .limit(1);
    if (held) throw new ConflictError(TAKEN);
  }
  return entries;
}

/**
 * Claims the product's barcodes: an entry of its own is brought up to date
 * (moved to another of its variants, say); one another product holds is
 * refused, whichever save got there first — the unique index decides a race.
 * The product (and its variants) must already be written.
 */
export async function reserveProductBarcodeRegistry(
  productId: string,
  product: LooseProduct,
  tx?: Tx | null,
) {
  const entries = await assertProductBarcodesFree(productId, product, tx);
  const executor = executorFor(tx);
  const now = new Date();
  try {
    for (const entry of entries) {
      const fields = {
        value: entry.value,
        variantId: entry.variantId ?? null,
        format: entry.format,
        source: entry.source ?? null,
        active: true,
      };
      const claimed = await executor
        .insert(barcodeRegistry)
        .values({ ...fields, valueNormalized: entry.valueNormalized, productId, createdAt: now, updatedAt: now })
        .onConflictDoUpdate({
          target: barcodeRegistry.valueNormalized,
          set: { ...fields, updatedAt: now },
          // Only the product's own entry is updated; another product's stays its own.
          // Posmic CG-37 (D-490): and a pack's entry stays the pack's.
          setWhere: and(eq(barcodeRegistry.productId, sql`excluded.product_id`), isNull(barcodeRegistry.productUnitId)),
        })
        .returning({ _id: barcodeRegistry._id });
      if (claimed.length === 0) throw new ConflictError(TAKEN);
    }
  } catch (error) {
    if (uniqueViolation(error) !== null) throw new ConflictError(TAKEN);
    throw error;
  }
  return entries;
}

export async function syncProductBarcodeRegistry(
  productId: string,
  product: LooseProduct,
  tx?: Tx | null,
) {
  const entries = await reserveProductBarcodeRegistry(
    productId,
    product,
    tx,
  );
  const values = entries.map((entry) => entry.valueNormalized);
  await executorFor(tx)
    .delete(barcodeRegistry)
    .where(
      and(
        eq(barcodeRegistry.productId, productId),
        // Posmic CG-37 (D-490): the packs' barcodes are the pack store's.
        isNull(barcodeRegistry.productUnitId),
        values.length > 0 ? notInArray(barcodeRegistry.valueNormalized, values) : undefined,
      ),
    );
}

export async function releaseProductBarcodeRegistry(
  productId: string,
  tx?: Tx | null,
) {
  await executorFor(tx).delete(barcodeRegistry).where(eq(barcodeRegistry.productId, productId));
}
