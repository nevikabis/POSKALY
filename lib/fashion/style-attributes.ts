import { and, eq, exists, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  products,
  STYLE_FITS,
  STYLE_GENDERS,
  STYLE_NECKLINES,
  STYLE_SLEEVES,
  styleAttributes,
  type StyleFit,
  type StyleGender,
  type StyleNeckline,
  type StyleSleeve,
} from "@/lib/pg/schema";
import { NotFoundError, ValidationError } from "../api/errors";
import { escapeLike } from "../catalog/db-helpers";
import { isValidId, newId } from "../ids";
import { sizingOn } from "./fashion-access";

/**
 * BT T3 Fashion (D-767): a style's attributes, without a variant (SKU) for any of them: its fabric (as written), fit,
 * neckline, sleeve, who it is for and the ages in years it fits, each null when not said. One row per stock product, saved
 * whole from the product page's Style card (a fashion shop's alone, `fashion.sizing`). The product list's and the till's
 * searches find a style by its fabric or by an attribute's word ("linen", "slim", "v neck", "unisex"); the sales by
 * attribute report groups by them.
 */

export interface StyleAttributesView {
  productId: string;
  productName: string;
  fabric: string | null;
  fit: StyleFit | null;
  neckline: StyleNeckline | null;
  sleeve: StyleSleeve | null;
  gender: StyleGender | null;
  ageFrom: number | null;
  ageTo: number | null;
  updatedAt: string | null;
}

export interface StyleAttributesInput {
  fabric?: string | null;
  fit?: StyleFit | null;
  neckline?: StyleNeckline | null;
  sleeve?: StyleSleeve | null;
  gender?: StyleGender | null;
  ageFrom?: number | null;
  ageTo?: number | null;
}

async function productOf(productId: string) {
  if (!isValidId(productId)) throw new NotFoundError("Product not found");
  const [product] = await db.select({ id: products._id, name: products.name, kind: products.kind, status: products.status }).from(products).where(eq(products._id, productId.toLowerCase())).limit(1);
  if (!product) throw new NotFoundError("Product not found");
  return product;
}

export async function readStyleAttributes(productId: string): Promise<StyleAttributesView> {
  const product = await productOf(productId);
  const [row] = await db.select().from(styleAttributes).where(eq(styleAttributes.productId, product.id)).limit(1);
  return {
    productId: product.id,
    productName: product.name,
    fabric: row?.fabric ?? null,
    fit: row?.fit ?? null,
    neckline: row?.neckline ?? null,
    sleeve: row?.sleeve ?? null,
    gender: row?.gender ?? null,
    ageFrom: row?.ageFrom ?? null,
    ageTo: row?.ageTo ?? null,
    updatedAt: row ? row.updatedAt.toISOString() : null,
  };
}

const oneOf = <T extends string>(values: readonly T[], value: unknown, field: string, errors: Record<string, string[]>): T | null => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string" && (values as readonly string[]).includes(value)) return value as T;
  (errors[field] ??= []).push(`One of ${values.join(", ")}`);
  return null;
};

const age = (value: unknown, field: string, errors: Record<string, string[]>): number | null => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 99) return value;
  (errors[field] ??= []).push("Whole years, 0 to 99");
  return null;
};

/** The attributes as they are kept, or every problem by field. */
export function styleAttributeProblems(input: StyleAttributesInput) {
  const errors: Record<string, string[]> = {};
  const fabric = typeof input.fabric === "string" ? input.fabric.trim().replace(/\s+/g, " ") || null : null;
  if (fabric && fabric.length > 80) (errors.fabric ??= []).push("At most 80 characters");
  const values = {
    fabric,
    fit: oneOf(STYLE_FITS, input.fit, "fit", errors),
    neckline: oneOf(STYLE_NECKLINES, input.neckline, "neckline", errors),
    sleeve: oneOf(STYLE_SLEEVES, input.sleeve, "sleeve", errors),
    gender: oneOf(STYLE_GENDERS, input.gender, "gender", errors),
    ageFrom: age(input.ageFrom, "ageFrom", errors),
    ageTo: age(input.ageTo, "ageTo", errors),
  };
  if (values.ageFrom !== null && values.ageTo !== null && values.ageFrom > values.ageTo) (errors.ageTo ??= []).push("From the younger age to the older");
  return { values, errors };
}

/** Saves a stock product's attributes whole (an empty save keeps an empty row: every attribute not said). */
export async function saveStyleAttributes(productId: string, input: StyleAttributesInput): Promise<StyleAttributesView> {
  const product = await productOf(productId);
  if (product.kind !== "stock") throw new ValidationError({ productId: ["Only an item kept in stock has a style's attributes"] });
  const { values, errors } = styleAttributeProblems(input);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const now = new Date();
  await db
    .insert(styleAttributes)
    .values({ _id: newId(), productId: product.id, ...values, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: [styleAttributes.productId], set: { ...values, updatedAt: now } });
  return readStyleAttributes(product.id);
}

/** A typed word as an attribute's value ("V neck", "v-neck" are `v_neck`; "Three quarter" is `three_quarter`). */
export function attributeWord(search: string): string {
  return search.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/** The searches' condition: the product's style is of this fabric, or has an attribute of this word. */
export function styleMatches(productId: SQL | typeof products._id, search: string): SQL {
  const word = attributeWord(search);
  return exists(
    db
      .select({ one: sql`1` })
      .from(styleAttributes)
      .where(
        and(
          eq(styleAttributes.productId, productId),
          or(
            ilike(styleAttributes.fabric, `%${escapeLike(search.trim())}%`),
            eq(styleAttributes.fit, word as StyleFit),
            eq(styleAttributes.neckline, word as StyleNeckline),
            eq(styleAttributes.sleeve, word as StyleSleeve),
            eq(styleAttributes.gender, word as StyleGender),
          ),
        ),
      ),
  );
}

const words = (value: string) => value.replace(/_/g, " ");

/** BT T3 (D-767): the words a style is found by at the till, offline too: its fabric and each attribute said ("v neck"). */
export function styleWordsOf(row: Pick<typeof styleAttributes.$inferSelect, "fabric" | "fit" | "neckline" | "sleeve" | "gender">): string[] {
  return [row.fabric, row.fit, row.neckline, row.sleeve, row.gender].filter((value): value is string => Boolean(value)).map((value) => words(value).toLowerCase());
}

/**
 * The till catalogue's products with their style's words (`POSProduct.style`), a fashion shop's alone, so the offline
 * search finds a style by its fabric or an attribute's word as the online one does.
 */
export async function withStyles<T extends { _id: string; style?: { words: string[] } }>(products: T[]): Promise<T[]> {
  if (products.length === 0) return products;
  if (!(await sizingOn())) return products;
  const rows = await db.select().from(styleAttributes).where(inArray(styleAttributes.productId, products.map((product) => product._id)));
  if (rows.length === 0) return products;
  const byProduct = new Map(rows.map((row) => [String(row.productId), styleWordsOf(row)]));
  return products.map((product) => {
    const found = byProduct.get(product._id);
    return found && found.length ? { ...product, style: { words: found } } : product;
  });
}
