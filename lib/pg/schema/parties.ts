import { sql, type SQL } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import {
  BADGE_COLOURS,
  CONSENT_CHANNELS,
  CONSENT_SOURCES,
  CONSENT_STATES,
  type BadgeColour,
  type ConsentChannel,
  type ConsentSource,
  type ConsentState,
} from "../../marketing/marketing-values";
import { at, idPk, idRef, money, rate, table, timestamps } from "../columns";
import { locations } from "./catalog";
import { users } from "./identity";
import { saleReturns, sales } from "./sales";

/**
 * The parties domain: the people the business sells to and buys from, their
 * signed notes, and the store credit a customer holds.
 *
 * Mongo model → table:
 * - CustomerGroup (models/customer-group.model.ts) → `customer_groups`.
 * - Customer (models/customer.model.ts) → `customers`, plus
 *   `customer_search_keys`.
 * - CustomerNote (models/customer-note.model.ts, built by models/note-schema.ts)
 *   → `customer_notes`.
 * - Supplier (models/supplier.model.ts) → `suppliers`, plus
 *   `supplier_search_keys`.
 * - SupplierNote (models/supplier-note.model.ts, models/note-schema.ts) →
 *   `supplier_notes`.
 * - StoreCreditAccount (models/store-credit.model.ts) → `store_credit_accounts`.
 * - StoreCreditTransaction (models/store-credit.model.ts) →
 *   `store_credit_transactions`.
 *
 * Embedded documents and arrays:
 * - `address` (models/party-address.ts, on Customer and Supplier) → JSONB
 *   `address`. Only read with its record and printed on invoices, statements
 *   and exports; no query filters on a part of it.
 * - Customer `balances` {due, storeCredit, loyaltyPoints} and Supplier
 *   `balances` {payable} → plain columns (`balance_due`,
 *   `balance_store_credit`, `balance_loyalty_points`, `balance_payable`):
 *   moved by conditional increments (the credit check), sorted and filtered
 *   on ("the ones who owe").
 * - `nameKeys` and `phoneKeys` (Customer, Supplier) → child tables
 *   `customer_search_keys` and `supplier_search_keys`, one row per key. The
 *   counter search is a prefix search on an index, never a scan
 *   (lib/parties/search-keys.ts); PostgreSQL cannot index a prefix of an
 *   array element, so each key is a row with a `text_pattern_ops` index
 *   (`key LIKE 'rah%'` and `key = ANY(…)` both use it).
 * - `tags` (Customer, Supplier) → `text[]`; a customer's tags have a GIN
 *   index, as Mongo's multikey index (`tags @> ARRAY[…]`).
 * - StoreCreditTransaction `lots` [{lotId, amount}] → JSONB `lots`. Only read
 *   with its own row, to give a spend back to the lots it took from
 *   (lib/store-credit); nothing filters on it.
 *
 * What moves to the services (Wave 4), since the database does not do it:
 * - Mongoose setters and validators: trim, lowercase (email), uppercase
 *   (supplier code, currency, country), maxlength, the phone and country
 *   patterns, and the error messages they gave.
 * - The `pre("validate")` hooks: the name and phone search keys
 *   (`nameSearchKeys`, `phoneSearchKeys`) and the group's folded `name_key`,
 *   written in the same transaction as the record.
 * - The search key rows (approved by the owner, 2026-10-24). Mongo's hook
 *   built them on every create and save; the services also set them by hand.
 *   Every place that has to write a party's key rows: lib/customers/customers.ts
 *   (create, the till's quick create, update), lib/customers/customer-import.ts,
 *   lib/customers/customer-merge.ts (the dropped customer's phone keys go,
 *   the kept one's are filled), lib/suppliers/suppliers.ts (create, update),
 *   and the seeds (lib/install/demo, scripts/perf-seed.mjs). Readers:
 *   lib/parties/search-keys.ts `partySearchFilter` (customer and supplier
 *   search, app/api/reports/parties), lib/customers/customer-same-name.ts
 *   (name key equality) and lib/sales/sale-read.ts (phone keys any-of).
 *
 * What the database checks itself (CHECK constraints): every enum, and every
 * Mongo `min`/`max` on money, terms and the group discount, the store credit
 * lots above all (a lot never goes below nothing).
 *
 * Wired by T3.7:
 * - Foreign keys to other domains' tables (who created a record, a note's
 *   author, where a customer was first added, a store credit row's sale and
 *   return), all NO ACTION: the user and branch ones match what
 *   lib/access/staff-records.ts and lib/locations/references.ts refuse today
 *   (every Mongo path with that `ref`); sales and returns are never deleted.
 *   `store_credit_transactions.location_id` has none on purpose: it never
 *   blocks a branch's deletion (the Mongo field had no ref).
 *   `store_credit_transactions.created_by` is a user id or "system", so it
 *   has none either.
 * - `customer_notes` and `supplier_notes` are append-only: a trigger refuses
 *   every UPDATE and DELETE (lib/pg/migrations, the append-only migration),
 *   as models/note-schema.ts refused them. One UPDATE still passes on
 *   `customer_notes`: one that changes `customer_id` and nothing else, which
 *   is what a customer merge does (lib/customers/customer-merge.ts moves the
 *   dropped customer's notes, below the Mongo hooks, to the kept one). The
 *   same exception is on the merge's other append-only rows: loyalty and
 *   gift card transactions, and journal lines' `party_id`.
 * - Relations to other domains' tables are in ../relations/parties.ts.
 *
 * Added by the CRM / marketing plan (docs/CRM_PLAN.md §4.1, migration `crm`):
 * - On `customers`: the SMS and email marketing consent (P2), the birthday
 *   (P5: month and day together, the year optional), the language messages
 *   go out in, and `loyalty_lifetime_points`, a cache of the points earned
 *   and kept that the tiers count (P9; lib/loyalty `lifetimePoints()` is its
 *   truth). The tier itself is never stored.
 * - On `customer_groups`: the badge `colour` (P8).
 * - `customer_consent_events`: every consent change, written only by
 *   lib/customers/marketing-consent.ts `setMarketingConsent`. Append-only
 *   (the `crm` migration's trigger), with the merge's exception for
 *   `customer_id`, as `customer_notes`.
 * - `customer_branch_stats`: a cache of each customer's sales at each branch
 *   (P10), rebuilt from the sales and returns, never added to. Both its keys
 *   delete it with the customer or the branch: it is their own part, so it
 *   never blocks a deletion and a merge leaves it to be rebuilt.
 *
 * Added by CRM 2 (docs/CRM_PLAN.md §13.5, migration `crm2`), on `customers`:
 * `due_reminders_off` (P25), `loyalty_last_activity_at` (P30; backfilled
 * from their last earn or redeem row), `portal_token_version` (P45) and
 * `feedback_opt_out` (P46).
 */

