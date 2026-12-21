import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, timestamps, table } from "../columns";
import { customers } from "./parties";

/**
 * CG3 W3-T10 (G6.4, G13.3, G2.3; COM-B1 to COM-B10): company accounts and the B2B portal.
 *
 * - A company account is a `customers` row whose `account_type` is `company` (a column on that table, see
 *   `docs/client-gap-3/joins/W3-T10.md`). What only a company has sits in `customer_company_profiles` (one row a
 *   customer): legal name, registration number, the company's default "orders need approval over" and its delivery
 *   addresses. The TIN is the customer's existing `tax_id`.
 * - `customer_contacts`: the people the business deals with at the company. Names are never erased: a contact is
 *   turned off (`is_active`), not deleted.
 * - `portal_users`: a contact who may sign in to the B2B portal, with a role (buyer, approver, viewer) and, for a
 *   buyer, the order total above which an approver must agree. They sign in with a one-time code sent to the
 *   contact's email or phone (never a password). `token_version` ends every session of the user when it moves.
 * - `b2b_carts`: one open cart per portal user (lines frozen as `{ productId, variantId, qty }`; prices are worked out
 *   by the server each time it is read).
 * - `b2b_requests`: what a buyer sent that a person must answer: an order over the buyer's limit (waits for an
 *   approver) or a quote request (answered by staff with a quotation). Numbered `R-0001` per business. Closed, never
 *   deleted; the order or quotation it led to is named by `order_id` / `quotation_id` (no foreign key: those tables
 *   belong to W3-T9 and the sales module).
 */

export const CUSTOMER_ACCOUNT_TYPES = ["person", "company"] as const;
export type CustomerAccountType = (typeof CUSTOMER_ACCOUNT_TYPES)[number];

export const PORTAL_USER_ROLES = ["buyer", "approver", "viewer"] as const;
export type PortalUserRole = (typeof PORTAL_USER_ROLES)[number];

export const PORTAL_USER_STATUSES = ["invited", "active", "off"] as const;
export type PortalUserStatus = (typeof PORTAL_USER_STATUSES)[number];

export const B2B_REQUEST_KINDS = ["order", "quote"] as const;
export type B2bRequestKind = (typeof B2B_REQUEST_KINDS)[number];

export const B2B_REQUEST_STATUSES = ["awaiting_approval", "quote_requested", "approved", "rejected"] as const;
export type B2bRequestStatus = (typeof B2B_REQUEST_STATUSES)[number];

export const MAX_COMPANY_CONTACTS = 200;
export const MAX_CART_LINES = 300;
export const MAX_DELIVERY_ADDRESSES = 30;

export interface B2bLineJson {
  productId: string;
  variantId: string | null;
  qty: number;
}

