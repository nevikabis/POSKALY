import type { TierView } from "@/lib/loyalty/tier-view";
import type { BadgeColour, ConsentState } from "@/lib/marketing/marketing-values";
import type { PartyAddress as IPartyAddress } from "@/lib/pg/schema/parties";

/**
 * The shapes the customer routes answer with, for the screens and for the
 * sessions that read customers (T1 at the till, L1, G2). Types only, so a
 * client component can import them.
 */

export interface CustomerBalancesView {
  /** Owed on credit sales (a cache; G2's reconcile is the truth). */
  due: number;
  /** Live store credit (a cache of the lots). */
  storeCredit: number;
  /** L1's points (a cache of the loyalty events). */
  loyaltyPoints: number;
}

/**
 * A row of the customer list. `due` is left out for someone who may not read
 * every customer's dues (Q1's owner decision: the finance readers',
 * `customerDuesReadable`); one customer's dues stay on their page.
 */
export interface CustomerRowBalances extends Omit<CustomerBalancesView, "due"> {
  due?: number;
}

export interface CustomerRow {
  id: string;
  name: string;
  phone: string;
  email: string;
  company: string;
  taxId: string;
  groupId: string | null;
  groupName: string | null;
  /** CRM P8: the group's badge colour (null: none, shown grey). */
  groupColour?: BadgeColour | null;
  /** CRM P7, P9: the loyalty tier their lifetime points reach, with its colour; null while loyalty is off. */
  tier?: TierView | null;
  /** CRM P9: the points earned and kept in all, what the tier comes from. */
  lifetimePoints?: number;
  taxExempt: boolean;
  /** G19: their exemption certificate's number ("" for none). */
  taxExemptReference: string;
  /** G7: the last business day the exemption holds; null: no end. */
  taxExemptUntil: string | null;
  creditLimit: number;
  /** Days a sale on account has before it falls due (0: at once). */
  paymentTermsDays: number;
  /** CRM 2 P25: ticked "no due reminders" (set with a note, in the activity log). */
  dueRemindersOff?: boolean;
  balances: CustomerRowBalances;
  tags: string[];
  isActive: boolean;
  source: "pos" | "backoffice" | "import";
  /** The branch the customer was first added at. */
  createdLocationId: string | null;
  createdLocationName: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * What a customer bought at the viewer's branches (CRM P10, P11), summed from
 * `customer_branch_stats`: voided sales left out. Only for a `sales.view` reader.
 */
export interface CustomerPurchaseFigures {
  count: number;
  spent: number;
  /** Their last sale there (ISO); null: none. */
  lastAt: string | null;
}

/**
 * A row of the customer list with its CRM columns (docs/CRM_PLAN.md §4.3,
 * P11): consent and the birthday for every reader; `purchases` only for
 * someone who may read sales.
 */
export interface CustomerListRow extends CustomerRow {
  smsConsent: ConsentState;
  emailConsent: ConsentState;
  birthdayMonth: number | null;
  birthdayDay: number | null;
  purchases?: CustomerPurchaseFigures;
}

export interface CustomerDetail extends Omit<CustomerRow, "balances"> {
  balances: CustomerBalancesView;
  address: IPartyAddress | null;
  createdByName: string | null;
  /** The salon client card (customers/salon-profile.ts); null: nothing said. Absent from an older answer. */
  profile?: CustomerProfileView | null;
}

/** The salon client card as stored, every key optional. */
export interface CustomerProfile {
  /** What the client reacts to (a dye, a product); the page's header shows "Allergy" while it is written. */
  allergies?: string | null;
  hairType?: string | null;
  skinType?: string | null;
  /** The stylist they ask for: an employee (the appointments' people). */
  preferredStaffId?: string | null;
  /** A formula, what they liked, what to avoid. */
  serviceNotes?: string | null;
  /** CLN-C (D-943): a clinic's patient card (customers/patient-profile.ts). `YYYY-MM-DD`, or `YYYY` when only the age was told. */
  dateOfBirth?: string | null;
  /** One of PATIENT_SEXES. */
  sex?: string | null;
  /** One of BLOOD_GROUPS. */
  bloodGroup?: string | null;
  /** Long-term conditions (diabetes, asthma); shown as a warning wherever a doctor works. */
  conditions?: string | null;
  emergencyName?: string | null;
  emergencyPhone?: string | null;
}

/** The card on the customer's answer: every key (null: not said) and the preferred stylist's name. */
export interface CustomerProfileView {
  allergies: string | null;
  hairType: string | null;
  skinType: string | null;
  preferredStaffId: string | null;
  preferredStaffName: string | null;
  serviceNotes: string | null;
  /** CLN-C (D-943): the patient card's keys (null: not said). */
  dateOfBirth: string | null;
  sex: string | null;
  bloodGroup: string | null;
  conditions: string | null;
  emergencyName: string | null;
  emergencyPhone: string | null;
}

/**
 * What the till and the sale services need of a customer (T1, L1, G2): enough
 * to attach them, print them, apply their tax exemption and check their
 * credit. Never more: the till's search answers this shape too.
 */
export interface CustomerSaleView {
  id: string;
  name: string;
  phone: string;
  email: string;
  company: string;
  taxId: string;
  groupId: string | null;
  /** The group's name, for the till's "Wholesale price" badge (null: no group). */
  groupName: string | null;
  /** The group's % off the catalogue price (0: none); see lib/customers/group-pricing.ts. */
  groupDiscountPercent: number;
  /** CRM P8: the group's badge colour (null: none, shown grey). */
  groupColour?: BadgeColour | null;
  /** CRM P6, P7: their loyalty tier for the till's badge; null while loyalty is off, absent where nobody shows it. */
  tier?: TierView | null;
  /** CRM 2 P33: when their points expire (an ISO instant), for the till's chip; absent while they never do. */
  pointsExpireAt?: string;
  taxExempt: boolean;
  /** G19: their exemption certificate's number ("" for none). */
  taxExemptReference: string;
  /** G7: the last business day the exemption holds; null: no end. */
  taxExemptUntil: string | null;
  creditLimit: number;
  /** Days a sale on account has before it falls due (0: at once): receivables age from then. */
  paymentTermsDays: number;
  balances: CustomerBalancesView;
  isActive: boolean;
}

export type CustomerStatusFilter = "all" | "active" | "archived" | "owing" | "credit";

export interface CustomerListCounts {
  all: number;
  active: number;
  archived: number;
  /** Left out with the dues (see `CustomerRowBalances`). */
  owing?: number;
  credit: number;
}

export interface CustomerGroupRow {
  id: string;
  name: string;
  description: string;
  /** % off the catalogue price for its customers where a product sets no group price (0: none). */
  discountPercent: number;
  /** Its badge's colour (docs/CRM_PLAN.md P8); null: grey. */
  colour: BadgeColour | null;
  customerCount: number;
  createdAt: string;
}

/** What the customer form and the list's filters offer (`GET /api/customers/form-options`). */
export interface CustomerFormOptions {
  groups: CustomerGroupRow[];
  /** Every branch by name: the list filters by any of them (customers belong to the business). */
  branches: Array<{ id: string; name: string; isActive: boolean }>;
  /** The branches the viewer may add a customer at. */
  myBranchIds: string[];
  /** Where a customer they add is recorded when they pick none. */
  defaultLocationId: string | null;
  /** The languages a customer's messages may go out in (docs/CRM_PLAN.md P5), the business's default first. */
  languages: string[];
  defaultLanguage: string;
}
