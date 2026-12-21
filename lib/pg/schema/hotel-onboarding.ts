import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { idPk, idRef, money, timestamps , table } from "../columns";
import { hotelReservations } from "./hotel";
import { hotelDeposits, hotelFolios } from "./hotel-folio";

/**
 * HC lane E (D-814, HC-35; docs/hotel-complete-plan.md Q17): bringing a running hotel onto the system.
 *
 * - `hotel_onboarding`: one row per business: the go-live business day (the cutover), the first night audit's night, the
 *   checklist items ticked by hand (the ones the system cannot count: staff trained, roles given), a note.
 * - `hotel_import_rows`: one row per imported line of a CSV, by its kind and the key the old system gave it (a booking's
 *   number, a folio's number): a re-import of the same key never makes a second booking, folio balance or advance (the unique
 *   key, and the booking's own request key). It keeps what the old system said the line owed (`old_balance`, above 0: owed by
 *   the guest) and held (`old_advance`), so the go-live totals compare the old figures with the new folio and deposits.
 *   `done` once its booking, stay or balance exists; `failed` with why (a retry tries it again).
 */

export const HOTEL_IMPORT_KINDS = ["booking", "in_house", "balance"] as const;
export type HotelImportKind = (typeof HOTEL_IMPORT_KINDS)[number];
export const HOTEL_IMPORT_STATUSES = ["done", "failed"] as const;
export type HotelImportStatus = (typeof HOTEL_IMPORT_STATUSES)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const hotelOnboarding = table(
  "hotel_onboarding",
  {
    _id: idPk(),
    singleton: boolean().notNull().default(true),
    /** The go-live business day: the first day the system is the hotel's only book. */
    goLiveDay: date({ mode: "string" }),
    /** The first night the system's night audit closes (normally the go-live day's night). */
    firstAuditNight: date({ mode: "string" }),
    /** The checklist items ticked by hand (`staff`, `roles`, …). */
    ticked: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    note: varchar({ length: 1000 }),
    version: integer().notNull().default(1),
    updatedBy: idRef(),
    ...timestamps(),
  },
  (t) => [uniqueIndex("hotel_onboarding_singleton_key").on(t.singleton)],
);

export const hotelImportRows = table(
  "hotel_import_rows",
  {
    _id: idPk(),
    kind: text().$type<HotelImportKind>().notNull(),
    /** The old system's key of the line (its booking or folio number). */
    rowKey: varchar({ length: 120 }).notNull(),
    status: text().$type<HotelImportStatus>().notNull(),
    reservationId: idRef(),
    reservationNumber: varchar({ length: 30 }),
    folioId: idRef(),
    depositId: idRef(),
    /** What the old system said the guest owed on the line (0: nothing). */
    oldBalance: money().notNull().default(0),
    /** What the old system said it held for the guest (an advance; 0: nothing). */
    oldAdvance: money().notNull().default(0),
    /** The line as it was read. */
    detail: jsonb().$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
    error: varchar({ length: 500 }),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("hotel_import_rows_kind_check", oneOf(t.kind, HOTEL_IMPORT_KINDS)),
    check("hotel_import_rows_status_check", oneOf(t.status, HOTEL_IMPORT_STATUSES)),
    check("hotel_import_rows_key_check", sql`btrim(${t.rowKey}) <> ''`),
    check("hotel_import_rows_money_check", sql`${t.oldBalance} >= 0 and ${t.oldAdvance} >= 0`),
    uniqueIndex("hotel_import_rows_key").on(t.kind, t.rowKey),
    index("hotel_import_rows_reservation_idx").on(t.reservationId),
    foreignKey({ name: "hotel_import_rows_reservation_id_fkey", columns: [t.reservationId], foreignColumns: [hotelReservations._id] }),
    foreignKey({ name: "hotel_import_rows_folio_id_fkey", columns: [t.folioId], foreignColumns: [hotelFolios._id] }),
    foreignKey({ name: "hotel_import_rows_deposit_id_fkey", columns: [t.depositId], foreignColumns: [hotelDeposits._id] }),
  ],
);

export type HotelOnboardingRow = typeof hotelOnboarding.$inferSelect;
export type HotelImportRow = typeof hotelImportRows.$inferSelect;
