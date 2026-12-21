import { mergeTags } from "@/lib/parties/contact";
import { foldName } from "@/lib/parties/search-keys";

/**
 * Two records for one person, and joining them (Customers audit, gap A).
 *
 * Pure and client-safe: the service (lib/customers/customer-merge.ts), the
 * import's preview and the screens read the same rules, and the tests read
 * them without a database.
 *
 * Same name: compared folded (lib/parties/search-keys.ts `foldName`), so case,
 * runs of spaces and accents on Latin letters do not make two names differ
 * ("hasan  MAHMUD" is "Hasan Mahmud", "José" is "Jose"). The folded name is
 * the first of the customer's stored `nameKeys`, so finding them is one
 * equality on that index.
 */

/** At most this many same-name customers are named when an add is held. */
export const SAME_NAME_LIMIT = 5;

/** The key two names are the same by; "" for a blank name (which matches nothing). */
export function sameNameKey(name: unknown): string {
  return foldName(name);
}

export function isSameName(a: unknown, b: unknown): boolean {
  const key = sameNameKey(a);
  return key !== "" && key === sameNameKey(b);
}

/** A customer named like the one being added, as the hold lists them. */
export interface SameNameMatch {
  id: string;
  name: string;
  phone: string;
  email: string;
  company: string;
  isActive: boolean;
}

/**
 * The candidates whose whole name folds to the same key (the index also finds
 * "Abdul Hasan Mahmud" by its "hasan mahmud" word key: not the same name),
 * active ones first, at most `limit`.
 */
export function pickSameNameMatches<T extends { name: string; isActive?: boolean }>(
  name: string,
  candidates: readonly T[],
  limit = SAME_NAME_LIMIT,
): T[] {
  const key = sameNameKey(name);
  if (!key) return [];
  return candidates
    .filter((candidate) => sameNameKey(candidate.name) === key)
    .sort((a, b) => Number(b.isActive !== false) - Number(a.isActive !== false))
    .slice(0, limit);
}

/** The 409 a held add answers with: `details.code` tells it from a phone or email conflict. */
export const SAME_NAME_CONFLICT = "same_name";

export function isSameNameHold(details: unknown): details is { code: typeof SAME_NAME_CONFLICT; matches: SameNameMatch[] } {
  return (
    typeof details === "object" &&
    details !== null &&
    (details as { code?: unknown }).code === SAME_NAME_CONFLICT &&
    Array.isArray((details as { matches?: unknown }).matches)
  );
}

// ---------------------------------------------------------------------------
// Merge
// ---------------------------------------------------------------------------

/** The contact fields a merge fills on the kept customer when theirs is blank. */
export const MERGE_FILLED_FIELDS = ["phone", "email", "company", "taxId"] as const;
type FilledField = (typeof MERGE_FILLED_FIELDS)[number];

export interface MergeContactSide {
  phone?: string | null;
  email?: string | null;
  company?: string | null;
  taxId?: string | null;
  address?: Record<string, unknown> | null;
  groupId?: string | null;
  tags?: readonly string[] | null;
}

export interface MergeContactPlan {
  /** Blank on the kept customer, taken from the dropped one. */
  fill: Partial<Record<FilledField, string>>;
  /** The dropped customer's address, when the kept one has none. */
  address: Record<string, unknown> | null;
  /** The dropped customer's group, when the kept one is in none. */
  groupId: string | null;
  /** Both customers' tags, the kept one's first (capped as any customer's tags are). */
  tags: string[];
  /** Whether the dropped customer's phone or email moves: it is cleared on them first (both are unique). */
  movesUniqueContact: boolean;
}

const filled = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const hasAddress = (address: Record<string, unknown> | null | undefined): address is Record<string, unknown> =>
  Boolean(address && Object.values(address).some((value) => filled(value)));

/**
 * What the kept customer looks like after a merge: their own values stay,
 * their blanks are filled from the dropped customer, the tags are joined.
 * Credit limit, payment terms and tax exemption are never taken from the
 * dropped customer (money and tax terms stay what was agreed with the kept one).
 */