// ---------------------------------------------------------------------------
// Values the enum columns take
// ---------------------------------------------------------------------------

/** Where a customer was first added. */
export const CUSTOMER_SOURCES = ["pos", "backoffice", "import"] as const;
export type CustomerSource = (typeof CUSTOMER_SOURCES)[number];

/** Which list a search key belongs to: Mongo's `nameKeys` or `phoneKeys`. */
export const PARTY_SEARCH_KEY_KINDS = ["name", "phone"] as const;
export type PartySearchKeyKind = (typeof PARTY_SEARCH_KEY_KINDS)[number];

/** issue: a lot given; redeem: spent or held; expire: a lot's rest gone. */
export const STORE_CREDIT_TRANSACTION_TYPES = ["issue", "redeem", "expire"] as const;
export type StoreCreditTransactionType = (typeof STORE_CREDIT_TRANSACTION_TYPES)[number];

/** Why credit was given, or where it went. */
export const STORE_CREDIT_SOURCES = [
  /** Goods returned and refunded to store credit. */
  "return_refund",
  /** Credit that paid for a sale, given back when the sale was voided or refunded. */
  "sale_reversal",
  /** Given by the business with no refund behind it. */
  "goodwill",
  /** Credit held before the business moved to this system (opening balances). */
  "opening_balance",
  /** Spent on a sale. */
  "sale",
  /** Taken off by hand: credit given by mistake. */
  "adjustment",
  /** Expired. */
  "expiry",
  /** A gift card voided by hand, its balance moved to the buyer's credit. */
  "gift_card_transfer",
  /** Exchange credit no sale spent, turned into store credit by hand. */
  "exchange_credit",
] as const;
export type StoreCreditSource = (typeof STORE_CREDIT_SOURCES)[number];

