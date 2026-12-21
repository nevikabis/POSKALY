import type { CustomerSaleView } from "@/lib/customers/customer-types";
import type { POSCustomer } from "@/lib/pos/pos-types";

/**
 * M3's sale view (`/api/customers/search`, the counter's quick add) → the
 * till's customer. Their group's pricing travels with them, and their badges
 * (CRM P6): the tier while loyalty is on, and the group's colour. Client-safe.
 */
export function toTillCustomer(row: {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  taxId?: string;
  taxExempt?: boolean;
  taxExemptUntil?: string | null;
  groupId?: string | null;
  groupName?: string | null;
  groupDiscountPercent?: number;
  groupColour?: CustomerSaleView["groupColour"];
  tier?: CustomerSaleView["tier"];
  pointsExpireAt?: string;
  creditLimit?: number;
  balances?: { due?: number; storeCredit?: number; loyaltyPoints?: number };
}): POSCustomer {
  return {
    _id: row.id,
    name: row.name,
    ...(row.phone ? { phone: row.phone } : {}),
    ...(row.email ? { email: row.email } : {}),
    ...(row.taxId ? { taxId: row.taxId } : {}),
    taxExempt: row.taxExempt,
    ...(row.taxExemptUntil ? { taxExemptUntil: row.taxExemptUntil } : {}),
    ...(row.groupId
      ? {
          groupId: row.groupId,
          groupName: row.groupName ?? null,
          groupDiscountPercent: row.groupDiscountPercent ?? 0,
          ...(row.groupColour ? { groupColour: row.groupColour } : {}),
        }
      : {}),
    ...(row.tier ? { tier: row.tier } : {}),
    ...(row.pointsExpireAt ? { pointsExpireAt: row.pointsExpireAt } : {}),
    creditLimit: row.creditLimit,
    due: row.balances?.due,
    storeCredit: row.balances?.storeCredit,
    loyaltyPoints: row.balances?.loyaltyPoints,
  };
}
