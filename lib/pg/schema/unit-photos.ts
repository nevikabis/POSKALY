import { sql } from "drizzle-orm";
import { check, foreignKey, index, smallint, text, varchar } from "drizzle-orm/pg-core";
import { table, at, idPk, idRef, timestamps } from "../columns";
import { stockSerials } from "./stock";

/**
 * BT E (D-775; docs/business-types/03-electronics.md, 13-electronics-installments.md "Used Grade A/B/C").
 *
 * `unit_photos`: the photos behind a used unit's grade (the scratch on the back, the battery screen), beside its serial row
 * and its `unit_grades` row. Each photo is an uploaded file (`files`, by id); at most eight live per unit, shown on the unit's
 * page and in the till's pick. A photo taken off is voided (`status`, `voided_at`, `voided_by`), never deleted.
 */

export const UNIT_PHOTO_STATUSES = ["active", "void"] as const;
export type UnitPhotoStatus = (typeof UNIT_PHOTO_STATUSES)[number];
export const UNIT_PHOTO_LIMIT = 8;

export const unitPhotos = table(
  "unit_photos",
  {
    _id: idPk(),
    serialId: idRef().notNull(),
    /** The uploaded file (`files._id`). */
    fileId: idRef().notNull(),
    caption: varchar({ length: 120 }),
    sort: smallint().notNull().default(0),
    status: text().$type<UnitPhotoStatus>().notNull().default("active"),
    addedBy: idRef(),
    voidedAt: at(),
    voidedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("unit_photos_status_check", sql`${t.status} in ('active', 'void')`),
    check("unit_photos_void_check", sql`(${t.status} = 'void') = (${t.voidedAt} is not null)`),
    index("unit_photos_serial_idx").on(t.serialId, t.sort),
    foreignKey({ name: "unit_photos_serial_id_fkey", columns: [t.serialId], foreignColumns: [stockSerials._id] }),
  ],
);
