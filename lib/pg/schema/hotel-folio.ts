import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, qty, rate, timestamps , table } from "../columns";
import { locations } from "./catalog";
import { hotelReservationRooms, hotelReservations, hotelRoomNights } from "./hotel";
import { customers } from "./parties";

/**
 * BT H2 Hotel (D-784; docs/business-types/12-hotel.md): the front desk's money, beside H1's tables (schema/hotel.ts).
 *
 * - `hotel_folios`: a guest's bill. One `guest` folio per booking (opened at check-in), a `room` folio for one room of it when
 *   the guest asks, a `group` folio paying a group's room nights, a `company` folio (a company's account, any bookings').
 *   Numbered inside the transaction (`HF-000001`). `open` takes charges; `billed` once its final sale exists (`final_sale_id`,
 *   unique: the bill is made once); `closed` once settled. Never deleted.
 * - `hotel_folio_lines`: append-only. A `charge` (a room night at its posted amount, an extra, an early check-in or late
 *   check-out, damages, a sale charged to the room, an adjustment) is taken back by a `reversal` line naming it, moved by a
 *   `transfer_out` line naming it and a `transfer_in` line on the other folio; never edited or deleted (the billing sale's id is
 *   written on an unbilled line once, when the final sale bills it). A room night is posted once (`room_night_id`), a sale
 *   charged to a room once (`source_sale_id`), a line reversed once and moved once.
 * - `hotel_deposits`: a security deposit taken at check-in by a tender of the till's kinds: held, used against the folio at
 *   settlement (`applied_amount`), kept for damages (`kept_amount`, a damage charge with its reason on the folio) or refunded.
 * - `hotel_money_events`: every hotel money move, append-only, each posted once by the accounting job after commit
 *   (`hotel_money:<id>`; the journal source `hotel_money`, the system account `guest_deposit_liability` 2390, the guest ledger).
 */

export const HOTEL_FOLIO_KINDS = ["guest", "room", "group", "company"] as const;
export type HotelFolioKind = (typeof HOTEL_FOLIO_KINDS)[number];
export const HOTEL_FOLIO_STATUSES = ["open", "billed", "closed"] as const;
export type HotelFolioStatus = (typeof HOTEL_FOLIO_STATUSES)[number];
/** HC lane B (D-811): + `fnb`, food and drink posted at the desk (room service by hand), taxed by the folio tax map's F&B group. */
export const HOTEL_FOLIO_LINE_KINDS = ["room_night", "extra", "early_check_in", "late_check_out", "damage", "room_charge", "adjustment", "fnb"] as const;
export type HotelFolioLineKind = (typeof HOTEL_FOLIO_LINE_KINDS)[number];
/** BT H6 (D-790): + `split_out` (a line taken off whole to be split) and `split_in` (each part: one moved to the other folio, the rest kept). */
export const HOTEL_FOLIO_ENTRIES = ["charge", "reversal", "transfer_out", "transfer_in", "split_out", "split_in"] as const;
export type HotelFolioEntry = (typeof HOTEL_FOLIO_ENTRIES)[number];
export const HOTEL_DEPOSIT_STATUSES = ["held", "applied", "refunded", "settled"] as const;
export type HotelDepositStatus = (typeof HOTEL_DEPOSIT_STATUSES)[number];
/**
 * deposit_charge  Dr the tender / Cr the guest ledger          deposit_refund  Dr the guest ledger / Cr the tender
 * folio_payment   Dr the tender / Cr the guest ledger          folio_refund    Dr the guest ledger / Cr the tender
 * room_charge     Dr the guest ledger / Cr the default bank (where the sale path parks a module tender's money)
 * final_bill      the same, for the folio's final sale          room_charge_void  its mirror (the sale voided)
 * transfer        Dr the guest ledger (the new payer) / Cr the guest ledger (the old payer): a billed line moved
 * ota_prepaid     (BT H4, D-788) Dr OTA receivable / Cr the guest ledger: a booking the guest prepaid to the OTA, owed by the OTA
 * opening_balance (HC lane E, D-814) a balance carried over from the old system at go-live, against opening balance equity:
 *                 an old advance (the row names its held deposit) Dr opening balance equity / Cr the guest ledger; an old folio
 *                 due (no deposit) Dr the guest ledger / Cr opening balance equity. Never a drawer movement (no register session).
 */