/** A spend's state while its sale is rung up, and after. */
export const STORE_CREDIT_REDEEM_STATUSES = ["held", "spent", "released"] as const;
export type StoreCreditRedeemStatus = (typeof STORE_CREDIT_REDEEM_STATUSES)[number];

// ---------------------------------------------------------------------------
// JSONB shapes
// ---------------------------------------------------------------------------

/**
 * A customer's or a supplier's postal address (models/party-address.ts): one
 * per record. `country` is the ISO-2 code.
 */
export interface PartyAddress {
  street?: string;
  apartment?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
}

/** What a spend or an expiry took from one lot (a `store_credit_transactions` issue row). */
export interface StoreCreditLotTake {
  lotId: string;
  amount: number;
}

/** `column IN ('a', 'b')` for a CHECK constraint, from one of the lists above. */
function oneOf(column: AnyPgColumn, values: readonly string[]): SQL {
  return sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;
}

// ---------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------

/**
 * A group of customers (Wholesale, Staff, VIP): a label for the list and the
 * reports, and what its customers pay (`discount_percent` off the catalogue
 * where a product sets no group price).
 */
export const customerGroups = table(
  "customer_groups",
  {
    _id: idPk(),
    name: text().notNull(),
    /** The name trimmed and folded to lowercase: "VIP" and "vip" are one group. */
    nameKey: text().notNull(),
    description: text(),
    /** % off, 0–100, at most 2 decimals; 0: none. */
    discountPercent: rate().notNull().default(0),
    /** The badge's colour, one of the fixed list (P8); none: grey. */
    colour: text().$type<BadgeColour>(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("customer_groups_name_key_key").on(t.nameKey),
    check("customer_groups_discount_percent_check", sql`${t.discountPercent} >= 0 and ${t.discountPercent} <= 100`),
    check("customer_groups_colour_check", oneOf(t.colour, BADGE_COLOURS)),
  ],
);

/**
 * A customer: a record the business keeps, never a login. A walk-in sale has
 * no customer at all. One list for the whole business: `created_location_id`
 * only records where they were first added.
 *
 * The balances are caches; the reconcile rebuilds them from their truth
 * (sales' dues and receipts, the live store credit lots, the loyalty rows).
 */
/** `customers.profile`, the salon client card; every key optional (lib/customers/salon-profile.ts). */
export interface CustomerProfileColumn {
  allergies?: string | null;
  hairType?: string | null;
  skinType?: string | null;
  /** An employee (hr.employees), the stylist the client asks for. */
  preferredStaffId?: string | null;
  serviceNotes?: string | null;
  /**
   * Clinic port C (posmic CLN-C, D-943): a clinic's patient card, in the same jsonb (no column; lib/customers/patient-profile.ts).
   * The day of birth (`YYYY-MM-DD`, or the year alone `YYYY` when only the age was told), sex, blood group, long-term conditions
   * and an emergency contact. Allergies are the salon card's own key: one list of what the person reacts to.
   */
  dateOfBirth?: string | null;
  sex?: string | null;
  bloodGroup?: string | null;
  conditions?: string | null;
  emergencyName?: string | null;
  emergencyPhone?: string | null;
}

export const customers = table(
  "customers",
  {
    _id: idPk(),
    name: text().notNull(),
    /** E.164; unique when present. */
    phone: text(),
    /** Lowercase; unique when present. */
    email: text(),
    company: text(),
    taxId: text(),
    address: jsonb().$type<PartyAddress>(),
    groupId: idRef().references(() => customerGroups._id, { name: "customers_group_id_fkey" }),
    /** BT port wave 2 (posmic W3-T9): the staff member who looks after the customer; a sales order starts with them. */
    accountRepId: idRef(),
    taxExempt: boolean().notNull().default(false),
    /** Their exemption certificate's number (G19); printed with the exemption. */
    taxExemptReference: text(),
    /** The last business day the exemption holds (G7, "YYYY-MM-DD"); null: no end. */
    taxExemptUntil: date(),
    /** The most they may owe on credit sales; 0: no credit sales. */
    creditLimit: money().notNull().default(0),
    /** BT port wave 1 (shared `tradetype`): the customer's trade type key ("dealer", "contractor"); null: none. */
    tradeType: text(),
    /** A sale on account falls due this many days after it; 0: at once. */
    paymentTermsDays: integer().notNull().default(0),
    /** Mongo `balances.due`: owed on credit sales, less what they paid back. */
    balanceDue: money().notNull().default(0),
    /** Mongo `balances.storeCredit`: what their live store credit lots hold. */
    balanceStoreCredit: money().notNull().default(0),
    /** Mongo `balances.loyaltyPoints`: a sum of the loyalty rows' whole points (bigint, as theirs). */
    balanceLoyaltyPoints: bigint({ mode: "number" }).notNull().default(0),
    tags: text().array().notNull().default(sql`'{}'::text[]`),
    /** An archived customer keeps their history and is left out of the till's search. */
    isActive: boolean().notNull().default(true),
    source: text({ enum: CUSTOMER_SOURCES }).notNull().default("backoffice"),
    createdBy: idRef().references((): AnyPgColumn => users.id, { name: "customers_created_by_fkey" }),
    /** The branch they were first added at; set once, never edited. */
    createdLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "customers_created_location_id_fkey" }),
    /** The id an offline till gave the customer it created, so its replay finds them. */
    clientRequestId: text(),
    /** May offers go to them by SMS (P2); written only by `setMarketingConsent`. */
    smsConsent: text().$type<ConsentState>().notNull().default("not_asked"),
    /** When `sms_consent` last changed; null: never. */
    smsConsentAt: at(),
    /** May offers go to them by email (P2); written only by `setMarketingConsent`. */
    emailConsent: text().$type<ConsentState>().notNull().default("not_asked"),
    emailConsentAt: at(),
    /** Their birthday (P5): month and day together or neither, the year only with them. */
    birthdayMonth: integer(),
    birthdayDay: integer(),
    birthYear: integer(),
    /** The locale their messages go out in; null: the business's default language. */
    language: text(),
    /** The salon client card (allergies, hair and skin type, the preferred stylist, service notes); null: nothing said. */
    profile: jsonb().$type<CustomerProfileColumn>(),
    /**
     * Points earned and kept (earn rows less the reversals of earn rows): what
     * the tiers count. A cache moved with the points cache (P9); lib/loyalty
     * `lifetimePoints()` is its truth and the reconcile rebuilds it.
     */
    loyaltyLifetimePoints: bigint({ mode: "number" }).notNull().default(0),
    /** CRM 2 P25: no due reminder goes to them (a relative, a trusted wholesaler); set with a note, in the activity log. */
    dueRemindersOff: boolean().notNull().default(false),
    /**
     * CRM 2 P30: their last earn or redeem of points, which the points' expiry
     * counts from. Points given or taken off by hand leave it as it was.
     */
    loyaltyLastActivityAt: at(),
    /** CRM 2 P45: raised to make every link to their own page they were sent stop working. */
    portalTokenVersion: integer().notNull().default(0),
    /** CRM 2 P46: "don't ask me again" on the feedback page. */
    feedbackOptOut: boolean().notNull().default(false),
    /** BT port wave 3 (posmic B2B): a person, or a company with contacts who may sign in to the B2B portal. */
    accountType: text().$type<"person" | "company">().notNull().default("person"),
    ...timestamps(),
  },
  (t) => [
    // One customer per phone number and per email; rows without one stay out.
    uniqueIndex("customers_phone_key").on(t.phone).where(sql`${t.phone} is not null`),
    // text_pattern_ops: the search's email prefix (`email LIKE 'ab%'`) uses it too.
    uniqueIndex("customers_email_key")
      .on(t.email.op("text_pattern_ops"))
      .where(sql`${t.email} is not null`),
    uniqueIndex("customers_client_request_id_key")
      .on(t.clientRequestId)
      .where(sql`${t.clientRequestId} is not null`),
    // The list: newest first, by group, by branch, by tag, the ones who owe.
    // Every descending column is NULLS FIRST, PostgreSQL's own order for
    // DESC, so a plain `ORDER BY … DESC` reads the index as it stands
    // (Drizzle's bare `.desc()` writes NULLS LAST, and the query then sorts).
    index("customers_created_at_id_idx").on(t.createdAt.desc().nullsFirst(), t._id.desc().nullsFirst()),
    index("customers_group_id_created_at_idx").on(t.groupId, t.createdAt.desc().nullsFirst()),
    index("customers_created_location_id_created_at_idx").on(t.createdLocationId, t.createdAt.desc().nullsFirst()),
    index("customers_tags_idx").using("gin", t.tags),
    index("customers_balance_due_idx").on(t.balanceDue.desc().nullsFirst()),
    check("customers_profile_check", sql`${t.profile} is null or jsonb_typeof(${t.profile}) = 'object'`),
    check("customers_credit_limit_check", sql`${t.creditLimit} >= 0`),
    check("customers_payment_terms_days_check", sql`${t.paymentTermsDays} >= 0`),
    check("customers_balance_store_credit_check", sql`${t.balanceStoreCredit} >= 0`),
    check("customers_source_check", oneOf(t.source, CUSTOMER_SOURCES)),
    check("customers_account_type_check", oneOf(t.accountType, ["person", "company"])),
    index("customers_company_idx").on(t.name).where(sql`${t.accountType} = 'company'`),
    // CRM: a tier is a range of lifetime points (P9); this month's birthdays (Phase 4B).
    index("customers_loyalty_lifetime_points_idx").on(t.loyaltyLifetimePoints),
    index("customers_birthday_idx").on(t.birthdayMonth, t.birthdayDay).where(sql`${t.birthdayMonth} is not null`),
    check("customers_sms_consent_check", oneOf(t.smsConsent, CONSENT_STATES)),
    check("customers_email_consent_check", oneOf(t.emailConsent, CONSENT_STATES)),
    check(
      "customers_birthday_check",
      sql`(${t.birthdayMonth} is null) = (${t.birthdayDay} is null)
        and (${t.birthYear} is null or ${t.birthdayMonth} is not null)
        and (${t.birthdayMonth} is null or ${t.birthdayMonth} between 1 and 12)
        and (${t.birthdayDay} is null or ${t.birthdayDay} between 1 and case when ${t.birthdayMonth} = 2 then 29 when ${t.birthdayMonth} in (4, 6, 9, 11) then 30 else 31 end)
        and (${t.birthYear} is null or ${t.birthYear} between 1900 and 2100)`,
    ),
    // CRM 2: the points expiry's nightly pick, among the customers who still hold points (P30).
    index("customers_loyalty_last_activity_at_idx").on(t.loyaltyLastActivityAt).where(sql`${t.balanceLoyaltyPoints} > 0`),
    check("customers_portal_token_version_check", sql`${t.portalTokenVersion} >= 0`),
  ],
);

