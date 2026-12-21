import { hasPermission } from "@/lib/access/permissions";
import { scopeOf } from "@/lib/access/scope";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";
import { IDEMPOTENCY_KEY_HEADER } from "@/lib/api/idempotency";
import type { CustomerActor } from "@/lib/customers/customers";

/**
 * Who is acting on a customer or a supplier, from the signed-in session:
 * their id and name (notes are signed with it), whether they may set credit
 * terms, and the branches they work at (a new customer is recorded at one).
 * Routes build it; the services take it.
 */
export function customerActorOf(user: {
  id: string;
  name?: string | null;
  email?: string | null;
  permissions: readonly string[];
  isOwner: boolean;
  locationIds: readonly string[];
  registerIds: readonly string[];
}): CustomerActor {
  return {
    id: user.id,
    name: user.name?.trim() || user.email || "—",
    canManageCredit: hasPermission(user.permissions, "customers.manage_credit"),
    scope: scopeOf(user),
  };
}

/**
 * Whether someone may read every customer's dues at once: the customer list's
 * Owes column and Owing tab, the export's due column. The same readers as the
 * receivables aging (Q1's owner decision); taking a payment keeps one
 * customer's dues on their page, at the till and on the receipt form.
 */
export function customerDuesReadable(permissions: readonly string[]): boolean {
  return hasPermission(permissions, STATEMENT_PERMISSIONS.receivablesAging);
}

/** The request's Idempotency-Key, when it sent a usable one. */
export function idempotencyKeyOf(request: Request): string | null {
  const key = request.headers.get(IDEMPOTENCY_KEY_HEADER)?.trim();
  return key && /^[A-Za-z0-9_.:-]{8,200}$/.test(key) ? key : null;
}
