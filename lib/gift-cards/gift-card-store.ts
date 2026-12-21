import "server-only";

import { eq, getColumns, sql, type SQLWrapper } from "drizzle-orm";
import { NotFoundError, uniqueViolationConstraint } from "@/lib/api/errors";
import type { GiftCardIssuePurpose, GiftCardSource } from "@/lib/gift-cards/gift-card-issue";
import type { GiftCardStatusLike } from "@/lib/gift-cards/gift-card-rules";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { giftCards, giftCardTransactions } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";

/**
 * What the gift card services share on PostgreSQL (lib/pg/schema/sales.ts
 * `gift_cards`, `gift_card_transactions`), where Mongoose did it for them:
 * the card and its rows in the shape the lean Mongo reads had (ids as
 * 24-character strings, a NULL column a field left out), the columns a read
 * names (never the code or the PIN's hash and lock unless it asks), and how a
 * write joins its caller's unit of work.
 */

export type GiftCardTransactionKind = "issue" | "reload" | "redeem" | "refund" | "void" | "expire";

/** An id as a caller has it: a string, or a value that writes one with `toHexString()`. */
export type IdLike = string | { toHexString(): string };

export interface GiftCardRecord {
  _id: string;
  number: string;
  /** Only when the read asked for it (`SECRET_COLUMNS`). */
  code?: string;
  last4: string;
  pinHash?: string;
  hasPin: boolean;
  pinFailedAttempts?: number;
  pinLockedUntil?: Date | null;
  pinLockouts?: number;
  currency: string;
  initialValue: number;
  balance: number;
  loaded: number;
  redeemed: number;
  status: GiftCardStatusLike;
  expiresAt?: Date | null;
  expiryReminderFor?: Date | null;
  issuedAt: Date;
  issuedBy?: string;
  issuedByName?: string;
  issuedSaleId?: string;
  issuedSaleNumber?: string;
  issuedSaleLineId?: string;
  source?: GiftCardSource;
  issuePurpose?: GiftCardIssuePurpose;
  importBatchId?: string;
  locationId?: string;
  customerId?: string | null;
  recipientEmail?: string;
  note?: string;
  lastUsedAt?: Date;
  voidedAt?: Date;
  voidedBy?: string;
  voidedByName?: string;
  voidReason?: string;
  blockedAt?: Date;
  blockedBy?: string;
  blockedByName?: string;
  blockReason?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface GiftCardTxRecord {
  _id: string;
  giftCardId: string;
  cardNumber: string;
  kind: GiftCardTransactionKind;
  amount: number;
  balanceAfter: number;
  currency: string;
  saleId?: string;
  saleNumber?: string;
  saleLineId?: string;
  returnId?: string;
  returnNumber?: string;
  locationId?: string;
  source?: GiftCardSource;
  /**
   * A manual void's answer (R12, G14): the customer whose store credit took
   * the balance, or null for income. Left out on every other row, and on a
   * void written before R12 (`store_credit_set` false), as Mongo left the
   * field out.
   */
  storeCreditCustomerId?: string | null;
  key: string;
  by?: string;
  byName?: string;
  note?: string;
  at: Date;
  createdAt: Date;
}

const {
  code: _code,
  pinHash: _pinHash,
  pinFailedAttempts: _pinFailedAttempts,
  pinLockedUntil: _pinLockedUntil,
  pinLockouts: _pinLockouts,
  ...cardColumns
} = getColumns(giftCards);

/** A card's columns but its secrets (Mongoose's `select: false`): what every read takes by default. */
export const CARD_COLUMNS = cardColumns;

/** The code: a read that must find, show or email it. */
export const CODE_COLUMNS = { code: giftCards.code } as const;

/** The PIN's hash and lock (`+pinHash +pinFailedAttempts +pinLockedUntil +pinLockouts`). */
export const PIN_COLUMNS = {
  pinHash: giftCards.pinHash,
  pinFailedAttempts: giftCards.pinFailedAttempts,
  pinLockedUntil: giftCards.pinLockedUntil,
  pinLockouts: giftCards.pinLockouts,
} as const;

/** Columns whose NULL a lean Mongo read showed as `null` (their default), not as a missing field. */
const NULL_KEPT = new Set(["customerId", "expiresAt", "expiryReminderFor", "pinLockedUntil"]);

function lean<T>(row: Record<string, unknown>, keep: ReadonlySet<string> = NULL_KEPT): T {
  const out: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(row)) {
    if (value === null && !keep.has(field)) continue;
    out[field] = value;
  }
  return out as T;
}

/** A `gift_cards` row (all or some of its columns) as the card record. */
export function toCardRecord(row: Record<string, unknown>): GiftCardRecord {
  return lean<GiftCardRecord>(row);
}

/** A `gift_card_transactions` row as the record; `store_credit_*` read back as Mongo wrote them. */
export function toTxRecord(row: typeof giftCardTransactions.$inferSelect): GiftCardTxRecord {
  const { storeCreditCustomerId, storeCreditSet, ...rest } = row;
  const record = lean<GiftCardTxRecord>(rest, new Set());
  if (storeCreditSet) record.storeCreditCustomerId = storeCreditCustomerId ?? null;
  return record;
}

// ---------------------------------------------------------------------------
// What the gift card hooks and tenders read of a sale: lib/sales's record as
// it hands it over, ids read through String().
// ---------------------------------------------------------------------------

