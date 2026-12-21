import "server-only";

import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { assertMayChangeBusinessSettings, mayChangeBusinessSettings } from "@/lib/access/scope";
import type { AuditContext } from "@/lib/audit";
import { listPOSProducts } from "@/lib/pos/list-products";
import type { PosOperator } from "@/lib/pos/operator";
import type { POSProduct } from "@/lib/pos/pos-types";
import { readPosQuickKeys, savePosQuickKeys } from "@/lib/settings/pos-quick-keys";
import { MAX_QUICK_KEYS, QUICK_KEYS_PERMISSION } from "@/lib/settings/sections/pos";

/**
 * Quick keys (main-app F10): the products a till shows first, one list for
 * every register (M2's `settings.pos.quickKeys`), set by whoever holds
 * `QUICK_KEYS_PERMISSION` on the operator. Products are read back through
 * the register's own catalogue, so a key never shows a product this till
 * may not sell (archived, draft).
 */

/** The quick keys are every till's, so arranging them is a whole-business settings change. */
export function canManageQuickKeys(operator: Pick<PosOperator, "permissions" | "isOwner" | "locationIds" | "registerIds">): boolean {
  return hasPermission(operator.permissions, QUICK_KEYS_PERMISSION) && mayChangeBusinessSettings(operator);
}

export async function readQuickKeys(
  operator: PosOperator,
  locationId: string,
): Promise<{ productIds: string[]; products: POSProduct[]; canEdit: boolean }> {
  const productIds = await readPosQuickKeys();
  const listing = productIds.length ? await listPOSProducts({ locationId, ids: productIds }) : { products: [] as POSProduct[] };
  const byId = new Map(listing.products.map((product) => [product._id, product]));
  const products = productIds.map((id) => byId.get(id)).filter((product): product is POSProduct => Boolean(product));
  return { productIds: products.map((product) => product._id), products, canEdit: canManageQuickKeys(operator) };
}

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

export async function saveQuickKeys(operator: PosOperator, locationId: string, productIds: string[], audit: AuditContext): Promise<string[]> {
  if (!hasPermission(operator.permissions, QUICK_KEYS_PERMISSION)) throw new AuthorizationError("Only someone who manages the POS's settings can change the quick keys");
  assertMayChangeBusinessSettings(operator);
  const unique = [...new Set(productIds.map((id) => String(id).trim()))];
  if (unique.length > MAX_QUICK_KEYS) throw new ValidationError(`A POS holds up to ${MAX_QUICK_KEYS} quick keys`);
  // A malformed id is a client's mistake, not a key to drop quietly: a list of nothing but
  // malformed ids would otherwise clear every till's quick keys (main-app's rule, Q1).
  // 24 hex characters: `ObjectId.isValid` also takes any 12-character string ("abcdefghijkl").
  if (unique.some((id) => !OBJECT_ID_HEX.test(id))) throw new ValidationError("A quick key names a product that does not exist");
  const { products } = unique.length ? await listPOSProducts({ locationId, ids: unique }) : { products: [] as POSProduct[] };
  const sellable = new Set(products.map((product) => product._id));
  return savePosQuickKeys(unique.filter((id) => sellable.has(id)), audit);
}