export const HOTEL_MONEY_EVENT_KINDS = ["deposit_charge", "deposit_refund", "folio_payment", "folio_refund", "room_charge", "room_charge_void", "final_bill", "transfer", "ota_prepaid", "opening_balance"] as const;
export type HotelMoneyEventKind = (typeof HOTEL_MONEY_EVENT_KINDS)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const hotelFolios = table(
  "hotel_folios",
  {
    _id: idPk(),
    number: varchar({ length: 30 }).notNull(),
    kind: text().$type<HotelFolioKind>().notNull(),
    locationId: idRef().notNull(),
    /** The booking (guest, room and group folios); null for a company's. */
    reservationId: idRef(),
    /** The room of the booking a `room` folio is for. */
    reservationRoomId: idRef(),
    /** Who pays: the booker's customer, the company; null for a walk-in guest. */
    payerCustomerId: idRef(),
    payerName: varchar({ length: 160 }).notNull(),
    status: text().$type<HotelFolioStatus>().notNull().default("open"),
    /** The final sale that billed the folio (once). */
    finalSaleId: idRef(),
    finalSaleNumber: varchar({ length: 40 }),
    /** The final sale's total (its tax included): what the folio's unbilled lines came to as billed. */
    finalTotal: money(),
    billedAt: at(),
    closedAt: at(),
    closedBy: idRef(),
    note: varchar({ length: 500 }),
    version: integer().notNull().default(1),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("hotel_folios_kind_check", oneOf(t.kind, HOTEL_FOLIO_KINDS)),
    check("hotel_folios_status_check", oneOf(t.status, HOTEL_FOLIO_STATUSES)),
    check("hotel_folios_payer_check", sql`btrim(${t.payerName}) <> ''`),
    check(
      "hotel_folios_shape_check",
      sql`(${t.kind} = 'company' and ${t.payerCustomerId} is not null and ${t.reservationId} is null and ${t.reservationRoomId} is null) or (${t.kind} in ('guest', 'group') and ${t.reservationId} is not null and ${t.reservationRoomId} is null) or (${t.kind} = 'room' and ${t.reservationId} is not null and ${t.reservationRoomId} is not null)`,
    ),
    check("hotel_folios_billed_check", sql`${t.status} = 'open' or ${t.finalSaleId} is not null or ${t.closedAt} is not null`),
    check("hotel_folios_closed_check", sql`(${t.status} = 'closed') = (${t.closedAt} is not null)`),
    uniqueIndex("hotel_folios_number_key").on(t.number),
    uniqueIndex("hotel_folios_final_sale_key").on(t.finalSaleId).where(sql`${t.finalSaleId} is not null`),
    uniqueIndex("hotel_folios_guest_key").on(t.reservationId).where(sql`${t.kind} = 'guest'`),
    uniqueIndex("hotel_folios_group_key").on(t.reservationId).where(sql`${t.kind} = 'group'`),
    uniqueIndex("hotel_folios_room_key").on(t.reservationRoomId).where(sql`${t.kind} = 'room'`),
    index("hotel_folios_location_status_idx").on(t.locationId, t.status),
    index("hotel_folios_payer_idx").on(t.payerCustomerId),
    foreignKey({ name: "hotel_folios_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "hotel_folios_reservation_id_fkey", columns: [t.reservationId], foreignColumns: [hotelReservations._id] }),
    foreignKey({ name: "hotel_folios_line_id_fkey", columns: [t.reservationRoomId], foreignColumns: [hotelReservationRooms._id] }),
    foreignKey({ name: "hotel_folios_payer_id_fkey", columns: [t.payerCustomerId], foreignColumns: [customers._id] }),
  ],
);

export const hotelFolioLines = table(
  "hotel_folio_lines",
  {
    _id: idPk(),
    folioId: idRef().notNull(),
    /** The booking the charge comes from (null on a company folio's own charge). */
    reservationId: idRef(),
    kind: text().$type<HotelFolioLineKind>().notNull(),
    entry: text().$type<HotelFolioEntry>().notNull().default("charge"),
    description: varchar({ length: 200 }).notNull(),
    /** A room night's night, an early check-in's or late check-out's day. */
    night: date({ mode: "string" }),
    quantity: qty().notNull().default(1),
    unitPrice: money().notNull(),
    /** Signed: a charge or a line moved in is above 0; a reversal or a line moved out below. */
    amount: money().notNull(),
    /** The line a reversal takes back or a transfer moves. */
    ofLineId: idRef(),
    /** A room night posted (once, at its posted amount). */
    roomNightId: idRef(),
    /** A sale charged to the room (once per sale): it billed the charge itself. */
    sourceSaleId: idRef(),
    sourceSaleNumber: varchar({ length: 40 }),
    /** The sale that billed the line: the source sale, or the folio's final sale. */
    billedSaleId: idRef(),
    reason: varchar({ length: 300 }),
    postedBy: idRef(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    check("hotel_folio_lines_kind_check", oneOf(t.kind, HOTEL_FOLIO_LINE_KINDS)),
    check("hotel_folio_lines_entry_check", oneOf(t.entry, HOTEL_FOLIO_ENTRIES)),
    check("hotel_folio_lines_description_check", sql`btrim(${t.description}) <> ''`),
    check("hotel_folio_lines_amount_check", sql`(${t.entry} in ('charge', 'transfer_in', 'split_in') and ${t.amount} > 0) or (${t.entry} in ('reversal', 'transfer_out', 'split_out') and ${t.amount} < 0)`),
    check("hotel_folio_lines_of_check", sql`(${t.entry} = 'charge') = (${t.ofLineId} is null)`),
    check("hotel_folio_lines_night_ref_check", sql`${t.entry} <> 'charge' or ${t.kind} <> 'room_night' or ${t.roomNightId} is not null`),
    check("hotel_folio_lines_sale_ref_check", sql`${t.kind} <> 'room_charge' or ${t.sourceSaleId} is not null`),
    check("hotel_folio_lines_quantity_check", sql`${t.quantity} > 0 and ${t.unitPrice} >= 0`),
    uniqueIndex("hotel_folio_lines_room_night_key").on(t.roomNightId).where(sql`${t.entry} = 'charge' and ${t.kind} = 'room_night'`),
    uniqueIndex("hotel_folio_lines_sale_key").on(t.sourceSaleId).where(sql`${t.entry} = 'charge' and ${t.kind} = 'room_charge'`),
    uniqueIndex("hotel_folio_lines_reversal_key").on(t.ofLineId).where(sql`${t.entry} = 'reversal'`),
    uniqueIndex("hotel_folio_lines_transfer_key").on(t.ofLineId).where(sql`${t.entry} = 'transfer_out'`),
    // BT H6 (D-790): a line is split once (its parts may be split again).
    uniqueIndex("hotel_folio_lines_split_key").on(t.ofLineId).where(sql`${t.entry} = 'split_out'`),
    index("hotel_folio_lines_folio_idx").on(t.folioId, t.createdAt),
    index("hotel_folio_lines_reservation_idx").on(t.reservationId),
    foreignKey({ name: "hotel_folio_lines_folio_id_fkey", columns: [t.folioId], foreignColumns: [hotelFolios._id] }),
    foreignKey({ name: "hotel_folio_lines_reservation_id_fkey", columns: [t.reservationId], foreignColumns: [hotelReservations._id] }),
    foreignKey({ name: "hotel_folio_lines_room_night_id_fkey", columns: [t.roomNightId], foreignColumns: [hotelRoomNights._id] }),
    foreignKey({ name: "hotel_folio_lines_of_line_id_fkey", columns: [t.ofLineId], foreignColumns: [t._id] }),
  ],
);

export const hotelDeposits = table(
  "hotel_deposits",
  {
    _id: idPk(),
    reservationId: idRef().notNull(),
    folioId: idRef().notNull(),
    locationId: idRef().notNull(),
    customerId: idRef(),
    amount: money().notNull(),
    /** The tender it was taken by (cash, card, bkash…). */
    method: varchar({ length: 40 }).notNull(),
    reference: varchar({ length: 120 }),
    appliedAmount: money().notNull().default(0),
    keptAmount: money().notNull().default(0),
    refundedAmount: money().notNull().default(0),
    status: text().$type<HotelDepositStatus>().notNull().default("held"),
    requestKey: varchar({ length: 200 }),
    registerSessionId: idRef(),
    settledAt: at(),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("hotel_deposits_status_check", oneOf(t.status, HOTEL_DEPOSIT_STATUSES)),
    check(
      "hotel_deposits_amount_check",
      sql`${t.amount} > 0 and ${t.appliedAmount} >= 0 and ${t.keptAmount} >= 0 and ${t.refundedAmount} >= 0 and ${t.appliedAmount} + ${t.keptAmount} + ${t.refundedAmount} <= ${t.amount}`,
    ),
    check("hotel_deposits_settled_check", sql`(${t.status} = 'held') = (${t.settledAt} is null)`),
    uniqueIndex("hotel_deposits_request_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("hotel_deposits_reservation_idx").on(t.reservationId),
    index("hotel_deposits_folio_idx").on(t.folioId),
    index("hotel_deposits_status_idx").on(t.locationId, t.status),
    foreignKey({ name: "hotel_deposits_reservation_id_fkey", columns: [t.reservationId], foreignColumns: [hotelReservations._id] }),
    foreignKey({ name: "hotel_deposits_folio_id_fkey", columns: [t.folioId], foreignColumns: [hotelFolios._id] }),
    foreignKey({ name: "hotel_deposits_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "hotel_deposits_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const hotelMoneyEvents = table(
  "hotel_money_events",
  {
    _id: idPk(),
    kind: text().$type<HotelMoneyEventKind>().notNull(),
    folioId: idRef(),
    depositId: idRef(),
    /** The sale charged to the room, the folio's final sale, or the voided one. */
    saleId: idRef(),
    amount: money().notNull(),
    /** The tender (a deposit, a payment, a refund); null otherwise. */
    method: varchar({ length: 40 }),
    reference: varchar({ length: 120 }),
    locationId: idRef().notNull(),
    /** Whose guest ledger: the folio's payer customer (null: a walk-in guest). */
    customerId: idRef(),
    /** A transfer's new payer. */
    toCustomerId: idRef(),
    registerSessionId: idRef(),
    note: varchar({ length: 500 }),
    actorId: idRef(),
    postedAt: at(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    check("hotel_money_events_kind_check", oneOf(t.kind, HOTEL_MONEY_EVENT_KINDS)),
    check("hotel_money_events_amount_check", sql`${t.amount} > 0`),
    check("hotel_money_events_sale_check", sql`${t.kind} not in ('room_charge', 'room_charge_void', 'final_bill') or ${t.saleId} is not null`),
    check("hotel_money_events_deposit_check", sql`${t.kind} not in ('deposit_charge', 'deposit_refund') or ${t.depositId} is not null`),
    check("hotel_money_events_method_check", sql`${t.kind} not in ('deposit_charge', 'deposit_refund', 'folio_payment', 'folio_refund') or ${t.method} is not null`),
    // A sale's charge to a room, its final bill and its void each post once.
    uniqueIndex("hotel_money_events_sale_key").on(t.saleId, t.kind).where(sql`${t.saleId} is not null`),
    index("hotel_money_events_folio_idx").on(t.folioId, t.createdAt),
    index("hotel_money_events_deposit_idx").on(t.depositId, t.createdAt),
    index("hotel_money_events_unposted_idx").on(t.createdAt).where(sql`${t.postedAt} is null`),
    // HC lane B (D-811, HC-03): a drawer's front desk money (its X and Z).
    index("hotel_money_events_session_idx").on(t.registerSessionId).where(sql`${t.registerSessionId} is not null`),
    foreignKey({ name: "hotel_money_events_folio_id_fkey", columns: [t.folioId], foreignColumns: [hotelFolios._id] }),
    foreignKey({ name: "hotel_money_events_deposit_id_fkey", columns: [t.depositId], foreignColumns: [hotelDeposits._id] }),
    foreignKey({ name: "hotel_money_events_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
  ],
);

/**
 * HC lane B (D-811, HC-05): what the service charge applies to: off, the room's lines (room nights, early check-in, late
 * check-out), food and drink (`fnb` lines), or both.
 */
export const HOTEL_SERVICE_CHARGE_SCOPES = ["off", "room", "fnb", "both"] as const;
export type HotelServiceChargeScope = (typeof HOTEL_SERVICE_CHARGE_SCOPES)[number];

/**
 * HC lane B (D-811, HC-05): a hotel's billing settings, one row per shop (absent: the defaults: no service charge, an empty
 * tax map).
 *
 * - `folio_tax_groups`: the folio line kind (and `service_charge`) to the tax group its final-bill line is sold in: a group's id,
 *   or `none` (tax free); a kind left out takes the shop's default treatment. Tax configuration: written only by the platform
 *   (the console's shop tax set-up, under the tax grant); the owner sees it.
 * - `service_charge_percent` and `service_charge_on`: the shop's own service charge (off to start), a line of the final bill
 *   taxed by the map's `service_charge` group (VAT on the total with the service charge, Q1).
 */
export const hotelBillingSettings = table(
  "hotel_billing_settings",
  {
    _id: idPk(),
    singleton: boolean().notNull().default(true),
    folioTaxGroups: jsonb().$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
    serviceChargePercent: rate().notNull().default(0),
    serviceChargeOn: text().$type<HotelServiceChargeScope>().notNull().default("off"),
    updatedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("hotel_billing_settings_scope_check", oneOf(t.serviceChargeOn, HOTEL_SERVICE_CHARGE_SCOPES)),
    check("hotel_billing_settings_percent_check", sql`${t.serviceChargePercent} >= 0 and ${t.serviceChargePercent} <= 100`),
    uniqueIndex("hotel_billing_settings_singleton_key").on(t.singleton),
  ],
);

/** HC lane B (D-811, HC-34): a correction made after a folio's final bill: a credit note (a return of a sale) or a supplemental invoice (a sale of its own). */
export const HOTEL_BILL_CORRECTION_KINDS = ["credit_note", "supplemental"] as const;
export type HotelBillCorrectionKind = (typeof HOTEL_BILL_CORRECTION_KINDS)[number];

/**
 * HC lane B (D-811, HC-34): a final bill's corrections, append-only. The folio is never opened again: a credit note is a
 * return of the original sale (the folio's final sale, or the POS sale charged to the room: `original_sale_id`), a
 * supplemental invoice a new sale linked to the final bill. Each names its document (`document_id`, `document_number`),
 * its amount (tax included) and the reason; once per request key.
 */
export const hotelBillCorrections = table(
  "hotel_bill_corrections",
  {
    _id: idPk(),
    kind: text().$type<HotelBillCorrectionKind>().notNull(),
    folioId: idRef().notNull(),
    originalSaleId: idRef().notNull(),
    originalSaleNumber: varchar({ length: 40 }),
    documentId: idRef().notNull(),
    documentNumber: varchar({ length: 40 }),
    amount: money().notNull(),
    reason: varchar({ length: 300 }).notNull(),
    requestKey: varchar({ length: 200 }).notNull(),
    createdBy: idRef(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    check("hotel_bill_corrections_kind_check", oneOf(t.kind, HOTEL_BILL_CORRECTION_KINDS)),
    check("hotel_bill_corrections_amount_check", sql`${t.amount} > 0`),
    check("hotel_bill_corrections_reason_check", sql`btrim(${t.reason}) <> ''`),
    uniqueIndex("hotel_bill_corrections_request_key").on(t.requestKey),
    index("hotel_bill_corrections_folio_idx").on(t.folioId, t.createdAt),
    foreignKey({ name: "hotel_bill_corrections_folio_id_fkey", columns: [t.folioId], foreignColumns: [hotelFolios._id] }),
  ],
);

export type HotelBillingSettingsRow = typeof hotelBillingSettings.$inferSelect;
export type HotelBillCorrectionRow = typeof hotelBillCorrections.$inferSelect;
export type HotelFolioRow = typeof hotelFolios.$inferSelect;
export type HotelFolioLineRow = typeof hotelFolioLines.$inferSelect;
export type HotelDepositRow = typeof hotelDeposits.$inferSelect;
export type HotelMoneyEventRow = typeof hotelMoneyEvents.$inferSelect;