export function planMergedContact(keep: MergeContactSide, drop: MergeContactSide): MergeContactPlan {
  const fill: MergeContactPlan["fill"] = {};
  for (const field of MERGE_FILLED_FIELDS) {
    if (!filled(keep[field]) && filled(drop[field])) fill[field] = drop[field]!.trim();
  }
  return {
    fill,
    address: !hasAddress(keep.address) && hasAddress(drop.address) ? { ...drop.address } : null,
    groupId: !keep.groupId && drop.groupId ? drop.groupId : null,
    tags: mergeTags(keep.tags ?? [], drop.tags ?? []),
    movesUniqueContact: Boolean(fill.phone || fill.email),
  };
}

/** The note left on the kept customer, in the business's records (English, as every signed note is typed). */
export function mergedNoteBody(drop: { name: string; phone?: string | null; email?: string | null }): string {
  const contact = [drop.phone, drop.email].filter(filled).join(", ");
  return contact ? `Merged from ${drop.name} (${contact})` : `Merged from ${drop.name}`;
}

/** Why a merge cannot run, before anything is read. */
export function mergeRefusal(keepId: string, dropId: string): string | null {
  if (!keepId || !dropId) return "Choose the two customers to merge";
  if (keepId === dropId) return "A customer cannot be merged into themselves";
  return null;
}

/**
 * The kinds of records a merge preview counts, by model. A model a later
 * session adds with a `ref: "Customer"` is still moved and counted, under
 * its own model name.
 */
export const MERGE_RECORD_KINDS: Record<string, string> = {
  Sale: "sales",
  SaleReturn: "returns",
  CustomerReceipt: "receipts",
  CustomerWriteOff: "writeOffs",
  CustomerNote: "notes",
  StoreCreditTransaction: "storeCredit",
  StoreCreditAccount: "storeCreditAccounts",
  LoyaltyTransaction: "loyalty",
  GiftCard: "giftCards",
  GiftCardTransaction: "giftCardTransfers",
  OpeningDue: "openingDues",
  Journal: "journals",
};

export function mergeRecordKind(model: string): string {
  return MERGE_RECORD_KINDS[model] ?? model;
}

// ---------------------------------------------------------------------------
// Archiving: what a customer leaves behind (single and bulk)
// ---------------------------------------------------------------------------

export interface ArchiveBalances {
  balances?: { loyaltyPoints?: number; storeCredit?: number; due?: number };
}

export interface ArchiveWarning {
  /** How many of them hold points / store credit / owe money, and how much in all. */
  points: { count: number; total: number };
  storeCredit: { count: number; total: number };
  /** Null when the viewer may not read what they owe (a generic line is shown instead). */
  due: { count: number; total: number } | null;
  /** Anything worth a confirmation: something held, something owed, or dues the viewer cannot see. */
  warn: boolean;
}

/**
 * What archiving these customers leaves behind. Nothing is lost by
 * archiving — points, credit and dues are kept — but while archived the
 * customer cannot be put on a sale to spend or pay them.
 */
export function archiveWarning(customers: readonly ArchiveBalances[], options: { duesReadable: boolean }): ArchiveWarning {
  const points = { count: 0, total: 0 };
  const storeCredit = { count: 0, total: 0 };
  const due = { count: 0, total: 0 };
  for (const customer of customers) {
    const held = Number(customer.balances?.loyaltyPoints ?? 0);
    if (held > 0) {
      points.count += 1;
      points.total += held;
    }
    const credit = Number(customer.balances?.storeCredit ?? 0);
    if (credit > 0) {
      storeCredit.count += 1;
      storeCredit.total += credit;
    }
    const owed = Number(customer.balances?.due ?? 0);
    if (options.duesReadable && owed > 0) {
      due.count += 1;
      due.total += owed;
    }
  }
  const dueView = options.duesReadable ? due : null;
  return {
    points,
    storeCredit,
    due: dueView,
    warn: points.count > 0 || storeCredit.count > 0 || (dueView ? dueView.count > 0 : customers.length > 0),
  };
}
