import { sql } from "drizzle-orm";
import { bigint, check, text, type AnyPgColumn } from "drizzle-orm/pg-core";
import { at, idRef, table } from "../columns";
import { users } from "./identity";

/**
 * Tables the app itself keeps, outside any business domain.
 *
 * Mongo model → table:
 * - Counter (models/counter.model.ts) → `counters`. The Mongo `_id` was the
 *   counter's name ("sale:SAL-"), not an ObjectId, so here it is `name`.
 */

/**
 * One row per numbered sequence (`<kind>:<prefix>`, lib/numbering.ts), holding
 * the last number given out. lib/pg/counters.ts moves it inside the caller's
 * transaction, so a rolled-back document gives its number back: the numbers
 * have no gaps, which a PostgreSQL `SEQUENCE` cannot promise
 * (docs/POSTGRESQL_MIGRATION.md §4.3).
 */
export const counters = table("counters", {
  name: text().primaryKey(),
  seq: bigint({ mode: "number" }).notNull().default(0),
});

/**
 * SVG logos and icons (RC-4, Posmic POS-056): the sanitized SVG of a logo or an
 * icon uploaded as one (lib/media-upload/vector-upload.ts). The picture itself
 * is the PNG drawn from it, in the bucket at `pngKey`: every record, receipt,
 * email, PDF and app icon reads that. This row is only what
 * `GET /api/media/vectors/<folder>.svg` serves, for a page's `<img>`.
 *
 * `folder` is the PNG key's random folder (`<milliseconds>-<128 random bits>`,
 * lib/storage/key.ts), so the vector's address is no easier to guess than the
 * PNG's, and the two are tied by it (lib/storage/vector-url.ts). Written once,
 * never changed; at most the upload's 512 KB.
 */
export const mediaVectors = table(
  "media_vectors",
  {
    folder: text().primaryKey(),
    pngKey: text().notNull(),
    svg: text().notNull(),
    uploadedBy: idRef().references((): AnyPgColumn => users.id, { name: "media_vectors_uploaded_by_fkey", onDelete: "set null" }),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    check("media_vectors_folder_check", sql`${t.folder} ~ '^[0-9]{1,16}-[0-9a-f]{32}$'`),
    check("media_vectors_svg_check", sql`octet_length(${t.svg}) between 1 and 524288`),
  ],
);
