import "server-only";

import { customers, type CustomerProfileColumn, type CustomerSource, type PartyAddress } from "@/lib/pg/schema";
import type { CustomerBirthday } from "@/lib/customers/customer-marketing-fields";
import type { ConsentState } from "@/lib/marketing/marketing-values";

/**
 * A customer as the services read one: the `customers` row in the shape a
 * lean MongoDB read gave the document (models/customer.model.ts), so the
 * screens, the till and the activity log see what they saw before. The
 * balances sit together again under `balances`; a field never set (NULL
 * here) is left out, except the three the schema defaulted to null.
 *
 * The search keys are not part of it: they are rows of their own
 * (lib/parties/party-store.ts).
 */
export interface CustomerRecord {
  _id: string;
  name: string;
  phone?: string;
  email?: string;
  company?: string;
  taxId?: string;
  address?: PartyAddress;
  groupId: string | null;
  taxExempt: boolean;
  /** G19: their exemption certificate's number. */
  taxExemptReference?: string;
  /** G7: the last business day the exemption holds. */
  taxExemptUntil?: string;
  creditLimit: number;
  paymentTermsDays: number;
  balances: { due: number; storeCredit: number; loyaltyPoints: number };
  /** CRM P9: the points earned and kept in all (a cache of the loyalty rows); the tier comes from it. */
  loyaltyLifetimePoints: number;
  /** CRM 2 P30: their last earn or redeem of points, which points expiry counts from. */
  loyaltyLastActivityAt?: Date | null;
  tags: string[];
  isActive: boolean;
  source: CustomerSource;
  createdBy: string | null;
  createdLocationId: string | null;
  clientRequestId?: string;
  /** Marketing consent per channel (docs/CRM_PLAN.md P2); written only by `setMarketingConsent`. */
  smsConsent: ConsentState;
  smsConsentAt: Date | null;
  emailConsent: ConsentState;
  emailConsentAt: Date | null;
  /** P5: null when none was given. */
  birthday: CustomerBirthday | null;
  /** P5: the locale their messages go out in; null: the business's default. */
  language: string | null;
  /** CRM 2 P25: no automatic due reminder goes to them. */
  dueRemindersOff: boolean;
  /** The salon client card; null: nothing said (lib/customers/salon-profile.ts). */
  profile?: CustomerProfileColumn | null;
  createdAt: Date;
  updatedAt: Date;
}

export type CustomerTableRow = typeof customers.$inferSelect;

/** The row as the record. */
export function customerRecordOf(row: CustomerTableRow): CustomerRecord {
  return {
    _id: row._id,
    name: row.name,
    ...(row.phone !== null ? { phone: row.phone } : {}),
    ...(row.email !== null ? { email: row.email } : {}),
    ...(row.company !== null ? { company: row.company } : {}),
    ...(row.taxId !== null ? { taxId: row.taxId } : {}),
    ...(row.address !== null ? { address: row.address } : {}),
    groupId: row.groupId,
    taxExempt: row.taxExempt,
    ...(row.taxExemptReference !== null ? { taxExemptReference: row.taxExemptReference } : {}),
    ...(row.taxExemptUntil !== null ? { taxExemptUntil: String(row.taxExemptUntil) } : {}),
    creditLimit: Number(row.creditLimit),
    paymentTermsDays: Number(row.paymentTermsDays),
    balances: {
      due: Number(row.balanceDue),
      storeCredit: Number(row.balanceStoreCredit),
      loyaltyPoints: Number(row.balanceLoyaltyPoints),
    },
    loyaltyLifetimePoints: Number(row.loyaltyLifetimePoints ?? 0),
    loyaltyLastActivityAt: row.loyaltyLastActivityAt ?? null,
    tags: row.tags ?? [],
    isActive: row.isActive,
    source: row.source,
    createdBy: row.createdBy,
    createdLocationId: row.createdLocationId,
    ...(row.clientRequestId !== null ? { clientRequestId: row.clientRequestId } : {}),
    smsConsent: row.smsConsent,
    smsConsentAt: row.smsConsentAt,
    emailConsent: row.emailConsent,
    emailConsentAt: row.emailConsentAt,
    birthday:
      row.birthdayMonth !== null && row.birthdayDay !== null
        ? { month: row.birthdayMonth, day: row.birthdayDay, ...(row.birthYear !== null ? { year: row.birthYear } : {}) }
        : null,
    language: row.language,
    profile: row.profile ?? null,
    dueRemindersOff: row.dueRemindersOff,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
