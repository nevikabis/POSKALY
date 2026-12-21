/**
 * BT Wave 1 Lane S (D-778): the words of the tag registry (`schema/tags.ts` re-exports them). Pure, so the web reaches them through
 * core's `tags/tag-rules` without the database schema.
 */

export const TAG_KINDS = ["member_card", "garment", "room_key", "other"] as const;
export type TagKind = (typeof TAG_KINDS)[number];
export const TAG_STATUSES = ["active", "replaced", "lost", "retired"] as const;
export type TagStatus = (typeof TAG_STATUSES)[number];
export const TAG_EVENT_KINDS = ["issued", "reissued", "lost", "retired", "printed", "scanned"] as const;
export type TagEventKind = (typeof TAG_EVENT_KINDS)[number];