/** A sale as a gift card row names it. */
export interface GiftCardSaleRef {
  _id: IdLike;
  number: string;
  locationId: IdLike;
}

/** A sale line's gift card (`sale_lines.gift_card`): the card a reload names, the email a code goes to, the cards once minted. */
export interface GiftCardLineCard {
  reloadCardId?: IdLike | null;
  recipientEmail?: string;
  cards?: Array<{ giftCardId: IdLike; number: string; last4: string; amount: number }>;
}

export interface GiftCardSaleLine {
  _id: IdLike;
  kind: string;
  qty: number;
  unitPrice: number;
  saleDiscount?: number;
  lineDiscount?: { amount?: number } | null;
  tax?: { tax: number } | null;
  giftCard?: GiftCardLineCard | null;
}

export interface GiftCardSale extends GiftCardSaleRef {
  customerId?: IdLike | null;
  currency: string;
  lines: GiftCardSaleLine[];
}

export interface GiftCardReturnRef {
  _id: IdLike;
  number: string;
}

export interface GiftCardReturn extends GiftCardReturnRef {
  lines: Array<{ kind: string; saleLineId: IdLike; qty: number }>;
}

/** The id `value` names, or null when it cannot be one (Mongo's `Types.ObjectId.isValid`, for a string). */
export function idOrNull(value: IdLike | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const id = String(value);
  return isValidId(id) ? id.toLowerCase() : null;
}

/** As `idOrNull`, for an id that must be one: a card, a sale, a customer. */
export function requireId(value: IdLike | null | undefined, what = "Gift card"): string {
  const id = idOrNull(value);
  if (!id) throw new NotFoundError(what);
  return id;
}

/**
 * How a gift card or loyalty write joins its caller's unit of work: `tx`,
 * the caller's transaction (lib/pg/transaction.ts).
 */
export interface InTx {
  tx?: Tx | null;
}

/**
 * The caller's transaction, for a write that must commit with it (a sale,
 * return or void). A caller without one is a bug: nothing is written.
 */
export function requireTx(options: InTx): Tx {
  if (options.tx) return options.tx;
  throw new Error("A gift card or loyalty write must run in its caller's transaction (tx)");
}

/** The caller's transaction for a read when it has one, else the pool. */
export function readerOf(options?: InTx | null): Executor {
  return options?.tx ?? getDb();
}

/** A gift card row by its key (a retried write finds its row and moves nothing). */
export async function findTxByKey(key: string, executor: Executor): Promise<GiftCardTxRecord | null> {
  const [row] = await executor.select().from(giftCardTransactions).where(eq(giftCardTransactions.key, key)).limit(1);
  return row ? toTxRecord(row) : null;
}

/** A card by id, without its secrets. */
export async function findCard(id: string, executor: Executor, options: { forUpdate?: boolean } = {}): Promise<GiftCardRecord | null> {
  const query = executor.select(CARD_COLUMNS).from(giftCards).where(eq(giftCards._id, id)).limit(1);
  const [row] = options.forUpdate ? await query.for("update") : await query;
  return row ? toCardRecord(row) : null;
}

export type NewGiftCardTx = Omit<typeof giftCardTransactions.$inferInsert, "_id" | "createdAt" | "storeCreditCustomerId" | "storeCreditSet"> & {
  /** A manual void's answer: written (`store_credit_set`) only when given, null included. */
  storeCreditCustomerId?: string | null;
};

/** Append one row (append-only: the trigger refuses an UPDATE or DELETE). Mongoose trimmed its strings. */
export async function insertTx(values: NewGiftCardTx, tx: Executor): Promise<GiftCardTxRecord> {
  const { storeCreditCustomerId, ...rest } = values;
  const [row] = await tx
    .insert(giftCardTransactions)
    .values({
      ...rest,
      cardNumber: rest.cardNumber.trim(),
      key: rest.key.trim(),
      ...(rest.byName ? { byName: rest.byName.trim() } : {}),
      ...(rest.note ? { note: rest.note.trim() } : {}),
      at: rest.at ?? new Date(),
      ...(storeCreditCustomerId !== undefined ? { storeCreditCustomerId, storeCreditSet: true } : {}),
    })
    .returning();
  return toTxRecord(row!);
}

/**
 * The unique index a duplicate-key error tripped on, as Mongo's `keyPattern`
 * named its field (`key`, `code`, `number`); null when it was not one.
 */
export function duplicateKeyOn(error: unknown): "key" | "code" | "number" | "unknown" | null {
  const constraint = uniqueViolationConstraint(error);
  if (constraint === null) return null;
  if (constraint === "gift_card_transactions_key_key") return "key";
  if (constraint === "gift_cards_code_key") return "code";
  if (constraint === "gift_cards_number_key") return "number";
  return "unknown";
}

/** `round(column + amount, places)`: a balance moved and rounded to the currency in one write (Mongo's `roundedIncrements`). */
export function roundedAdd(column: SQLWrapper, amount: number, places: number) {
  return sql`round(${column} + ${amount}::numeric, ${places}::int)`;
}

/** Strings as Mongoose's setters left them (`trim`, `lowercase`), or undefined for an empty one. */
export function trimmed(value: string | null | undefined): string | undefined {
  const text = value?.trim();
  return text ? text : undefined;
}