/**
 * One change of a customer's marketing consent on one channel (P2): what it
 * was, what it became, where it came from, who made it and when. Written
 * only by `setMarketingConsent`, in the transaction that moves the
 * customer's own column; never edited or deleted (the `crm` migration's
 * trigger), but for a merge moving `customer_id`. Read newest first.
 */
export const customerConsentEvents = table(
  "customer_consent_events",
  {
    _id: idPk(),
    customerId: idRef()
      .notNull()
      .references(() => customers._id, { name: "customer_consent_events_customer_id_fkey" }),
    channel: text().$type<ConsentChannel>().notNull(),
    fromState: text().$type<ConsentState>().notNull(),
    toState: text().$type<ConsentState>().notNull(),
    source: text().$type<ConsentSource>().notNull(),
    /** Required to subscribe someone who unsubscribed (P3). */
    note: text(),
    /** Who made it; null: the system (a bounce, a carrier STOP, an unsubscribe link). */
    byUserId: idRef().references((): AnyPgColumn => users.id, { name: "customer_consent_events_by_user_id_fkey" }),
    at: at().notNull().defaultNow(),
  },
  (t) => [
    index("customer_consent_events_customer_id_at_id_idx").on(t.customerId, t.at.desc().nullsFirst(), t._id.desc().nullsFirst()),
    check("customer_consent_events_channel_check", oneOf(t.channel, CONSENT_CHANNELS)),
    check("customer_consent_events_from_state_check", oneOf(t.fromState, CONSENT_STATES)),
    check("customer_consent_events_to_state_check", oneOf(t.toState, CONSENT_STATES)),
    check("customer_consent_events_source_check", oneOf(t.source, CONSENT_SOURCES)),
  ],
);

