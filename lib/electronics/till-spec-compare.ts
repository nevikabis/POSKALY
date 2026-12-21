import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { products, productSpecs } from "@/lib/pg/schema";
import { ValidationError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { activeSpecFields, specificationsOn } from "@/lib/specifications/spec-fields";
import { findBySpec, type SpecProductRow } from "@/lib/specifications/product-specs";
import type { SpecFieldView } from "@/lib/specifications/spec-fields";
import { facetValues, TILL_FACET_KEYS, tillFacetFilters, type TillFacetChoice, type TillFacetKey } from "./till-device-rules";

/**
 * BT Wave 2 Lane E2 Electronics (D-749): the till's "Compare" (online): the salesman narrows the phones by RAM and storage
 * (chips of the values the shop's catalogue holds), ticks two to four and sees them side by side on the comparable fields
 * (D-774's flag), each with its price and the stock at this branch. It reads D-770's finder (`findBySpec`); the side by
 * side is D-770's comparison as it stands (`GET /api/v1/specifications/compare`, already open to `pos.access`); nothing
 * is written. Settings → Inventory "Specifications" off: the till shows no
 * Compare (`on: false`) and the find answers nothing.
 */

export interface TillFacet {
  key: TillFacetKey;
  label: string;
  unit: string | null;
  values: number[];
}

export interface TillSpecFacets {
  on: boolean;
  facets: TillFacet[];
}

/** The RAM and storage values of the shop's active, for-sale products (a facet only while its field is active and searchable). */
export async function tillSpecFacets(): Promise<TillSpecFacets> {
  if (!(await specificationsOn())) return { on: false, facets: [] };
  const fields = (await activeSpecFields()).filter((field) => field.status === "active" && field.kind === "number" && field.filterable !== false);
  const facets: TillFacet[] = [];
  for (const key of TILL_FACET_KEYS) {
    const field = fields.find((each) => each.key === key);
    if (!field) continue;
    const rows = await db
      .selectDistinct({ value: sql<string>`(${productSpecs.values} ->> ${key})` })
      .from(productSpecs)
      .innerJoin(products, eq(products._id, productSpecs.productId))
      .where(and(eq(products.status, "active"), sql`true`, sql`jsonb_typeof(${productSpecs.values} -> ${key}) = 'number'`))
      .limit(200);
    facets.push({ key, label: field.label, unit: field.unit ?? null, values: facetValues(rows.map((row) => row.value)) });
  }
  return { on: true, facets };
}

export interface TillDeviceQuery extends TillFacetChoice {
  q?: string | null;
  locationId: string;
  inStock?: boolean;
}

/** The phones meeting the till's chips (and a typed word), the newest model first, with the stock at the till's branch. */
export async function tillFindDevices(query: TillDeviceQuery): Promise<{ fields: SpecFieldView[]; products: SpecProductRow[] }> {
  if (!isValidId(query.locationId)) throw new ValidationError({ locationId: ["Unknown branch"] });
  if (!(await specificationsOn())) return { fields: [], products: [] };
  const fields = await activeSpecFields();
  const present = new Set(fields.filter((field) => field.filterable !== false).map((field) => field.key));
  const found = await findBySpec({
    q: query.q ?? null,
    filters: tillFacetFilters({ ramGb: query.ramGb ?? null, storageGb: query.storageGb ?? null }, present),
    locationId: query.locationId,
    inStock: query.inStock === true,
    limit: 50,
  });
  return found;
}
