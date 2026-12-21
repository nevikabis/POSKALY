/**
 * BT Wave 1 Lane S (D-778): the tag registry as the back office reads it (packages/contracts/src/routes/tags.ts), and the
 * small pure steps of its screens.
 */

export const TAG_KINDS = ["member_card", "garment", "room_key", "other"] as const;
export type TagKind = (typeof TAG_KINDS)[number];
export const TAG_STATUSES = ["active", "replaced", "lost", "retired"] as const;
export type TagStatus = (typeof TAG_STATUSES)[number];
export type TagLabelFormat = "barcode" | "qr" | "both";

export interface Tag {
  id: string;
  code: string;
  kind: TagKind;
  subjectType: string;
  subjectId: string | null;
  subjectLabel: string | null;
  status: TagStatus;
  locationId: string | null;
  locationName: string | null;
  replacesId: string | null;
  replacedById: string | null;
  numbered: boolean;
  prints: number;
  note: string | null;
  issuedAt: string;
  endedAt: string | null;
  endReason: string | null;
  lastScannedAt: string | null;
}

export interface TagSubject {
  type: string;
  id: string | null;
  label: string;
  detail: string | null;
  status: string | null;
  locationId: string | null;
  href: string | null;
  customerId: string | null;
}

export interface TagEvent {
  id: string;
  kind: "issued" | "reissued" | "lost" | "retired" | "printed" | "scanned";
  locationId: string | null;
  otherTagId: string | null;
  note: string | null;
  at: string;
}

export interface TagDetail extends Tag {
  events: TagEvent[];
  subject: TagSubject | null;
}

export interface TagResolution {
  code: string;
  found: boolean;
  tag: Tag | null;
  subject: TagSubject | null;
  active: boolean;
  current: Tag | null;
}

export interface TagLabel {
  code: string;
  barcode: string | null;
  qr: string | null;
  title: string;
  subtitle: string | null;
  kind: TagKind;
}

/** The subject types the issue form offers (Wave 2 issues its own from its screens). */
export const ISSUE_SUBJECTS = ["customer", "resource", "fixed_asset", "none"] as const;

/** The subject type that fits a kind by default. */
export function defaultSubjectOf(kind: TagKind): (typeof ISSUE_SUBJECTS)[number] {
  if (kind === "member_card") return "customer";
  if (kind === "room_key") return "resource";
  return "none";
}

/** A status's badge tone. */
export function tagStatusTone(status: TagStatus): "success" | "warning" | "danger" | "neutral" {
  if (status === "active") return "success";
  if (status === "lost") return "danger";
  if (status === "replaced") return "warning";
  return "neutral";
}

/** The ids picked for a bulk print, in the list's order. */
export function pickedIds(tags: readonly Pick<Tag, "id">[], picked: ReadonlySet<string>): string[] {
  return tags.filter((tag) => picked.has(tag.id)).map((tag) => tag.id);
}

/** What a scan says in one line ("Active · Rahim Uddin · Member card"). */
export function scanSummary(result: TagResolution, words: { notFound: string; active: string; ended: (status: TagStatus) => string; replacedBy: (code: string) => string }): string {
  if (!result.found || !result.tag) return words.notFound;
  const parts = [result.active ? words.active : words.ended(result.tag.status), result.subject?.label ?? result.tag.subjectLabel ?? ""].filter(Boolean);
  if (!result.active && result.current) parts.push(words.replacedBy(result.current.code));
  return parts.join(" · ");
}