/**
 * A customer's sales at one branch (P10): how many, what they came to, what
 * came back, the first and the last. Voided sales are left out; a return
 * counts at the branch that took it. A cache: the sale hooks rebuild a
 * customer's row at a branch from the sales and returns (never add to it),
 * and a reader sums the viewer's branches, as the Purchases tab does.
 */
export const customerBranchStats = table(
  "customer_branch_stats",
  {
    customerId: idRef()
      .notNull()
      .references(() => customers._id, { name: "customer_branch_stats_customer_id_fkey", onDelete: "cascade" }),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "customer_branch_stats_location_id_fkey", onDelete: "cascade" }),
    salesCount: integer().notNull().default(0),
    salesTotal: money().notNull().default(0),
    returnsTotal: money().notNull().default(0),
    firstSaleAt: at(),
    lastSaleAt: at(),
  },
  (t) => [
    primaryKey({ name: "customer_branch_stats_pkey", columns: [t.customerId, t.locationId] }),
    // The customer list sorted by when they last came, and by what they spent, at a branch.
    index("customer_branch_stats_location_id_last_sale_at_idx").on(t.locationId, t.lastSaleAt.desc().nullsFirst()),
    index("customer_branch_stats_location_id_sales_total_idx").on(t.locationId, t.salesTotal.desc().nullsFirst()),
    check("customer_branch_stats_amounts_check", sql`${t.salesCount} >= 0 and ${t.salesTotal} >= 0 and ${t.returnsTotal} >= 0`),
  ],
);

