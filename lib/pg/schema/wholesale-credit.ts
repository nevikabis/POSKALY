import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, timestamps, table } from "../columns";
import { customers } from "./parties";

/**
 * BT W2 Wholesale (D-764; docs/business-types/04-wholesale.md): trade credit held, and the notes that correct an invoice.
 *
 * - `customer_credit_blocks`: a customer blacklisted for credit (cash still sells; the till warns). Lifted, never deleted:
 *   one `active` row per customer at most, the lifted ones kept as history.
 * - `credit_hold_overrides`: each time someone with `customers.credit_hold_override` sold, confirmed or ordered on credit
 *   for a held customer, with the reason (append-only; the Activity log has the same).
 * - `wholesale_notes`: a credit or debit note for a customer (against a sale) or a supplier (against a supplier bill).
 *   Money only, never stock: it moves the referenced invoice's open due and the party's balance in its transaction, is
 *   numbered there (CN-, DN-, SDN-, SCN-), posted after the commit by the accounting job (`wholesale_note`) and voided,
 *   never deleted (the void puts the due back and the books get the mirror).
 */

export const CREDIT_BLOCK_STATUSES = ["active", "lifted"] as const;
export type CreditBlockStatus = (typeof CREDIT_BLOCK_STATUSES)[number];

export const CREDIT_HOLD_KINDS = ["overdue", "blacklist"] as const;
export type CreditHoldKind = (typeof CREDIT_HOLD_KINDS)[number];

export const CREDIT_HOLD_DOCUMENTS = ["sale", "sales_order", "b2b_order"] as const;
export type CreditHoldDocument = (typeof CREDIT_HOLD_DOCUMENTS)[number];

export const WHOLESALE_NOTE_PARTIES = ["customer", "supplier"] as const;
export type WholesaleNoteParty = (typeof WHOLESALE_NOTE_PARTIES)[number];

/** `credit`: the party owes less (customer) / is owed more (supplier); `debit`: the reverse. */
export const WHOLESALE_NOTE_KINDS = ["credit", "debit"] as const;
export type WholesaleNoteKind = (typeof WHOLESALE_NOTE_KINDS)[number];

export const WHOLESALE_NOTE_REASONS = ["wrong_price", "short_supply", "allowance", "price_difference", "damaged", "other"] as const;
export type WholesaleNoteReason = (typeof WHOLESALE_NOTE_REASONS)[number];

export const WHOLESALE_NOTE_STATUSES = ["issued", "void"] as const;
export type WholesaleNoteStatus = (typeof WHOLESALE_NOTE_STATUSES)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const customerCreditBlocks = table(
  "customer_credit_blocks",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    status: text().$type<CreditBlockStatus>().notNull().default("active"),
    reason: varchar({ length: 500 }).notNull(),
    blockedBy: idRef(),
    blockedAt: at().notNull().defaultNow(),
    liftedBy: idRef(),
    liftedAt: at(),
    liftReason: varchar({ length: 500 }),
    ...timestamps(),
  },
  (t) => [
    check("customer_credit_blocks_status_check", oneOf(t.status, CREDIT_BLOCK_STATUSES)),
    check("customer_credit_blocks_lifted_check", sql`(${t.status} = 'lifted') = (${t.liftedAt} is not null)`),
    uniqueIndex("customer_credit_blocks_active_key").on(t.customerId).where(sql`${t.status} = 'active'`),
    index("customer_credit_blocks_customer_idx").on(t.customerId, t.blockedAt.desc().nullsFirst()),
    foreignKey({ name: "customer_credit_blocks_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const creditHoldOverrides = table(
  "credit_hold_overrides",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    holdKind: text().$type<CreditHoldKind>().notNull(),
    document: text().$type<CreditHoldDocument>().notNull(),
    /** The document's id once known (a sales order's), else the request's key (a till sale's `clientRequestId`). */
    documentRef: varchar({ length: 200 }),
    /** How many days the oldest due was overdue then (null for a blacklist). */
    daysOverdue: integer(),
    amount: money().notNull().default(0),
    reason: varchar({ length: 500 }).notNull(),
    overriddenBy: idRef(),
    overriddenAt: at().notNull().defaultNow(),
    ...timestamps(),
  },
  (t) => [
    check("credit_hold_overrides_hold_kind_check", oneOf(t.holdKind, CREDIT_HOLD_KINDS)),
    check("credit_hold_overrides_document_check", oneOf(t.document, CREDIT_HOLD_DOCUMENTS)),
    check("credit_hold_overrides_reason_check", sql`length(trim(${t.reason})) > 0`),
    index("credit_hold_overrides_customer_idx").on(t.customerId, t.overriddenAt.desc().nullsFirst()),
    foreignKey({ name: "credit_hold_overrides_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const wholesaleNotes = table(
  "wholesale_notes",
  {
    _id: idPk(),
    number: text().notNull(),
    party: text().$type<WholesaleNoteParty>().notNull(),
    kind: text().$type<WholesaleNoteKind>().notNull(),
    /** A customer's id or a supplier's, as `party` says. */
    partyId: idRef().notNull(),
    /** The invoice it corrects: a sale (customer) or a supplier bill (supplier). */
    invoiceId: idRef().notNull(),
    invoiceNumber: text().notNull(),
    locationId: idRef(),
    reason: text().$type<WholesaleNoteReason>().notNull(),
    note: varchar({ length: 500 }),
    amount: money().notNull(),
    currency: varchar({ length: 3 }).notNull(),
    /** The business day it was issued (the journal's date). */
    day: date().notNull(),
    issuedAt: at().notNull().defaultNow(),
    issuedBy: idRef(),
    status: text().$type<WholesaleNoteStatus>().notNull().default("issued"),
    voidedAt: at(),
    voidedBy: idRef(),
    voidReason: varchar({ length: 500 }),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    check("wholesale_notes_party_check", oneOf(t.party, WHOLESALE_NOTE_PARTIES)),
    check("wholesale_notes_kind_check", oneOf(t.kind, WHOLESALE_NOTE_KINDS)),
    check("wholesale_notes_reason_check", oneOf(t.reason, WHOLESALE_NOTE_REASONS)),
    check("wholesale_notes_status_check", oneOf(t.status, WHOLESALE_NOTE_STATUSES)),
    check("wholesale_notes_amount_check", sql`${t.amount} > 0`),
    check("wholesale_notes_void_check", sql`(${t.status} = 'void') = (${t.voidedAt} is not null)`),
    uniqueIndex("wholesale_notes_number_key").on(t.number),
    uniqueIndex("wholesale_notes_request_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("wholesale_notes_party_idx").on(t.party, t.partyId, t.issuedAt.desc().nullsFirst()),
    index("wholesale_notes_invoice_idx").on(t.invoiceId),
  ],
);
