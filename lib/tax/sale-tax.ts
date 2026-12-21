import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import type { TaxExemptPermissionMode } from "@/lib/tax/tax-constants";

/**
 * Whether a sale is sold tax-free, and why — main-app's
 * `resolvePOSTaxExemption` (lib/pos/sale-tax.ts there), on permissions
 * instead of roles, plus the tax-exempt customer (PLAN §2.1).
 *
 * Two ways a sale goes tax-free:
 * - **The customer is tax-exempt** (`Customer.taxExempt`, M3): every sale to
 *   them, no permission needed — whoever flagged the customer already had it.
 *   Their certificate's number rides along (G19), and an exemption with a
 *   last day (G7) holds through that business day only.
 * - **The cashier asks** (the till's tax-exempt dialog, T1): a reason is
 *   required, because it is what an auditor reads, and only someone who may
 *   discount may do it — both take money off what the business collects.
 *   Settings → Tax may narrow both (G6): only `pos.tax_exempt` may, and only a
 *   listed reason is taken.
 *
 * The engine then charges nothing (lib/tax/document-tax.ts, `exempt`).
 */

/** What the till sends when the cashier sells tax-free. */
export interface SaleTaxExemptionInput {
  reason?: string | null;
  /** The customer's exemption certificate number, when they have one. */
  reference?: string | null;
}

export interface SaleTaxExemption {
  reason: string;
  reference?: string;
  source: "manual" | "customer";
}

/** The reason recorded for a sale to a tax-exempt customer. */
export const CUSTOMER_EXEMPTION_REASON = "Tax-exempt customer";

/** The permission that lets a seat sell tax-free on request (main-app: who may discount). */
export const TAX_EXEMPT_PERMISSION = "pos.discount";

/** G6: the permission of its own, asked for instead when Settings → Tax says so. */
export const TAX_EXEMPT_OWN_PERMISSION = "pos.tax_exempt";

/** The permission a seat needs to sell tax-free on request under `mode`. */
export function taxExemptPermission(mode: TaxExemptPermissionMode | null | undefined): string {
  return mode === "own" ? TAX_EXEMPT_OWN_PERMISSION : TAX_EXEMPT_PERMISSION;
}

/** The customer's exemption as it stands (G7): their flag, and their last day if any. */
export interface CustomerExemption {
  taxExempt?: boolean | null;
  taxExemptReference?: string | null;
  /** The last business day it holds ("YYYY-MM-DD"); none: no end. */
  taxExemptUntil?: string | null;
}

/** Whether the customer's exemption holds on business day `day` (G7). Client-safe. */
export function customerExemptionHolds(customer: CustomerExemption | null | undefined, day: string): boolean {
  if (customer?.taxExempt !== true) return false;
  const until = typeof customer.taxExemptUntil === "string" ? customer.taxExemptUntil.trim() : "";
  return !until || day <= until;
}

/** The customer's exemption that has ended by `day` (G7): flagged, with a last day already past. */
export function customerExemptionExpired(customer: CustomerExemption | null | undefined, day: string): boolean {
  return customer?.taxExempt === true && !customerExemptionHolds(customer, day);
}

export function resolveSaleTaxExemption(
  input: SaleTaxExemptionInput | null | undefined,
  context: {
    /** The operator's resolved permissions (the Owner holds every key). */
    permissions: readonly string[];
    customer?: CustomerExemption | null;
    /** The business day the sale is made on: an exemption past its last day no longer holds (G7). Absent: no end is checked. */
    day?: string;
    /** Override for a back-office channel. */
    permission?: string;
    /** G6: Settings → Tax's choices. */
    settings?: { exemptPermission?: TaxExemptPermissionMode; exemptReasonsOnly?: boolean; exemptReasons?: readonly string[] } | null;
  },
): SaleTaxExemption | null {
  const customerHolds = context.day ? customerExemptionHolds(context.customer, context.day) : context.customer?.taxExempt === true;
  if (customerHolds) {
    const reference = String(context.customer?.taxExemptReference ?? input?.reference ?? "")
      .trim()
      .slice(0, 120);
    return { reason: CUSTOMER_EXEMPTION_REASON, ...(reference ? { reference } : {}), source: "customer" };
  }
  if (!input) return null;
  const reason = String(input.reason ?? "").trim().slice(0, 200);
  if (!reason) throw new ValidationError("Say why this sale is tax-exempt");
  const listed = context.settings?.exemptReasons ?? [];
  if (context.settings?.exemptReasonsOnly && listed.length > 0 && !listed.some((entry) => entry.trim().toLowerCase() === reason.toLowerCase())) {
    throw new ValidationError("Choose one of the listed reasons for selling tax-free");
  }
  const permission = context.permission ?? taxExemptPermission(context.settings?.exemptPermission);
  if (!hasPermission(context.permissions, permission)) {
    throw new AuthorizationError(
      permission === TAX_EXEMPT_OWN_PERMISSION ? "This seat may not sell tax-free" : "Only a seat that may give discounts can sell tax-free",
    );
  }
  const reference = String(input.reference ?? "").trim().slice(0, 120);
  return { reason, ...(reference ? { reference } : {}), source: "manual" };
}
