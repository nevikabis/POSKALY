/**
 * BT port wave 3: posmic's @posify/db/tenancy for one shop. Posify has no tenants: every row is the shop's, and the
 * "tenant id" that posmic folds into hashes and tokens is always 1.
 */
export function requireTenantId(): number {
  return 1;
}

export function currentTenantId(): number {
  return 1;
}
