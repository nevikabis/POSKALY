import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { DEVICE_SUBTYPES, deviceProfiles, products, WARRANTY_BASES, type DeviceSubtype, type WarrantyBasis } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";
import { isValidId, newId } from "@/lib/ids";

/**
 * BT T1 Electronics (D-769): a stock item as a device: what it is (a mobile, a laptop, a TV, …) and how many IMEIs one
 * unit carries (0, 1, 2: a dual-SIM phone). One per product, saved from the product page's Device card. The type-only
 * feature `electronics.devices` (F1): an electronics shop (`electronics`, `electronics_installments`) reads and writes it,
 * no other (the API's gate; `devicesOn` for core's own readers).
 *
 * With one or two IMEIs the item tracks serial numbers (each unit its own), and receiving checks every unit's numbers as
 * IMEIs (./../inventory/imei.ts, `receiveSerialLines`); the till and the receiving screens ask for IMEI 1 and IMEI 2.
 */

export const ELECTRONICS_DEVICES = "electronics.devices";
export { DEVICE_SUBTYPES, WARRANTY_BASES, type DeviceSubtype, type WarrantyBasis };

/** The subtypes that carry a SIM, whose first save suggests IMEIs (the owner may say 0). */
export const SIM_SUBTYPES: readonly DeviceSubtype[] = ["mobile", "tablet", "wearable"];

export function devicesOn(): Promise<boolean> {
  return tenantHasFeature(ELECTRONICS_DEVICES);
}

export interface DeviceProfileView {
  productId: string;
  productName: string;
  /** Null: no profile saved (the item is not described as a device). */
  subtype: DeviceSubtype | null;
  imeiSlots: 0 | 1 | 2;
  trackSerials: boolean;
  /** BT T3 Electronics (D-771): a unit's warranty runs from the sale, or from its first activation when known. */
  warrantyBasis: WarrantyBasis;
  updatedAt: string | null;
}

export interface DeviceProfileInput {
  subtype: DeviceSubtype;
  imeiSlots: number;
  /** BT T3 Electronics (D-771): left out: kept (a new profile's: `sale`). */
  warrantyBasis?: WarrantyBasis;
}

async function productOf(productId: string, executor: Executor = db) {
  if (!isValidId(productId)) throw new NotFoundError("Product not found");
  const [product] = await executor
    .select({ id: products._id, name: products.name, kind: products.kind, trackSerials: products.trackSerials })
    .from(products)
    .where(eq(products._id, productId.toLowerCase()))
    .limit(1);
  if (!product) throw new NotFoundError("Product not found");
  return product;
}

const slotsOf = (value: unknown): 0 | 1 | 2 => (value === 1 || value === 2 ? value : 0);

export async function readDeviceProfile(productId: string): Promise<DeviceProfileView> {
  const product = await productOf(productId);
  const [row] = await db.select().from(deviceProfiles).where(eq(deviceProfiles.productId, product.id)).limit(1);
  return {
    productId: product.id,
    productName: product.name,
    subtype: row?.subtype ?? null,
    imeiSlots: slotsOf(row?.imeiSlots),
    trackSerials: product.trackSerials === true,
    warrantyBasis: row?.warrantyBasis === "activation" ? "activation" : "sale",
    updatedAt: row ? row.updatedAt.toISOString() : null,
  };
}

/** The problems of a profile, by field (pure; the card checks the same before it sends). */
export function deviceProfileProblems(input: { subtype?: unknown; imeiSlots?: unknown; warrantyBasis?: unknown }, product: { kind?: unknown; trackSerials?: unknown }): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  const add = (field: string, message: string) => (problems[field] ??= []).push(message);
  if (typeof input.subtype !== "string" || !(DEVICE_SUBTYPES as readonly string[]).includes(input.subtype)) add("subtype", `One of ${DEVICE_SUBTYPES.join(", ")}`);
  if (!(input.imeiSlots === 0 || input.imeiSlots === 1 || input.imeiSlots === 2)) add("imeiSlots", "IMEIs per unit is 0, 1 or 2");
  if (input.warrantyBasis !== undefined && !(WARRANTY_BASES as readonly string[]).includes(String(input.warrantyBasis))) add("warrantyBasis", "From the sale or from the activation");
  if (product.kind !== "stock") add("subtype", "Only a stock item is a device");
  else if ((input.imeiSlots === 1 || input.imeiSlots === 2) && product.trackSerials !== true) add("imeiSlots", "Track serial numbers first: each unit's IMEI is its serial number");
  return problems;
}

/** Save (or replace) a product's profile whole. */
export async function saveDeviceProfile(productId: string, input: DeviceProfileInput): Promise<DeviceProfileView> {
  const product = await productOf(productId);
  const problems = deviceProfileProblems(input, product);
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  const values = { subtype: input.subtype, imeiSlots: input.imeiSlots, ...(input.warrantyBasis ? { warrantyBasis: input.warrantyBasis } : {}), updatedAt: new Date() };
  await db
    .insert(deviceProfiles)
    .values({ _id: newId(), productId: product.id, ...values })
    .onConflictDoUpdate({ target: [deviceProfiles.productId], set: values });
  return readDeviceProfile(product.id);
}

/** Each product's IMEIs per unit (absent: 0), on the caller's transaction (receiving reads it beside the serials). */
export async function imeiSlotsOf(executor: Executor, productIds: readonly string[]): Promise<Map<string, 1 | 2>> {
  const ids = [...new Set(productIds)];
  if (ids.length === 0) return new Map();
  const rows = await executor.select({ productId: deviceProfiles.productId, slots: deviceProfiles.imeiSlots }).from(deviceProfiles).where(inArray(deviceProfiles.productId, ids));
  const out = new Map<string, 1 | 2>();
  for (const row of rows) {
    const slots = slotsOf(row.slots);
    if (slots > 0) out.set(String(row.productId), slots as 1 | 2);
  }
  return out;
}