/**
 * The keys the counter search finds a customer by (Mongo `nameKeys` and
 * `phoneKeys`, lib/parties/search-keys.ts): the folded whole name and its
 * later words, and the phone number in the ways a cashier starts typing it.
 * Rewritten with the name or the phone, in the same transaction.
 */
export const customerSearchKeys = table(
  "customer_search_keys",
  {
    customerId: idRef()
      .notNull()
      .references(() => customers._id, { name: "customer_search_keys_customer_id_fkey", onDelete: "cascade" }),
    kind: text({ enum: PARTY_SEARCH_KEY_KINDS }).notNull(),
    key: text().notNull(),
  },
  (t) => [
    primaryKey({ name: "customer_search_keys_pkey", columns: [t.customerId, t.kind, t.key] }),
    index("customer_search_keys_kind_key_idx").on(t.kind, t.key.op("text_pattern_ops")),
    check("customer_search_keys_kind_check", oneOf(t.kind, PARTY_SEARCH_KEY_KINDS)),
  ],
);

/**
 * A signed note about a customer: written once, never edited or deleted
 * (T3.7's trigger; see the note at the top for the merge). Read newest first.
 */
export const customerNotes = table(
  "customer_notes",
  {
    _id: idPk(),
    customerId: idRef()
      .notNull()
      .references(() => customers._id, { name: "customer_notes_customer_id_fkey" }),
    body: text().notNull(),
    authorId: idRef().notNull().references((): AnyPgColumn => users.id, { name: "customer_notes_author_id_fkey" }),
    /** The author's name when they signed it. */
    authorName: text().notNull(),
    /** The `Idempotency-Key` it was sent with: retries write one note. */
    clientKey: text(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("customer_notes_customer_id_created_at_id_idx").on(
      t.customerId,
      t.createdAt.desc().nullsFirst(),
      t._id.desc().nullsFirst(),
    ),
    uniqueIndex("customer_notes_author_id_client_key_key")
      .on(t.authorId, t.clientKey)
      .where(sql`${t.clientKey} is not null`),
  ],
);

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------

/**
 * A supplier: who the business buys from. `balance_payable` is a cache of
 * what the business owes them (bills less payments and returns), rebuilt by
 * the reconcile.
 */
export const suppliers = table(
  "suppliers",
  {
    _id: idPk(),
    name: text().notNull(),
    /** A short code for purchase documents (uppercase letters, digits, dashes); unique when set. */
    code: text(),
    /** BT port wave 2 (posmic CG3 W2-T4): days from order to delivery when a catalogue item has none of its own; null: unknown. */
    leadDays: integer(),
    contactName: text(),
    /** E.164 when it parsed; never unique (a switchboard serves many). */
    phone: text(),
    email: text(),
    website: text(),
    address: jsonb().$type<PartyAddress>(),
    taxId: text(),
    /** A new bill from them starts as reverse charge (G17): the business accounts for the tax. */
    reverseCharge: boolean().notNull().default(false),
    /** The withholding rate a payment to them starts with (G16); none: nothing held back. No FK: checked on use. */
    withholdingRateId: idRef(),
    /** Days after a bill's date it falls due; 0: on receipt. */
    paymentTermsDays: integer().notNull().default(0),
    /** Mongo `balances.payable`: bills not yet paid, less returns. */
    balancePayable: money().notNull().default(0),
    tags: text().array().notNull().default(sql`'{}'::text[]`),
    /** An archived supplier keeps their history and is not offered on new purchases. */
    isActive: boolean().notNull().default(true),
    createdBy: idRef().references((): AnyPgColumn => users.id, { name: "suppliers_created_by_fkey" }),
    ...timestamps(),
  },
  (t) => [
    // Mongo: unique where `code` is a non-empty string.
    uniqueIndex("suppliers_code_key")
      .on(t.code)
      .where(sql`${t.code} is not null and ${t.code} <> ''`),
    // text_pattern_ops: the search's email prefix uses it too.
    index("suppliers_email_idx").on(t.email.op("text_pattern_ops")),
    index("suppliers_is_active_created_at_id_idx").on(
      t.isActive,
      t.createdAt.desc().nullsFirst(),
      t._id.desc().nullsFirst(),
    ),
    index("suppliers_balance_payable_idx").on(t.balancePayable.desc().nullsFirst()),
    check("suppliers_payment_terms_days_check", sql`${t.paymentTermsDays} >= 0`),
  ],
);

/** A supplier's search keys, as `customer_search_keys`. */
export const supplierSearchKeys = table(
  "supplier_search_keys",
  {
    supplierId: idRef()
      .notNull()
      .references(() => suppliers._id, { name: "supplier_search_keys_supplier_id_fkey", onDelete: "cascade" }),
    kind: text({ enum: PARTY_SEARCH_KEY_KINDS }).notNull(),
    key: text().notNull(),
  },
  (t) => [
    primaryKey({ name: "supplier_search_keys_pkey", columns: [t.supplierId, t.kind, t.key] }),
    index("supplier_search_keys_kind_key_idx").on(t.kind, t.key.op("text_pattern_ops")),
    check("supplier_search_keys_kind_check", oneOf(t.kind, PARTY_SEARCH_KEY_KINDS)),
  ],
);

/** A signed note about a supplier: written once, never edited or deleted (T3.7's trigger). */
export const supplierNotes = table(
  "supplier_notes",
  {
    _id: idPk(),
    supplierId: idRef()
      .notNull()
      .references(() => suppliers._id, { name: "supplier_notes_supplier_id_fkey" }),
    body: text().notNull(),
    authorId: idRef().notNull().references((): AnyPgColumn => users.id, { name: "supplier_notes_author_id_fkey" }),
    authorName: text().notNull(),
    clientKey: text(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("supplier_notes_supplier_id_created_at_id_idx").on(
      t.supplierId,
      t.createdAt.desc().nullsFirst(),
      t._id.desc().nullsFirst(),
    ),
    uniqueIndex("supplier_notes_author_id_client_key_key")
      .on(t.authorId, t.clientKey)
      .where(sql`${t.clientKey} is not null`),
  ],
);

// ---------------------------------------------------------------------------
// Store credit
// ---------------------------------------------------------------------------

/**
 * A customer's store credit in one currency. `balance` is a cache of what the
 * live lots hold; the lots (`store_credit_transactions` issue rows) are the
 * truth.
 */
export const storeCreditAccounts = table(
  "store_credit_accounts",
  {
    _id: idPk(),
    customerId: idRef()
      .notNull()
      .references(() => customers._id, { name: "store_credit_accounts_customer_id_fkey" }),
    /** ISO 4217, uppercase. */
    currency: text().notNull(),
    balance: money().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("store_credit_accounts_customer_id_currency_key").on(t.customerId, t.currency),
    check("store_credit_accounts_balance_check", sql`${t.balance} >= 0`),
  ],
);

/**
 * One store credit event. An issue row is a lot: `remaining` is what is left
 * of it, taken down only by a conditional decrement (`remaining >= take`), so
 * no lot goes below nothing and two tills cannot spend the same credit.
 */
export const storeCreditTransactions = table(
  "store_credit_transactions",
  {
    _id: idPk(),
    accountId: idRef()
      .notNull()
      .references(() => storeCreditAccounts._id, { name: "store_credit_transactions_account_id_fkey" }),
    customerId: idRef()
      .notNull()
      .references(() => customers._id, { name: "store_credit_transactions_customer_id_fkey" }),
    currency: text().notNull(),
    type: text({ enum: STORE_CREDIT_TRANSACTION_TYPES }).notNull(),
    /** Always positive; `type` says which way it moved. */
    amount: money().notNull(),
    /** A lot's rest (issue only). */
    remaining: money(),
    /** When a lot's rest expires (issue only); null: never. */
    expiresAt: at(),
    /** The lots a spend or an expiry took from. */
    lots: jsonb().$type<StoreCreditLotTake[]>(),
    /** A spend's state (redeem only). */
    status: text({ enum: STORE_CREDIT_REDEEM_STATUSES }),
    source: text({ enum: STORE_CREDIT_SOURCES }).notNull(),
    /** The sale it paid for, or whose reversal gave it back. */
    saleId: idRef().references((): AnyPgColumn => sales._id, { name: "store_credit_transactions_sale_id_fkey" }),
    /** The return refunded to it. */
    returnId: idRef().references((): AnyPgColumn => saleReturns._id, { name: "store_credit_transactions_return_id_fkey" }),
    /** The branch it happened at; no FK on purpose, see the note at the top. */
    locationId: idRef(),
    /** How long a hold stands with no sale settling it. */
    heldUntil: at(),
    note: text(),
    /** A user id, or "system" for the expiry sweep; no FK. */
    createdBy: text(),
    createdByName: text(),
    /** One write per event, whatever retries it. */
    idempotencyKey: text().notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("store_credit_transactions_idempotency_key_key").on(t.idempotencyKey),
    // The lots a spend takes from, soonest to expire first.
    index("store_credit_transactions_live_lots_idx").on(t.customerId, t.currency, t.type, t.remaining, t.expiresAt),
    // A customer's history, newest first.
    index("store_credit_transactions_customer_id_created_at_id_idx").on(
      t.customerId,
      t.createdAt.desc().nullsFirst(),
      t._id.desc().nullsFirst(),
    ),
    // Mongo's sparse index: only rows that name a sale.
    index("store_credit_transactions_sale_id_type_idx")
      .on(t.saleId, t.type)
      .where(sql`${t.saleId} is not null`),
    // Holds still open, for the sweep that gives back the ones no sale settled.
    index("store_credit_transactions_type_status_held_until_idx").on(t.type, t.status, t.heldUntil),
    // The expiry sweep.
    index("store_credit_transactions_type_expires_at_remaining_idx").on(t.type, t.expiresAt, t.remaining),
    // Not in Mongo: the foreign key's own index, for a merge that moves an account's rows and deletes it.
    index("store_credit_transactions_account_id_idx").on(t.accountId),
    check("store_credit_transactions_amount_check", sql`${t.amount} >= 0`),
    check("store_credit_transactions_remaining_check", sql`${t.remaining} >= 0`),
    check("store_credit_transactions_type_check", oneOf(t.type, STORE_CREDIT_TRANSACTION_TYPES)),
    check("store_credit_transactions_status_check", oneOf(t.status, STORE_CREDIT_REDEEM_STATUSES)),
    check("store_credit_transactions_source_check", oneOf(t.source, STORE_CREDIT_SOURCES)),
  ],
);
