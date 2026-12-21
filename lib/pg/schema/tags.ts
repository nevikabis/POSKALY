import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, timestamps , table } from "../columns";
import { locations } from "./catalog";
import { TAG_EVENT_KINDS, TAG_KINDS, TAG_STATUSES, type TagEventKind, type TagKind, type TagStatus } from "../vocab/tags/tag-types";

/**
 * BT Wave 1 Lane S (D-778; docs/business-types/00-shared-foundations.md row "tags"): the shared tag registry of Gym, Laundry
 * and Hotel, a shared feature any shop may switch on (Settings → Inventory "Tags", plan feature `tags.codes`).
 *
 * - `tags`: one printed or encoded code per physical thing: a member's card, a garment's tag, a room's key, anything else.
 *   A tag names what it stands for by a subject type and id (a customer, a membership, a job line, a resource, a fixed
 *   asset…; Wave 2 adds its own subject types and their readers, core/tags/tag-subjects.ts) and keeps the subject's label as
 *   it was written, so a scan answers even when the subject's own module is off. The code is the shop's (`MC-000012`,
 *   `GT-000431`, `RK-000007`, `TG-000003`, taken inside the issuing transaction) or one typed in (a card already printed);
 *   unique per business whatever its status, so an old code never comes back as someone else's.
 *   Status: `active`; `replaced` by a reissue (the new tag names the old one in `replaces_id`, the old one the new one in
 *   `replaced_by_id`); `lost`; `retired`. Never deleted. One active tag per subject and kind.
 * - `tag_events`: what happened to a tag, append-only: issued, reissued, lost, retired, printed, scanned (a resolve that
 *   named the place it was read at).
 */

export { TAG_EVENT_KINDS, TAG_KINDS, TAG_STATUSES, type TagEventKind, type TagKind, type TagStatus } from "../vocab/tags/tag-types";

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const tags = table(
  "tags",
  {
    _id: idPk(),
    /** What is printed on it or encoded in it (barcode and QR carry the same text). Upper case, no spaces. */
    code: varchar({ length: 64 }).notNull(),
    kind: text().$type<TagKind>().notNull(),
    /** What it stands for: `customer`, `membership`, `job_line`, `resource`, `fixed_asset`, … (lower case, `_`). */
    subjectType: varchar({ length: 40 }).notNull(),
    /** The subject's id; null for a tag that stands for nothing recorded (`other`, a spare key). */
    subjectId: idRef(),
    /** The subject's name as it was when issued ("Rahim Uddin", "Shirt, blue", "Room 204"), for the label and a scan. */
    subjectLabel: varchar({ length: 200 }),
    status: text().$type<TagStatus>().notNull().default("active"),
    /** The branch it was issued at (a scan elsewhere still finds it). */
    locationId: idRef(),
    /** A reissue: the tag this one replaces; the replaced one names this in `replaced_by_id`. */
    replacesId: idRef(),
    replacedById: idRef(),
    /** The code came from the shop's numbering (true) or was typed in (false). */
    numbered: boolean().notNull().default(true),
    /** The prints made (a reprint adds one). */
    prints: integer().notNull().default(0),
    note: varchar({ length: 500 }),
    issuedBy: idRef(),
    /** When it stopped being active (replaced, lost or retired), by whom and why. */
    endedAt: at(),
    endedBy: idRef(),
    endReason: varchar({ length: 500 }),
    lastScannedAt: at(),
    ...timestamps(),
  },
  (t) => [
    check("tags_kind_check", oneOf(t.kind, TAG_KINDS)),
    check("tags_status_check", oneOf(t.status, TAG_STATUSES)),
    check("tags_code_check", sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_./:-]{0,63}$'`),
    check("tags_subject_type_check", sql`${t.subjectType} ~ '^[a-z][a-z_]{1,39}$'`),
    check("tags_prints_check", sql`${t.prints} >= 0`),
    check("tags_replaces_check", sql`${t.replacesId} is null or ${t.replacesId} <> ${t._id}`),
    check("tags_ended_check", sql`(${t.status} = 'active') = (${t.endedAt} is null)`),
    uniqueIndex("tags_code_key").on(t.code),
    uniqueIndex("tags_active_subject_key").on(t.kind, t.subjectType, t.subjectId).where(sql`${t.status} = 'active' and ${t.subjectId} is not null`),
    index("tags_subject_idx").on(t.subjectType, t.subjectId),
    index("tags_kind_status_idx").on(t.kind, t.status, t.createdAt.desc().nullsFirst()),
    foreignKey({ name: "tags_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "tags_replaces_id_fkey", columns: [t.replacesId], foreignColumns: [t._id] }),
    foreignKey({ name: "tags_replaced_by_id_fkey", columns: [t.replacedById], foreignColumns: [t._id] }),
  ],
);

export const tagEvents = table(
  "tag_events",
  {
    _id: idPk(),
    tagId: idRef().notNull(),
    kind: text().$type<TagEventKind>().notNull(),
    /** Where it happened (a scan's branch, a print's). */
    locationId: idRef(),
    /** A reissue's other tag (the new one on the old tag's row). */
    otherTagId: idRef(),
    /** A print job queued for it (core/printing/print-jobs.ts), when one was. */
    printJobId: idRef(),
    details: jsonb().$type<Record<string, unknown>>(),
    note: varchar({ length: 500 }),
    by: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("tag_events_kind_check", oneOf(t.kind, TAG_EVENT_KINDS)),
    index("tag_events_tag_idx").on(t.tagId, t.createdAt.desc().nullsFirst()),
    foreignKey({ name: "tag_events_tag_id_fkey", columns: [t.tagId], foreignColumns: [tags._id] }),
    foreignKey({ name: "tag_events_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
  ],
);
