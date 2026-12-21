import type { PartyAddress as IPartyAddress } from "@/lib/pg/schema/parties";

/** The shapes the supplier routes answer with. Types only, client-safe. */

/**
 * Who may see what the business owes its suppliers: the payable is the whole
 * business's, every branch's bills, so a branch's stock keeper who may see
 * suppliers does not see it unless their role holds this key.
 */
export const SUPPLIER_BALANCE_PERMISSION = "suppliers.view_balance";

export interface SupplierRow {
  id: string;
  name: string;
  code: string;
  contactName: string;
  phone: string;
  email: string;
  taxId: string;
  /** G17: a new bill from them starts as reverse charge. */
  reverseCharge: boolean;
  /** G16: the withholding rate a payment to them starts with; null: none. */
  withholdingRateId: string | null;
  paymentTermsDays: number;
  /**
   * What the business owes them (a cache; P1's bills less G2's payments are
   * the truth). Null for a viewer without `suppliers.view_balance`.
   */
  payable: number | null;
  tags: string[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SupplierDetail extends SupplierRow {
  website: string;
  address: IPartyAddress | null;
  createdByName: string | null;
}

/** What a purchase document needs of its supplier (P1's picker and documents). */
export interface SupplierPurchaseView {
  id: string;
  name: string;
  code: string;
  contactName: string;
  phone: string;
  email: string;
  taxId: string;
  /** G17: a new bill from them starts as reverse charge. */
  reverseCharge: boolean;
  /** G16: the withholding rate a payment to them starts with; null: none. */
  withholdingRateId: string | null;
  paymentTermsDays: number;
  address: IPartyAddress | null;
  payable: number;
  isActive: boolean;
}

export interface SupplierListCounts {
  all: number;
  active: number;
  archived: number;
  /** Null for a viewer without `suppliers.view_balance`: who is owed money is the balance too. */
  owed: number | null;
}
