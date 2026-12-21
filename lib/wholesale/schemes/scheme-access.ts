import { AuthorizationError, ValidationError } from "../../api/errors";
import { hasPermission } from "../../access/permissions";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";
import type { AuditContext } from "../../audit";
import type { LocationScope } from "../../access/scope";

/**
 * BT W3 Wholesale (D-765): who may do what with supplier schemes, and the type-only feature that holds them
 * (`wholesale.schemes`, a wholesaler's: the contract gate answers 403 for another type, and core refuses too).
 *
 *   see schemes, claims and the report   purchasing.view
 *   make, end or cancel a scheme         purchasing.approve (a deal with a supplier, as approving its orders)
 *   claim and record what came back      purchasing.pay (money or goods from the supplier)
 */

export const SCHEMES_FEATURE = "wholesale.schemes";
export const SCHEMES_OFF_MESSAGE = "Supplier schemes are a wholesale business's feature";
export const SCHEME_VIEW_PERMISSION = "purchasing.view";
export const SCHEME_MANAGE_PERMISSION = "purchasing.approve";
export const SCHEME_CLAIM_PERMISSION = "purchasing.pay";

export interface SchemeViewer {
  userId: string | null;
  name: string;
  permissions: readonly string[];
  scope: LocationScope;
}

export interface SchemeActor extends SchemeViewer {
  audit: AuditContext;
}

export async function schemesOn(): Promise<boolean> {
  return tenantHasFeature(SCHEMES_FEATURE);
}

export async function assertSchemesOn(): Promise<void> {
  if (!(await schemesOn())) throw new ValidationError(SCHEMES_OFF_MESSAGE);
}

export function assertSchemePermission(viewer: Pick<SchemeViewer, "permissions">, permission: string, doing: string): void {
  if (!hasPermission(viewer.permissions, permission)) throw new AuthorizationError(`You cannot ${doing}`);
}
