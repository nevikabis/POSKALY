import "server-only";

import { suppliers, type PartyAddress } from "@/lib/pg/schema";

/**
 * A supplier as the services read one: the `suppliers` row in the shape a
 * lean MongoDB read gave the document (models/supplier.model.ts), the payable
 * under `balances` again, a field never set (NULL here) left out except
 * `createdBy`, which the schema defaulted to null.
 */
export interface SupplierRecord {
  _id: string;
  name: string;
  code?: string;
  contactName?: string;
  phone?: string;
  email?: string;
  website?: string;
  address?: PartyAddress;
  taxId?: string;
  /** G17, G16: a bill's reverse charge, and a payment's withholding rate, they start with. */
  reverseCharge: boolean;
  withholdingRateId: string | null;
  paymentTermsDays: number;
  balances: { payable: number };
  tags: string[];
  isActive: boolean;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type SupplierTableRow = typeof suppliers.$inferSelect;

export function supplierRecordOf(row: SupplierTableRow): SupplierRecord {
  return {
    _id: row._id,
    name: row.name,
    ...(row.code !== null ? { code: row.code } : {}),
    ...(row.contactName !== null ? { contactName: row.contactName } : {}),
    ...(row.phone !== null ? { phone: row.phone } : {}),
    ...(row.email !== null ? { email: row.email } : {}),
    ...(row.website !== null ? { website: row.website } : {}),
    ...(row.address !== null ? { address: row.address } : {}),
    ...(row.taxId !== null ? { taxId: row.taxId } : {}),
    reverseCharge: row.reverseCharge === true,
    withholdingRateId: row.withholdingRateId ?? null,
    paymentTermsDays: Number(row.paymentTermsDays),
    balances: { payable: Number(row.balancePayable) },
    tags: row.tags ?? [],
    isActive: row.isActive,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
