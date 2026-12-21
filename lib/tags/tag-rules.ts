import { TAG_KINDS, type TagKind, type TagStatus } from "@/lib/pg/vocab/tags/tag-types";

/**
 * BT Wave 1 Lane S (D-778): the tag registry's pure rules (no database), shared by the service, the screens and the tests.
 *
 * A code is what the tag carries: upper case letters, digits and `_ . / : -`, at most 64, no spaces (a scanner's trailing
 * newline and spaces are dropped, letters raised). The shop's own codes are numbered per kind (`MC-000012` a member card,
 * `GT-000431` a garment tag, `RK-000007` a room key, `TG-000003` anything else); a code typed in (a card printed elsewhere)
 * keeps its own text. A subject type is lower case with `_` (`customer`, `job_line`, `garment`): Wave 2 adds its own.
 */

export { TAG_KINDS };
export type { TagKind, TagStatus };

/** The numbering prefix of each kind (`nextDocumentNumber`'s prefix; the counter is `tag:<kind>`). */
export const TAG_PREFIXES: Readonly<Record<TagKind, string>> = Object.freeze({
  member_card: "MC-",
  garment: "GT-",
  room_key: "RK-",
  other: "TG-",
});

/** The subject types core knows how to read (core/tags/tag-subjects.ts); Wave 2 registers more. */
export const CORE_TAG_SUBJECTS = ["customer", "membership", "job", "job_line", "resource", "fixed_asset", "product", "staff", "none"] as const;

export const MAX_TAG_CODE = 64;
export const MAX_BULK_TAGS = 200;
export const MAX_LABELS_PER_PRINT = 500;

const CODE_PATTERN = /^[A-Z0-9][A-Z0-9_./:-]{0,63}$/;
const SUBJECT_TYPE_PATTERN = /^[a-z][a-z_]{1,39}$/;

/** A scanned or typed code as stored: trimmed, inner spaces gone, upper case. Empty when nothing is left. */
export function normalizeTagCode(value: unknown): string {
  return String(value ?? "")
    .replace(/[\r\n\t]/g, "")
    .trim()
    .replace(/\s+/g, "")
    .toUpperCase();
}

export function isTagCode(value: string): boolean {
  return CODE_PATTERN.test(value);
}

export function isTagKind(value: unknown): value is TagKind {
  return typeof value === "string" && (TAG_KINDS as readonly string[]).includes(value);
}

export function isSubjectType(value: unknown): value is string {
  return typeof value === "string" && SUBJECT_TYPE_PATTERN.test(value);
}

export interface TagIssueInput {
  kind: TagKind;
  subjectType: string;
  subjectId?: string | null;
  subjectLabel?: string | null;
  /** A code already on the card (typed or scanned); absent: the shop's next number for the kind. */
  code?: string | null;
  locationId?: string | null;
  note?: string | null;
}

/** What is wrong with an issue, by field (empty: nothing). */
export function tagIssueProblems(input: TagIssueInput): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  if (!isTagKind(input.kind)) errors.kind = ["A member card, a garment tag, a room key or other"];
  if (!isSubjectType(input.subjectType)) errors.subjectType = ["What the tag stands for: lower case letters and _"];
  else if (input.subjectType !== "none" && !input.subjectId && !(input.subjectLabel ?? "").trim()) errors.subjectId = ["Name what the tag stands for"];
  if (input.code !== undefined && input.code !== null && input.code !== "") {
    const code = normalizeTagCode(input.code);
    if (!isTagCode(code)) errors.code = [`Letters, digits and - _ . / : only, at most ${MAX_TAG_CODE}`];
  }
  if (typeof input.subjectLabel === "string" && input.subjectLabel.trim().length > 200) errors.subjectLabel = ["At most 200 characters"];
  if (typeof input.note === "string" && input.note.trim().length > 500) errors.note = ["At most 500 characters"];
  return errors;
}

/** The statuses a tag may move to from `from` (a tag that is no longer active never comes back). */
export function tagCanEnd(from: TagStatus): boolean {
  return from === "active";
}

export type TagLabelFormat = "barcode" | "qr" | "both";
export const TAG_LABEL_FORMATS: readonly TagLabelFormat[] = ["barcode", "qr", "both"];

export interface TagLabel {
  code: string;
  /** The barcode's text (Code 128 carries the code as it is). */
  barcode: string | null;
  /** The QR's text: the code itself, so any scanner and the scan box read the same thing. */
  qr: string | null;
  /** The big line: the subject's label, else the kind. */
  title: string;
  /** The small line: the kind and the business's own note. */
  subtitle: string | null;
  kind: TagKind;
}

const KIND_TITLES: Readonly<Record<TagKind, string>> = Object.freeze({
  member_card: "Member card",
  garment: "Garment tag",
  room_key: "Room key",
  other: "Tag",
});

export function tagKindTitle(kind: TagKind): string {
  return KIND_TITLES[kind];
}

/** One label's lines for a tag (the print job's payload carries a list of these; the browser draws the same). */
export function tagLabelOf(tag: { code: string; kind: TagKind; subjectLabel: string | null; note?: string | null }, format: TagLabelFormat): TagLabel {
  return {
    code: tag.code,
    barcode: format === "qr" ? null : tag.code,
    qr: format === "barcode" ? null : tag.code,
    title: (tag.subjectLabel ?? "").trim() || tagKindTitle(tag.kind),
    subtitle: [tagKindTitle(tag.kind), (tag.note ?? "").trim()].filter(Boolean).join(" · ") || null,
    kind: tag.kind,
  };
}

/** The label job's payload (kind `label`, template `tag`), the copies of each label one after another. */
export function tagLabelPayload(labels: readonly TagLabel[], options: { format: TagLabelFormat; copies: number; size?: string | null }): Record<string, unknown> {
  const copies = Math.min(Math.max(Math.trunc(options.copies) || 1, 1), 10);
  return {
    template: "tag",
    format: options.format,
    size: options.size ?? "50x30mm",
    copies,
    labels: labels.flatMap((label) => Array.from({ length: copies }, () => label)),
  };
}