export interface DeliveryAddressJson {
  id: string;
  label: string;
  text: string;
}

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const customerCompanyProfiles = table(
  "customer_company_profiles",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    legalName: varchar({ length: 200 }),
    registrationNumber: varchar({ length: 80 }),
    /** The company's default for its buyers: an order above this waits for an approver; null: buyers never need one. */
    orderApprovalOver: money(),
    deliveryAddresses: jsonb().$type<DeliveryAddressJson[]>().notNull().default(sql`'[]'::jsonb`),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("customer_company_profiles_customer_key").on(t.customerId),
    check("customer_company_profiles_approval_check", sql`${t.orderApprovalOver} is null or ${t.orderApprovalOver} >= 0`),
    check("customer_company_profiles_addresses_check", sql`jsonb_typeof(${t.deliveryAddresses}) = 'array'`),
    foreignKey({ name: "customer_company_profiles_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const customerContacts = table(
  "customer_contacts",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    name: varchar({ length: 200 }).notNull(),
    jobTitle: varchar({ length: 120 }),
    /** Lower case; sign-in by code goes to it. */
    email: varchar({ length: 254 }),
    /** E.164. */
    phone: varchar({ length: 32 }),
    isMain: boolean().notNull().default(false),
    /** "Billing": invoices and statements are sent to this person. */
    getsInvoices: boolean().notNull().default(false),
    /** "Delivery": delivery notes and the driver's call go to this person. */
    getsDeliveries: boolean().notNull().default(false),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    index("customer_contacts_customer_idx").on(t.customerId, t.name),
    // The same address is one person at one company; two companies may share a person.
    uniqueIndex("customer_contacts_customer_email_key").on(t.customerId, t.email).where(sql`${t.email} is not null and ${t.isActive}`),
    // Sign-in finds a contact by address.
    index("customer_contacts_email_idx").on(t.email).where(sql`${t.email} is not null`),
    index("customer_contacts_phone_idx").on(t.phone).where(sql`${t.phone} is not null`),
    // One main contact a company.
    uniqueIndex("customer_contacts_main_key").on(t.customerId).where(sql`${t.isMain} and ${t.isActive}`),
    check("customer_contacts_reach_check", sql`${t.email} is not null or ${t.phone} is not null or ${t.isActive} = false`),
    foreignKey({ name: "customer_contacts_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const portalUsers = table(
  "portal_users",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    contactId: idRef().notNull(),
    role: text().$type<PortalUserRole>().notNull().default("buyer"),
    status: text().$type<PortalUserStatus>().notNull().default("invited"),
    /** A buyer's own limit; null: the company's default. Approvers have none. */
    approvalOver: money(),
    /** Moves to end every session of this user (turning off, a change of role). */
    tokenVersion: integer().notNull().default(0),
    invitedAt: at().notNull().defaultNow(),
    /** `email` or `sms`: how the invitation went. */
    inviteChannel: varchar({ length: 8 }),
    lastSignInAt: at(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("portal_users_contact_key").on(t.contactId),
    index("portal_users_customer_idx").on(t.customerId, t.role),
    check("portal_users_role_check", oneOf(t.role, PORTAL_USER_ROLES)),
    check("portal_users_status_check", oneOf(t.status, PORTAL_USER_STATUSES)),
    check("portal_users_approval_check", sql`${t.approvalOver} is null or (${t.approvalOver} >= 0 and ${t.role} = 'buyer')`),
    check("portal_users_token_version_check", sql`${t.tokenVersion} >= 0`),
    foreignKey({ name: "portal_users_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "portal_users_contact_id_fkey", columns: [t.contactId], foreignColumns: [customerContacts._id] }),
  ],
);

export const b2bCarts = table(
  "b2b_carts",
  {
    _id: idPk(),
    portalUserId: idRef().notNull(),
    customerId: idRef().notNull(),
    lines: jsonb().$type<B2bLineJson[]>().notNull().default(sql`'[]'::jsonb`),
    /** The buyer's own purchase order number, and the day the goods are wanted. */
    customerPo: varchar({ length: 40 }),
    requestedOn: date({ mode: "string" }),
    note: text(),
    deliveryAddressId: varchar({ length: 24 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("b2b_carts_user_key").on(t.portalUserId),
    check("b2b_carts_lines_check", sql`jsonb_typeof(${t.lines}) = 'array'`),
    foreignKey({ name: "b2b_carts_portal_user_id_fkey", columns: [t.portalUserId], foreignColumns: [portalUsers._id] }),
    foreignKey({ name: "b2b_carts_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const b2bRequests = table(
  "b2b_requests",
  {
    _id: idPk(),
    /** The business's running number; `number` is "R-" and this, padded. */
    seq: integer().notNull(),
    number: varchar({ length: 20 }).notNull(),
    customerId: idRef().notNull(),
    /** The portal user who placed it. */
    portalUserId: idRef().notNull(),
    kind: text().$type<B2bRequestKind>().notNull(),
    status: text().$type<B2bRequestStatus>().notNull(),
    lines: jsonb().$type<B2bLineJson[]>().notNull(),
    currency: varchar({ length: 3 }).notNull(),
    /** The server's total when it was placed. */
    total: money().notNull().default(0),
    /** How far over the buyer's limit the total was (an order awaiting approval). */
    overBy: money().notNull().default(0),
    customerPo: varchar({ length: 40 }),
    requestedOn: date({ mode: "string" }),
    deliveryAddress: text(),
    note: text(),
    decidedByPortalUserId: idRef(),
    decidedAt: at(),
    /** The reason for a rejection. */
    decisionNote: text(),
    /** The sales order this led to (a decision or a placed order). */
    orderId: idRef(),
    /** A quotation this request asked for, or the one an order accepts. */
    quotationId: idRef(),
    requestKey: varchar({ length: 100 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("b2b_requests_number_key").on(t.number),
    uniqueIndex("b2b_requests_seq_key").on(t.seq),
    uniqueIndex("b2b_requests_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("b2b_requests_customer_idx").on(t.customerId, t.status, t.createdAt.desc().nullsFirst()),
    index("b2b_requests_status_idx").on(t.status, t.createdAt),
    check("b2b_requests_kind_check", oneOf(t.kind, B2B_REQUEST_KINDS)),
    check("b2b_requests_status_check", oneOf(t.status, B2B_REQUEST_STATUSES)),
    check("b2b_requests_kind_status_check", sql`(${t.kind} = 'quote' and ${t.status} = 'quote_requested') or (${t.kind} = 'order' and ${t.status} <> 'quote_requested')`),
    check("b2b_requests_lines_check", sql`jsonb_typeof(${t.lines}) = 'array' and jsonb_array_length(${t.lines}) > 0`),
    check("b2b_requests_totals_check", sql`${t.total} >= 0 and ${t.overBy} >= 0`),
    check("b2b_requests_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("b2b_requests_decision_check", sql`${t.kind} = 'quote' or (${t.status} in ('approved', 'rejected')) = (${t.decidedAt} is not null)`),
    foreignKey({ name: "b2b_requests_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "b2b_requests_portal_user_id_fkey", columns: [t.portalUserId], foreignColumns: [portalUsers._id] }),
  ],
);
