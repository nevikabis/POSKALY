import "server-only";

import { and, count, desc, eq, gt, gte, inArray, isNull, lt, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { sameInstant } from "@/lib/access/pg-helpers";
import { postGiftCardSafely } from "@/lib/accounting/post-events";
import { ConflictError, NotFoundError, RateLimitError, ValidationError } from "@/lib/api/errors";
import { dayEnd, isDay, resolveTimeZone } from "@/lib/dates/business-time";
import { generateGiftCardCode, generateGiftCardPin, hashGiftCardPin, verifyGiftCardPin, GIFT_CARD_PIN_PATTERN } from "@/lib/gift-cards/gift-card-codes";
import {
  effectiveGiftCardStatus,
  formatGiftCardCode,
  GIFT_CARD_BLOCK_REASON_MAX,
  giftCardAmountProblem,
  giftCardExpiry,
  giftCardExtensionProblem,
  giftCardPastExpiry,
  giftCardPinLock,
  giftCardVoidableByHand,
  GIFT_CARD_EXTEND_REASON,
  GIFT_CARD_NOTE_MAX,
  GIFT_CARD_PIN_LOCK_STEPS_MS,
  MAX_GIFT_CARDS_PER_SALE,
  normalizeGiftCardCode,
  type GiftCardStatusLike,
} from "@/lib/gift-cards/gift-card-rules";
import {
  CARD_COLUMNS,
  CODE_COLUMNS,
  findCard,
  findTxByKey,
  idOrNull,
  insertTx,
  PIN_COLUMNS,
  readerOf,
  requireId,
  requireTx,
  roundedAdd,
  toCardRecord,
  toTxRecord,
  trimmed,
  type GiftCardRecord,
  type GiftCardReturn,
  type GiftCardReturnRef,
  type GiftCardSale,
  type GiftCardSaleLine,
  type GiftCardSaleRef,
  type GiftCardTransactionKind,
  type GiftCardTxRecord,
  type IdLike,
  type InTx,
  type NewGiftCardTx,
} from "@/lib/gift-cards/gift-card-store";
import { currencyPriceScale, quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { customers, giftCards, giftCardTransactions, saleLines } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { checkRateLimit } from "@/lib/rate-limit";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { effectiveGiftCardSettings, type GiftCardSettings } from "@/lib/settings/sections/gift-cards";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { issueStoreCredit } from "@/lib/store-credit/store-credit";
import type { GiftCardIssuePurpose, GiftCardSource } from "@/lib/gift-cards/gift-card-issue";

export type { GiftCardTransactionKind } from "@/lib/gift-cards/gift-card-store";

/**
 * Gift cards (L1, PLAN §4.3-ক): sold at the till as a `gift_card` line (the
 * card is minted when the sale commits), reloaded the same way, spent as the
 * `gift_card` tender in part or in full, blocked when lost or stolen (R2),
 * voided by hand while unspent or once blocked, taken back with the sale or
 * return that sold them, and, past their date, emptied by breakage when the
 * business books it (R7, lib/gift-cards/gift-card-expiry.ts).
 *
 * Money rules, each tested against the database:
 * - a balance moves ONLY by a conditional update here, added and rounded to
 *   the currency in one write (a bare float add left 14.729999999999997,
 *   which the next `balance >= 14.73` refused), in the same
 *   transaction as its `gift_card_transactions` row; a redemption's condition
 *   is `balance >= amount` on a live card, so two tills spending the same
 *   card at once settle once and the other is refused (PostgreSQL's
 *   REPEATABLE READ: the second's update fails with a serialization failure,
 *   and its rerun finds the balance gone);
 * - every row has a `key`; a retried write finds its row and moves nothing;
 * - a code is never logged, never stored on a sale or a transaction, never
 *   read unless a query names it (`CODE_COLUMNS`); screens show the number
 *   and the last four;
 * - code lookups are rate-limited per person (`GIFT_CARD_LOOKUP_LIMITS`).
 *
 * A write inside a sale's, return's or void's transaction takes its `tx`
 * (lib/gift-cards/gift-card-store.ts `InTx`).
 *
 * Accounting (G1, D-E20) posts at the lines marked `// accounting:`.
 */

export interface GiftCardActor {
  id: string;
  name?: string;
}

export interface GiftCardView {
  id: string;
  number: string;
  last4: string;
  currency: string;
  initialValue: number;
  balance: number;
  loaded: number;
  redeemed: number;
  status: GiftCardStatusLike;
  expiresAt: string | null;
  issuedAt: string;
  issuedByName: string;
  issuedSaleId: string | null;
  issuedSaleNumber: string | null;
  /** Sold on a sale, issued from the back office, or imported (R6). */
  source: GiftCardSource;
  issuePurpose: GiftCardIssuePurpose | null;
  customerId: string | null;
  hasPin: boolean;
  recipientEmail: string | null;
  note: string;
  lastUsedAt: string | null;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
  /** A manager may still void it: unspent and live, or blocked (R2) while its date has not passed. */
  voidable: boolean;
}

/**
 * The till's view of a looked-up card (R12, G12): what paying or reloading
 * needs, for a caller without `gift_cards.manage` (a cashier). Not who it was
 * sent to, its note, its buyer, nor the staff names and reasons on it.
 */
export type GiftCardTillView = Omit<GiftCardView, "recipientEmail" | "note" | "customerId" | "issuedByName" | "voidedByName" | "voidReason">;

export function toGiftCardTillView(card: CardDoc, now = new Date()): GiftCardTillView {
  const { recipientEmail: _email, note: _note, customerId: _customer, issuedByName: _by, voidedByName: _voidedBy, voidReason: _why, ...view } = toGiftCardView(card, now);
  return view;
}

/**
 * A row of a customer's Gift cards tab for a caller with `customers.view`
 * alone (R12, G12): number, last four, status, balance and expiry. The full
 * row (`GiftCardView` and the buyer's name) is `gift_cards.manage`'s.
 */
export interface GiftCardSummaryRow {
  id: string;
  number: string;
  last4: string;
  currency: string;
  status: GiftCardStatusLike;
  balance: number;
  expiresAt: string | null;
}

export function toGiftCardSummaryRow(card: Pick<CardDoc, "_id" | "number" | "last4" | "currency" | "status" | "balance" | "expiresAt">, now = new Date()): GiftCardSummaryRow {
  return {
    id: String(card._id),
    number: card.number,
    last4: card.last4,
    currency: card.currency,
    status: effectiveGiftCardStatus(card, now),
    balance: card.balance,
    expiresAt: iso(card.expiresAt),
  };
}

export interface GiftCardTxRow {
  id: string;
  giftCardId: string;
  cardNumber: string;
  kind: GiftCardTransactionKind;
  amount: number;
  balanceAfter: number;
  currency: string;
  saleId: string | null;
  saleNumber: string | null;
  returnId: string | null;
  returnNumber: string | null;
  /** An issue row's origin (R6); null on a sale's. */
  source: GiftCardSource | null;
  byName: string;
  note: string;
  at: string;
}

type CardDoc = GiftCardRecord;
type TxDoc = GiftCardTxRecord;

/**
 * A card's PIN: this many wrong guesses, then refused for the lock (Q1). The
 * code limits above are per person; a PIN check counted nothing, so whoever
 * held a card's code and a till could try all 10 000 four-digit PINs in about
 * an hour (the sale route allows 2 000 requests a quarter hour). The first
 * lock is GIFT_CARD_PIN_LOCK_MS; locks in a row grow to an hour, then a day
 * (R12, G17: `giftCardPinLock`).
 */
export const MAX_FAILED_GIFT_CARD_PINS = 5;
export const GIFT_CARD_PIN_LOCK_MS = GIFT_CARD_PIN_LOCK_STEPS_MS[0];

/** Per person, per 15 minutes: every code looked up, and the ones that matched no card. */
export const GIFT_CARD_LOOKUP_LIMITS = { windowMs: 15 * 60 * 1000, lookups: 30, misses: 10 } as const;

const idOf = (value: IdLike): string => requireId(value);

const iso = (value: Date | string | null | undefined) => (value ? new Date(value).toISOString() : null);

export function toGiftCardView(card: CardDoc, now = new Date()): GiftCardView {
  const status = effectiveGiftCardStatus(card, now);
  return {
    id: String(card._id),
    number: card.number,
    last4: card.last4,
    currency: card.currency,
    initialValue: card.initialValue,
    balance: card.balance,
    loaded: card.loaded,
    redeemed: card.redeemed ?? 0,
    status,
    expiresAt: iso(card.expiresAt),
    issuedAt: new Date(card.issuedAt).toISOString(),
    issuedByName: card.issuedByName ?? "",
    issuedSaleId: card.issuedSaleId ? String(card.issuedSaleId) : null,
    issuedSaleNumber: card.issuedSaleNumber ?? null,
    source: card.source ?? "sale",
    issuePurpose: card.issuePurpose ?? null,
    customerId: card.customerId ? String(card.customerId) : null,
    hasPin: Boolean(card.hasPin),
    recipientEmail: card.recipientEmail ?? null,
    note: card.note ?? "",
    lastUsedAt: iso(card.lastUsedAt),
    voidedAt: iso(card.voidedAt),
    voidedByName: card.voidedByName ?? null,
    voidReason: card.voidReason ?? null,
    voidable: giftCardVoidableByHand(card, now),
  };
}

export function toGiftCardTxRow(row: TxDoc): GiftCardTxRow {
  return {
    id: String(row._id),
    giftCardId: String(row.giftCardId),
    cardNumber: row.cardNumber,
    kind: row.kind,
    amount: row.amount,
    balanceAfter: row.balanceAfter,
    currency: row.currency,
    saleId: row.saleId ? String(row.saleId) : null,
    saleNumber: row.saleNumber ?? null,
    returnId: row.returnId ? String(row.returnId) : null,
    returnNumber: row.returnNumber ?? null,
    source: row.source ?? null,
    byName: row.byName ?? "",
    note: row.note ?? "",
    at: new Date(row.at).toISOString(),
  };
}

/**
 * The settings the gift card rules read, by shape (lib/settings/settings-store.ts).
 */
export interface GiftCardSettingsSource {
  general?: { defaultCurrency?: string | null; timezone?: string | null } | null;
  giftCards?: unknown;
}

/**
 * The settings the rules obey: while gift cards are switched off (2026-10-27,
 * lib/gift-cards/gift-card-switch.ts) nothing is sold, reloaded or taken
 * (`effectiveGiftCardSettings`); `featureEnabled` says which.
 */
export async function readGiftCardSettings(
  settings?: GiftCardSettingsSource,
): Promise<{ giftCards: GiftCardSettings; currency: string; timeZone: string }> {
  const data = settings ?? (await getSettingsLean());
  return {
    giftCards: effectiveGiftCardSettings((data as { giftCards?: unknown }).giftCards),
    currency: (data.general?.defaultCurrency || "USD").toUpperCase(),
    // R7: a card's date is the end of a business day, on the business's clock.
    timeZone: resolveTimeZone(data.general?.timezone),
  };
}

const writeTx = (values: NewGiftCardTx, tx: Executor): Promise<TxDoc> => insertTx(values, tx);

const actorFields = (actor?: GiftCardActor | null) => (actor ? { by: actor.id, byName: actor.name } : {});

const notPastExpiry = (now: Date): SQL => or(isNull(giftCards.expiresAt), gt(giftCards.expiresAt, now))!;

/** A card a till may spend or reload: not void, not blocked (R2), not past its date. */
const liveCard = (now: Date): SQL => and(inArray(giftCards.status, ["active", "redeemed"]), notPastExpiry(now))!;

/**
 * A card money may be given back to (a return's or a void's refund of a
 * redemption): a live card, or a blocked one (R2) — the money is still owed
 * to whoever holds the card, and it stays blocked until a manager decides.
 * `expired` is a card breakage emptied (R7): it is past its date, so this
 * filter takes it only once its date has been moved on (a return onto an
 * expired card extends it, gift card audit R5).
 */
const owedCard = (now: Date): SQL => and(inArray(giftCards.status, ["active", "redeemed", "blocked", "expired"]), notPastExpiry(now))!;

/**
 * A refund's status write, alongside its increments: a spent card is live
 * again, and so is one breakage emptied (R7: the refund's own journal credits
 * the liability with what it puts back, so the books and Σ balances stay
 * equal); a blocked card stays blocked.
 */
const STATUS_AFTER_REFUND = sql<GiftCardStatusLike>`case when ${giftCards.status} = 'blocked' then 'blocked' else 'active' end`;

const BLOCKED_MESSAGE = "This gift card is blocked";

/** A card's `balance`, `loaded` and `redeemed` moved by `amounts` and rounded to the currency, in one write. */
function moved(amounts: Partial<Record<"balance" | "loaded" | "redeemed", number>>, currency: string) {
  const places = currencyPriceScale(currency);
  const set: Partial<Record<"balance" | "loaded" | "redeemed", SQL>> = {};
  for (const [field, amount] of Object.entries(amounts) as Array<["balance" | "loaded" | "redeemed", number]>) {
    set[field] = roundedAdd(giftCards[field], amount, places);
  }
  return set;
}

// ---------------------------------------------------------------------------
// Looking a code up
// ---------------------------------------------------------------------------

/** A lookup refused for going over the limit: the route words it in the page's language. */
export class GiftCardLookupLimitedError extends RateLimitError {
  constructor(retryAfter: number) {
    super(`Too many gift card lookups. Wait ${Math.max(1, Math.ceil(retryAfter / 60))} minutes, then try again.`, retryAfter);
  }
}

async function countLookup(actorId: string, bucket: "lookups" | "misses"): Promise<void> {
  const result = await checkRateLimit(`gift-card:${bucket}:${actorId}`, {
    windowMs: GIFT_CARD_LOOKUP_LIMITS.windowMs,
    max: GIFT_CARD_LOOKUP_LIMITS[bucket],
  });
  if (!result.allowed) throw new GiftCardLookupLimitedError(result.resetIn);
}

/**
 * The card a typed or scanned code names, counted against the person's
 * limits (every lookup, and every miss on its own, tighter, limit). Throws
 * NotFoundError for no card; never echoes the code.
 */
export async function lookupGiftCardByCode(
  code: unknown,
  actor: GiftCardActor,
  options: { withPin?: boolean; tx?: Tx | null; countLookup?: boolean } = {},
): Promise<CardDoc> {
  if (options.countLookup !== false) await countLookup(actor.id, "lookups");
  const normalized = normalizeGiftCardCode(code);
  const [row] =
    normalized.length >= 8
      ? await readerOf(options)
          .select(options.withPin ? { ...CARD_COLUMNS, pinHash: giftCards.pinHash } : CARD_COLUMNS)
          .from(giftCards)
          .where(eq(giftCards.code, normalized))
          .limit(1)
      : [];
  if (!row) {
    await countLookup(actor.id, "misses");
    throw new NotFoundError("Gift card");
  }
  return toCardRecord(row);
}

type PinState = Pick<CardDoc, "pinHash" | "pinFailedAttempts" | "pinLockedUntil" | "pinLockouts">;

const pinNotLocked = (now: Date): SQL => or(isNull(giftCards.pinLockedUntil), lte(giftCards.pinLockedUntil, now))!;

/** The PIN that was checked: a write after the check holds only while the card still has it. */
const samePinHash = (pinHash: string | undefined): SQL => (pinHash ? eq(giftCards.pinHash, pinHash) : isNull(giftCards.pinHash));

/**
 * Lock a PIN whose tries are all used up, for as long as the locks before it
 * say (R12, G17: `giftCardPinLock`). Conditional on the tries still being used
 * up and no lock standing, so the two writers that may race here (the guess
 * that used the last try, and one refused while it was being checked) lock it
 * once and count it once.
 */
async function lockGiftCardPin(filter: SQL, state: PinState, now: Date): Promise<void> {
  const lock = giftCardPinLock({ lockouts: state.pinLockouts, lockedUntil: state.pinLockedUntil, now });
  await getDb()
    .update(giftCards)
    .set({ pinFailedAttempts: 0, pinLockedUntil: lock.until, pinLockouts: lock.lockouts })
    .where(and(filter, gte(giftCards.pinFailedAttempts, MAX_FAILED_GIFT_CARD_PINS), pinNotLocked(now)));
}

/**
 * One PIN guess on a card: claimed in one conditional update before it is
 * checked (a burst of guesses cannot all slip under a count read once), given
 * back when right; the claim that uses up the last try locks the PIN, each
 * lock in a row longer than the last (R12, G17).
 */
async function checkGiftCardPin(card: CardDoc, pin: string, now: Date): Promise<"ok" | "wrong" | "locked"> {
  const id = String(card._id);
  const [claimedRow] = await getDb()
    .update(giftCards)
    .set({ pinFailedAttempts: sql`${giftCards.pinFailedAttempts} + 1` })
    .where(and(eq(giftCards._id, id), lt(giftCards.pinFailedAttempts, MAX_FAILED_GIFT_CARD_PINS), pinNotLocked(now)))
    .returning(PIN_COLUMNS);
  const claimed = claimedRow ? toCardRecord(claimedRow) : null;
  if (!claimed) {
    // Every try is claimed and no lock stands (guesses in flight, or one that died mid-way): lock now.
    const [stateRow] = await getDb().select(PIN_COLUMNS).from(giftCards).where(eq(giftCards._id, id)).limit(1);
    if (stateRow) await lockGiftCardPin(eq(giftCards._id, id), toCardRecord(stateRow), now);
    return "locked";
  }
  // The writes after the check hold only for the PIN that was checked: a manager's new PIN set
  // meanwhile is neither locked by guesses at the old one nor unlocked by it (as the operator PIN).
  const samePin = and(eq(giftCards._id, id), samePinHash(claimed.pinHash))!;
  if (await verifyGiftCardPin(pin, claimed.pinHash)) {
    await getDb().update(giftCards).set({ pinFailedAttempts: 0, pinLockedUntil: null, pinLockouts: 0 }).where(samePin);
    return "ok";
  }
  if (Number(claimed.pinFailedAttempts ?? 0) >= MAX_FAILED_GIFT_CARD_PINS) await lockGiftCardPin(samePin, claimed, now);
  return "wrong";
}

/**
 * The balance dialog: what a code holds, and whether it can be spent now. A
 * manager (`full`, `gift_cards.manage`) gets the whole card; a till the till
 * view (R12, G12).
 */
export async function giftCardBalance(code: unknown, actor: GiftCardActor, options: { full: true }): Promise<GiftCardView>;
export async function giftCardBalance(code: unknown, actor: GiftCardActor, options?: { full?: boolean }): Promise<GiftCardTillView>;
export async function giftCardBalance(code: unknown, actor: GiftCardActor, options: { full?: boolean } = {}): Promise<GiftCardView | GiftCardTillView> {
  const card = await lookupGiftCardByCode(code, actor);
  return options.full ? toGiftCardView(card) : toGiftCardTillView(card);
}

/**
 * Whether a looked-up card can pay `amount` now (the tender's validate):
 * live, PIN right when it has one, balance enough. Returns the reason, or null.
 */
export async function giftCardSpendProblem(card: CardDoc, params: { amount: number; pin?: unknown; now?: Date }): Promise<string | null> {
  const status = effectiveGiftCardStatus(card, params.now ?? new Date());
  if (status === "void") return "This gift card was voided";
  // Before the PIN: a blocked card burns no tries, and says why whoever holds it cannot pay.
  if (status === "blocked") return BLOCKED_MESSAGE;
  if (status === "expired") return "This gift card has expired";
  if (card.hasPin) {
    const pin = String(params.pin ?? "").trim();
    if (!pin) return "Enter the gift card's PIN";
    const verdict = await checkGiftCardPin(card, pin, params.now ?? new Date());
    if (verdict === "locked") return "Too many wrong PINs for this gift card. Try again later, or ask a manager to give it a new PIN.";
    if (verdict === "wrong") return "The PIN is not right";
  }
  if (!(card.balance > 0)) return "This gift card has nothing left on it";
  if (quantizeToCurrency(params.amount, card.currency) > card.balance + 1e-9) {
    return `This gift card holds ${card.balance} ${card.currency}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Selling and reloading (a sale hook)
// ---------------------------------------------------------------------------

/** Codes and PINs minted by a sale, handed to the till's answer (never stored in the clear but on the card). */
export interface MintedGiftCard {
  giftCardId: string;
  number: string;
  code: string;
  pin: string | null;
  amount: number;
  expiresAt: string | null;
}

const MINTED_KEY = "__posifyMintedGiftCards";
const MINTED_TTL_MS = 10 * 60 * 1000;
type MintedStore = Map<string, { at: number; cards: MintedGiftCard[] }>;

function mintedStore(): MintedStore {
  const holder = globalThis as unknown as Record<string, MintedStore | undefined>;
  return (holder[MINTED_KEY] ??= new Map());
}

/** Keeps new cards' codes for their answer a while: a sale's id, or R6's issue and import keys. */
export function stashMinted(saleId: string, cards: MintedGiftCard[]): void {
  const store = mintedStore();
  const now = Date.now();
  for (const [key, entry] of store) if (now - entry.at > MINTED_TTL_MS) store.delete(key);
  store.set(saleId, { at: now, cards });
}

/** The codes a sale just minted, without taking them (the email after the sale commits). */
export function peekMintedGiftCards(saleId: string): MintedGiftCard[] {
  const entry = mintedStore().get(saleId);
  return entry && Date.now() - entry.at <= MINTED_TTL_MS ? entry.cards : [];
}

/**
 * The codes (and PINs) a sale just minted, taken: gone after this read (the
 * demo's history keeps them in its own report). Ten minutes at most either
 * way; a manager can show a code again (`revealGiftCardCode`) and give a card
 * a new PIN (`resetGiftCardPin`).
 */
export function takeMintedGiftCards(saleId: string): MintedGiftCard[] {
  const store = mintedStore();
  const entry = store.get(saleId);
  store.delete(saleId);
  return entry && Date.now() - entry.at <= MINTED_TTL_MS ? entry.cards : [];
}

/** A card a sale minted whose code its answer does not carry: the till names it for a manager to show again. */
export interface GiftCardCodeWithheld {
  giftCardId: string;
  number: string;
  last4: string;
}

/** The cards a sale minted (not the ones it reloaded), as its lines keep them. */
function cardsMintedBy(sale: { lines: GiftCardSaleLine[] }): GiftCardCodeWithheld[] {
  return sale.lines
    .filter((line) => line.kind === "gift_card" && !line.giftCard?.reloadCardId)
    .flatMap((line) => line.giftCard?.cards ?? [])
    .map((entry) => ({ giftCardId: String(entry.giftCardId), number: entry.number, last4: entry.last4 }));
}

/**
 * The till's sale answer: the codes (and PINs) of the cards this sale
 * minted, in their printed form, for the receipt and the sale-complete
 * screen. Read, not taken: when the till's first answer is lost on the way
 * back it sends the sale again (`replayed`), and the cashier who rang it gets
 * the codes again while this process keeps them (`MINTED_TTL_MS`). Anyone
 * else, or a replay after that, gets `giftCardCodesWithheld` instead — the
 * cards' numbers and last four — so the till can say a manager must show the
 * code again and give a new PIN.
 */
export async function giftCardSecretsForSaleAnswer(
  sale: { _id: IdLike; lines: GiftCardSaleLine[]; cashierId: IdLike },
  params: { replayed: boolean; operatorId: string; settings?: GiftCardSettingsSource },
): Promise<{ giftCardSecrets?: MintedGiftCard[]; giftCardCodesWithheld?: GiftCardCodeWithheld[] }> {
  const cards = cardsMintedBy(sale);
  if (cards.length === 0) return {};
  const mayRead = !params.replayed || String(sale.cashierId) === params.operatorId;
  const minted = mayRead ? peekMintedGiftCards(String(sale._id)) : [];
  const shown = new Set(minted.map((card) => card.giftCardId));
  const withheld = cards.filter((card) => !shown.has(card.giftCardId));
  const answer: { giftCardSecrets?: MintedGiftCard[]; giftCardCodesWithheld?: GiftCardCodeWithheld[] } = {};
  if (minted.length > 0) {
    const { giftCards } = await readGiftCardSettings(params.settings);
    answer.giftCardSecrets = minted.map((card) => ({ ...card, code: formatGiftCardCode(card.code, giftCards.codeFormat) }));
  }
  if (withheld.length > 0) answer.giftCardCodesWithheld = withheld;
  return answer;
}

export async function uniqueCode(settings: GiftCardSettings, executor: Executor): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = generateGiftCardCode(settings.codeFormat);
    const [taken] = await executor.select({ _id: giftCards._id }).from(giftCards).where(eq(giftCards.code, code)).limit(1);
    if (!taken) return code;
  }
  throw new ConflictError("Could not make a new gift card code; try again");
}

/**
 * Mint one card inside the caller's transaction: a random unique code, a PIN
 * when the business asks for one, the default expiry, and its `issue` row.
 * Idempotent on `key` (a retried sale mints nothing twice).
 */
async function mintGiftCard(params: {
  amount: number;
  currency: string;
  settings: GiftCardSettings;
  sale: GiftCardSaleRef & { customerId?: IdLike | null };
  line: Pick<GiftCardSaleLine, "_id">;
  recipientEmail?: string;
  key: string;
  actor?: GiftCardActor | null;
  now: Date;
  timeZone: string;
  tx: Tx;
}): Promise<{ card: CardDoc; minted: MintedGiftCard | null }> {
  const { tx, now } = params;
  const existing = await findTxByKey(params.key, tx);
  if (existing) {
    const card = await findCard(existing.giftCardId, tx);
    if (!card) throw new NotFoundError("Gift card");
    return { card, minted: null };
  }
  const code = await uniqueCode(params.settings, tx);
  const pin = params.settings.pinRequired ? generateGiftCardPin(params.settings.pinLength) : null;
  const number = await nextDocumentNumberFor("giftCard", { seedFrom: { column: giftCards.number }, tx });
  const expiresAt = giftCardExpiry(params.settings, now, params.timeZone);
  const recipientEmail = trimmed(params.recipientEmail)?.toLowerCase();
  const [created] = await tx
    .insert(giftCards)
    .values({
      number: number.trim(),
      code,
      last4: code.slice(-4),
      ...(pin ? { pinHash: await hashGiftCardPin(pin), hasPin: true } : { hasPin: false }),
      currency: params.currency,
      initialValue: params.amount,
      balance: params.amount,
      loaded: params.amount,
      redeemed: 0,
      status: "active",
      expiresAt,
      issuedAt: now,
      ...(params.actor ? { issuedBy: params.actor.id, issuedByName: trimmed(params.actor.name) } : {}),
      issuedSaleId: String(params.sale._id),
      issuedSaleNumber: params.sale.number,
      issuedSaleLineId: String(params.line._id),
      locationId: String(params.sale.locationId),
      customerId: idOrNull(params.sale.customerId),
      ...(recipientEmail ? { recipientEmail } : {}),
    })
    .returning(CARD_COLUMNS);
  const card = toCardRecord(created!);
  await writeTx(
    {
      giftCardId: card._id,
      cardNumber: number,
      kind: "issue",
      amount: params.amount,
      balanceAfter: params.amount,
      currency: params.currency,
      saleId: String(params.sale._id),
      saleNumber: params.sale.number,
      saleLineId: String(params.line._id),
      locationId: String(params.sale.locationId),
      key: params.key,
      ...actorFields(params.actor),
      at: now,
    },
    tx,
  );
  // accounting: gift_card_issue (Dr the sale's tenders / Cr gift_card_liability, at amount; the sale's gift card line is not revenue)
  // G1: the sale's journal credits gift_card_liability for the line (postings.ts saleJournal): posts nothing by itself.
  return {
    card,
    minted: { giftCardId: String(card._id), number, code, pin, amount: params.amount, expiresAt: iso(expiresAt) },
  };
}

/**
 * The reload's date write (R7, `reloadExtendsExpiry`), alongside its
 * increments: `giftCardReloadExpiry` in the database — the later of the
 * card's date and `fresh` (a card sold now), a card that never expires
 * staying so; `fresh` null (cards never expire now) makes it never expire.
 */
function expiryAfterReload(fresh: Date | null): SQL | null {
  if (!fresh) return null;
  return sql`case when ${giftCards.expiresAt} is null then null else greatest(${giftCards.expiresAt}, ${fresh}) end`;
}

/** Put money on a live card inside the caller's transaction, up to the most a card may hold; its date moves on (R7). */
async function reloadGiftCard(params: {
  giftCardId: string;
  amount: number;
  currency: string;
  settings: GiftCardSettings;
  sale: GiftCardSaleRef;
  line: Pick<GiftCardSaleLine, "_id">;
  key: string;
  actor?: GiftCardActor | null;
  now: Date;
  timeZone: string;
  tx: Tx;
}): Promise<CardDoc> {
  const { tx, now } = params;
  const existing = await findTxByKey(params.key, tx);
  if (existing) {
    const card = await findCard(existing.giftCardId, tx);
    if (!card) throw new NotFoundError("Gift card");
    return card;
  }
  const room = quantizeToCurrency(params.settings.maxValue - params.amount, params.currency);
  const [updated] = await tx
    .update(giftCards)
    .set({
      ...moved({ balance: params.amount, loaded: params.amount }, params.currency),
      status: "active",
      lastUsedAt: now,
      ...(params.settings.reloadExtendsExpiry ? { expiresAt: expiryAfterReload(giftCardExpiry(params.settings, now, params.timeZone)) } : {}),
    })
    .where(and(eq(giftCards._id, params.giftCardId), eq(giftCards.currency, params.currency), liveCard(now), lte(giftCards.balance, room)))
    .returning(CARD_COLUMNS);
  const card = updated ? toCardRecord(updated) : null;
  if (!card) {
    const current = await findCard(params.giftCardId, tx);
    if (!current) throw new NotFoundError("Gift card");
    const status = effectiveGiftCardStatus(current, now);
    if (status === "void") throw new ValidationError(`Gift card ${current.number} was voided: it cannot be reloaded`);
    if (status === "blocked") throw new ValidationError(`Gift card ${current.number} is blocked: it cannot be reloaded`);
    if (status === "expired") throw new ValidationError(`Gift card ${current.number} has expired: it cannot be reloaded`);
    throw new ValidationError(giftCardAmountProblem(params.amount, params.settings, params.currency, { balance: current.balance }) ?? "This gift card cannot take that much");
  }
  await writeTx(
    {
      giftCardId: card._id,
      cardNumber: card.number,
      kind: "reload",
      amount: params.amount,
      balanceAfter: card.balance,
      currency: params.currency,
      saleId: String(params.sale._id),
      saleNumber: params.sale.number,
      saleLineId: String(params.line._id),
      locationId: String(params.sale.locationId),
      key: params.key,
      ...actorFields(params.actor),
      at: now,
    },
    tx,
  );
  // accounting: gift_card_reload (Dr the sale's tenders / Cr gift_card_liability, at amount)
  // G1: the sale's journal carries it, as an issue: posts nothing by itself.
  return card;
}

/**
 * The sale hook: every `gift_card` line becomes cards (one per unit, at the
 * line's unit price) or a reload of the card the line names — inside the
 * sale's transaction, so a sale that does not commit sells no card. Writes
 * the cards (number, last four, amount; never the code) onto the line
 * (`sale_lines.gift_card`), and stashes the codes for the till's answer.
 */
export async function issueGiftCardsForSale(
  sale: GiftCardSale,
  context: InTx & { actor?: GiftCardActor | null; now?: Date; offlineReplay?: boolean; settings?: GiftCardSettingsSource },
): Promise<MintedGiftCard[]> {
  const lines = sale.lines.filter((line) => line.kind === "gift_card");
  if (lines.length === 0) return [];
  if (context.offlineReplay) throw new ValidationError("A gift card cannot be sold while the register is offline");
  const { giftCards: settings, currency, timeZone } = await readGiftCardSettings(context.settings);
  if (!settings.enabled) throw new ValidationError("Selling gift cards is switched off in Settings → Gift cards");
  const cardsSold = lines.reduce((sum, line) => sum + (line.giftCard?.reloadCardId ? 0 : line.qty), 0);
  if (cardsSold > MAX_GIFT_CARDS_PER_SALE) throw new ValidationError(`A sale sells at most ${MAX_GIFT_CARDS_PER_SALE} gift cards`);
  const tx = requireTx(context);
  const now = context.now ?? new Date();
  const minted: MintedGiftCard[] = [];
  for (const line of lines) {
    if (!Number.isInteger(line.qty) || line.qty <= 0) throw new ValidationError("Gift cards are sold one by one: a whole number of cards");
    if ((line.saleDiscount || 0) > 0 || (line.lineDiscount?.amount ?? 0) > 0) throw new ValidationError("A gift card is sold at its value: no discount");
    if (line.tax && line.tax.tax > 0) throw new ValidationError("A gift card is never taxed when it is sold");
    const unit = quantizeToCurrency(line.unitPrice, currency);
    const reloadCardId = line.giftCard?.reloadCardId ? requireId(line.giftCard.reloadCardId) : null;
    const cards: Array<{ giftCardId: string; number: string; last4: string; amount: number }> = [];
    if (reloadCardId) {
      const amount = quantizeToCurrency(unit * line.qty, currency);
      if (amount < settings.minValue) throw new ValidationError(`A reload is at least ${settings.minValue} ${currency}`);
      const card = await reloadGiftCard({
        giftCardId: reloadCardId,
        amount,
        currency,
        settings,
        sale,
        line,
        key: `sale:${String(sale._id)}:line:${String(line._id)}:reload`,
        actor: context.actor,
        now,
        timeZone,
        tx,
      });
      cards.push({ giftCardId: card._id, number: card.number, last4: card.last4, amount });
    } else {
      const problem = giftCardAmountProblem(unit, settings, currency);
      if (problem) throw new ValidationError(problem);
      for (let unitIndex = 0; unitIndex < line.qty; unitIndex += 1) {
        const { card, minted: fresh } = await mintGiftCard({
          amount: unit,
          currency,
          settings,
          sale,
          line,
          recipientEmail: line.giftCard?.recipientEmail,
          key: `sale:${String(sale._id)}:line:${String(line._id)}:${unitIndex}`,
          actor: context.actor,
          now,
          timeZone,
          tx,
        });
        cards.push({ giftCardId: card._id, number: card.number, last4: card.last4, amount: unit });
        if (fresh) minted.push(fresh);
      }
    }
    // Mongo's `lines.$.giftCard.cards`: the line keeps its reload card and email, and gains the cards.
    await tx
      .update(saleLines)
      .set({ giftCard: sql`coalesce(${saleLines.giftCard}, '{}'::jsonb) || ${JSON.stringify({ cards })}::jsonb` })
      .where(and(eq(saleLines._id, String(line._id)), eq(saleLines.saleId, String(sale._id))));
    line.giftCard = { ...(line.giftCard ?? {}), cards };
  }
  if (minted.length > 0) stashMinted(String(sale._id), minted);
  return minted;
}

// ---------------------------------------------------------------------------
// Spending (the `gift_card` tender)
// ---------------------------------------------------------------------------

/**
 * Spend `amount` of a card inside the sale's transaction. ONE conditional
 * update: the card must be live and hold the amount; two tills spending the
 * same card at once settle once. Idempotent on the sale and tender.
 */
export async function redeemGiftCard(
  params: {
    giftCardId: IdLike;
    amount: number;
    sale: GiftCardSaleRef;
    index: number;
    actor?: GiftCardActor | null;
    now?: Date;
  } & InTx,
): Promise<{ transaction: GiftCardTxRow; card: GiftCardView }> {
  const tx = requireTx(params);
  const now = params.now ?? new Date();
  const key = `sale:${String(params.sale._id)}:tender:${params.index}`;
  const existing = await findTxByKey(key, tx);
  if (existing) {
    const card = await findCard(existing.giftCardId, tx);
    return { transaction: toGiftCardTxRow(existing), card: toGiftCardView(card!, now) };
  }
  const giftCardId = idOf(params.giftCardId);
  const [current] = await tx.select({ currency: giftCards.currency }).from(giftCards).where(eq(giftCards._id, giftCardId)).limit(1);
  if (!current) throw new NotFoundError("Gift card");
  const amount = quantizeToCurrency(params.amount, current.currency);
  if (!(amount > 0)) throw new ValidationError("Each payment must be more than zero");
  // `status = 'active'` keeps out a void, a spent and a blocked card (R2).
  const [updated] = await tx
    .update(giftCards)
    .set({ ...moved({ balance: -amount, redeemed: amount }, current.currency), lastUsedAt: now })
    .where(and(eq(giftCards._id, giftCardId), eq(giftCards.status, "active"), gte(giftCards.balance, amount), notPastExpiry(now)))
    .returning(CARD_COLUMNS);
  const card = updated ? toCardRecord(updated) : null;
  if (!card) {
    // Blocked between the till's check and the sale: say so, not "the balance changed".
    const [latest] = await tx.select({ status: giftCards.status }).from(giftCards).where(eq(giftCards._id, giftCardId)).limit(1);
    if (latest?.status === "blocked") throw new ValidationError(BLOCKED_MESSAGE);
    throw new ValidationError("The gift card's balance changed while this sale was being taken: look the card up again");
  }
  const balanceAfter = quantizeToCurrency(card.balance, card.currency);
  if (balanceAfter <= 0) {
    await tx
      .update(giftCards)
      .set({ status: "redeemed" })
      .where(and(eq(giftCards._id, card._id), lte(giftCards.balance, 0), eq(giftCards.status, "active")));
    card.status = "redeemed";
  }
  const row = await writeTx(
    {
      giftCardId: card._id,
      cardNumber: card.number,
      kind: "redeem",
      amount,
      balanceAfter,
      currency: card.currency,
      saleId: String(params.sale._id),
      saleNumber: params.sale.number,
      locationId: String(params.sale.locationId),
      key,
      ...actorFields(params.actor),
      at: now,
    },
    tx,
  );
  // accounting: gift_card_redeem (Dr gift_card_liability / Cr the sale's gift card tender share, at amount)
  // G1: the sale's own tender line (postings.ts saleJournal): posts nothing by itself.
  return { transaction: toGiftCardTxRow(row), card: toGiftCardView(card, now) };
}

/** A sale's `gift_card` tender at `index`: what it spent, and what returns already put back. */
async function giftCardRedemptionLeft(saleId: string, index: number, executor: Executor) {
  const [spentRow] = await executor
    .select()
    .from(giftCardTransactions)
    .where(and(eq(giftCardTransactions.key, `sale:${saleId}:tender:${index}`), eq(giftCardTransactions.kind, "redeem")))
    .limit(1);
  if (!spentRow) return null;
  const spent = toTxRecord(spentRow);
  const back = (
    await executor
      .select()
      .from(giftCardTransactions)
      .where(
        and(
          eq(giftCardTransactions.saleId, saleId),
          eq(giftCardTransactions.kind, "refund"),
          sql`${giftCardTransactions.key} ~ ${`^(return:.*|void:${saleId}):tender:${index}$`}`,
        ),
      )
  ).map(toTxRecord);
  // The sale's void already gave it all back.
  if (back.some((row) => row.key.startsWith("void:"))) return { spent, left: 0 };
  return { spent, left: quantizeToCurrency(Math.max(0, spent.amount - back.reduce((sum, row) => sum + row.amount, 0)), spent.currency) };
}

/**
 * How much of a `gift_card` tender a return can still put back on its card:
 * nothing once the card is void — that share goes by the cashier's method. A
 * card past its date since the sale takes it (R5, G6: never as cash), and
 * `refundGiftCardForReturn` gives it more days. A blocked card (R2) takes it
 * too: the money is owed, and the card stays blocked.
 */
export async function giftCardRefundable(saleId: IdLike, index: number, options: InTx = {}): Promise<number> {
  const id = idOrNull(saleId);
  if (!id) return 0;
  const executor = readerOf(options);
  const found = await giftCardRedemptionLeft(id, index, executor);
  if (!found || found.left <= 0) return 0;
  const [card] = await executor.select({ status: giftCards.status }).from(giftCards).where(eq(giftCards._id, found.spent.giftCardId)).limit(1);
  return card && card.status !== "void" ? found.left : 0;
}

/**
 * A return puts back on the card what a `gift_card` tender spent, up to
 * `amount` (owner, 2026-10-12: card first, never as cash). Inside the
 * return's transaction; idempotent on the return and tender. A blocked card
 * takes it too and stays blocked (R2). A card past its date takes it as well
 * (R5, G6), blocked or not, and lasts Settings → Gift cards →
 * `refundExtensionDays` from now: the one write adds the money and moves the
 * date, so the card can spend what it was given. A void card refuses it.
 */
export async function refundGiftCardForReturn(
  params: {
    sale: GiftCardSaleRef;
    index: number;
    saleReturn: GiftCardReturnRef;
    amount: number;
    actor?: GiftCardActor | null;
    now?: Date;
  } & InTx,
): Promise<GiftCardTxRow | null> {
  const tx = requireTx(params);
  const key = `return:${String(params.saleReturn._id)}:tender:${params.index}`;
  const existing = await findTxByKey(key, tx);
  if (existing) return toGiftCardTxRow(existing);
  const found = await giftCardRedemptionLeft(String(params.sale._id), params.index, tx);
  if (!found || found.left <= 0) return null;
  const amount = quantizeToCurrency(Math.min(params.amount, found.left), found.spent.currency);
  if (!(amount > 0)) return null;
  const now = params.now ?? new Date();
  const { giftCards: settings } = await readGiftCardSettings();
  const extendedTo = new Date(now.getTime() + settings.refundExtensionDays * 24 * 60 * 60 * 1000);
  const [updated] = await tx
    .update(giftCards)
    .set({
      ...moved({ balance: amount, redeemed: -amount }, found.spent.currency),
      status: STATUS_AFTER_REFUND,
      // A date that has passed moves to now + refundExtensionDays; no date, or one still ahead, stays.
      expiresAt: sql`case when ${giftCards.expiresAt} is not null and ${giftCards.expiresAt} <= ${now} then ${extendedTo}::timestamptz else ${giftCards.expiresAt} end`,
    })
    // `owedCard` without its date: a lapsed card takes the money back (R5), one breakage emptied too (R7).
    .where(and(eq(giftCards._id, found.spent.giftCardId), inArray(giftCards.status, ["active", "redeemed", "blocked", "expired"])))
    .returning(CARD_COLUMNS);
  const card = updated ? toCardRecord(updated) : null;
  if (!card) throw new ConflictError(`Gift card ${found.spent.cardNumber} was voided since: look the sale up again`);
  const extended = Boolean(card.expiresAt) && new Date(card.expiresAt!).getTime() === extendedTo.getTime();
  const row = await writeTx(
    {
      giftCardId: card._id,
      cardNumber: card.number,
      kind: "refund",
      amount,
      balanceAfter: card.balance,
      currency: card.currency,
      saleId: String(params.sale._id),
      saleNumber: params.sale.number,
      returnId: String(params.saleReturn._id),
      returnNumber: params.saleReturn.number,
      locationId: String(params.sale.locationId),
      key,
      ...actorFields(params.actor),
      ...(extended ? { note: `The card had expired: it now lasts until ${extendedTo.toISOString().slice(0, 10)}` } : {}),
      at: now,
    },
    tx,
  );
  // accounting: gift_card_redeem reversed on a return (Dr sales_returns' refund side / Cr gift_card_liability, at amount)
  // G1: the return's journal carries it (refund.balances): posts nothing by itself.
  return toGiftCardTxRow(row);
}

/**
 * A void gives a redemption back to its card (the tender's reverse) while
 * the card is live or blocked (R2: owed, and it stays blocked). A card
 * voided or past its date since refuses the void: a void of a sale cannot
 * move a card's date, and the sale's return puts that share back on a lapsed
 * card with more days (R5), or by the cashier's method for a void card.
 */
export async function refundGiftCardRedemption(
  params: {
    sale: GiftCardSaleRef;
    index: number;
    actor?: GiftCardActor | null;
    now?: Date;
  } & InTx,
): Promise<GiftCardTxRow | null> {
  const tx = requireTx(params);
  const now = params.now ?? new Date();
  const spent = await findTxByKey(`sale:${String(params.sale._id)}:tender:${params.index}`, tx);
  if (!spent || spent.kind !== "redeem") return null;
  const key = `void:${String(params.sale._id)}:tender:${params.index}`;
  const existing = await findTxByKey(key, tx);
  if (existing) return toGiftCardTxRow(existing);
  const [updated] = await tx
    .update(giftCards)
    .set({ ...moved({ balance: spent.amount, redeemed: -spent.amount }, spent.currency), status: STATUS_AFTER_REFUND })
    .where(and(eq(giftCards._id, spent.giftCardId), owedCard(now)))
    .returning(CARD_COLUMNS);
  const card = updated ? toCardRecord(updated) : null;
  if (!card) {
    const [current] = await tx
      .select({ status: giftCards.status, expiresAt: giftCards.expiresAt })
      .from(giftCards)
      .where(eq(giftCards._id, spent.giftCardId))
      .limit(1);
    if (current && current.status !== "void" && current.expiresAt && new Date(current.expiresAt).getTime() <= now.getTime()) {
      throw new ConflictError(`Gift card ${spent.cardNumber} has expired since this sale: take the sale back as a return instead`);
    }
    throw new ConflictError(`Gift card ${spent.cardNumber} was voided since: the sale cannot give money back to it`);
  }
  const row = await writeTx(
    {
      giftCardId: card._id,
      cardNumber: card.number,
      kind: "refund",
      amount: spent.amount,
      balanceAfter: card.balance,
      currency: card.currency,
      saleId: String(params.sale._id),
      saleNumber: params.sale.number,
      locationId: String(params.sale.locationId),
      key,
      ...actorFields(params.actor),
      at: now,
    },
    tx,
  );
  // accounting: gift_card_redeem reversed (Dr the voided tender share / Cr gift_card_liability, at amount)
  // G1: the void's reversal of the sale's journal carries it: posts nothing by itself.
  return toGiftCardTxRow(row);
}

// ---------------------------------------------------------------------------
// Taking value back: a manual void, and a sale or return taking a card back
// ---------------------------------------------------------------------------

/**
 * Take `amount` off a card inside the caller's transaction (a `void` row).
 * `wholeCard`: the card must be unspent, not past its date (R5, G6: a lapsed
 * card's balance is breakage, never cash or credit back) and the amount its
 * whole balance; it becomes void. `fromBlocked` (R2, a manual void of a
 * blocked card): the card must still be blocked and the amount its whole
 * balance, spent or not.
 * Otherwise the card must still hold the amount (a reload given back).
 */
async function takeOff(params: {
  card: CardDoc;
  amount: number;
  wholeCard: boolean;
  fromBlocked?: boolean;
  key: string;
  sale?: GiftCardSaleRef | null;
  saleLineId?: IdLike;
  saleReturn?: GiftCardReturnRef | null;
  reason?: string;
  /** A manual void's store credit (R12, G14): the customer, or null for income; left out by the others. */
  storeCreditCustomerId?: string | null;
  actor?: GiftCardActor | null;
  now: Date;
  tx: Tx;
}): Promise<GiftCardTxRow> {
  const { tx, now, card } = params;
  const existing = await findTxByKey(params.key, tx);
  if (existing) return toGiftCardTxRow(existing);
  const amount = quantizeToCurrency(params.amount, card.currency);
  const wholeBalance = and(gte(giftCards.balance, amount - 0.000001), lte(giftCards.balance, amount + 0.000001))!;
  const filter = params.fromBlocked
    ? and(eq(giftCards._id, card._id), eq(giftCards.status, "blocked"), wholeBalance)
    : params.wholeCard
      ? and(eq(giftCards._id, card._id), ne(giftCards.status, "void"), lte(giftCards.redeemed, 0.000001), wholeBalance, notPastExpiry(now))
      : and(eq(giftCards._id, card._id), ne(giftCards.status, "void"), gte(giftCards.balance, amount));
  const reason = trimmed(params.reason);
  const set =
    params.wholeCard || params.fromBlocked
      ? {
          balance: 0,
          status: "void" as const,
          voidedAt: now,
          ...(params.actor ? { voidedBy: params.actor.id, voidedByName: trimmed(params.actor.name) } : {}),
          ...(reason ? { voidReason: reason } : {}),
        }
      : moved({ balance: -amount }, card.currency);
  const [updatedRow] = await tx.update(giftCards).set(set).where(filter).returning(CARD_COLUMNS);
  const updated = updatedRow ? toCardRecord(updatedRow) : null;
  if (!updated) {
    if (params.wholeCard && !params.fromBlocked) {
      const [latest] = await tx.select({ expiresAt: giftCards.expiresAt }).from(giftCards).where(eq(giftCards._id, card._id)).limit(1);
      if (latest && giftCardPastExpiry(latest, now)) throw new ConflictError(`Gift card ${card.number} has expired: it cannot be taken back`);
    }
    throw new ConflictError(
      params.fromBlocked
        ? `Gift card ${card.number} changed while it was being voided (unblocked, or money given back to it): look it up again`
        : params.wholeCard
          ? `Gift card ${card.number} has been used since it was sold: it cannot be voided`
          : `Gift card ${card.number} no longer holds ${amount} ${card.currency}: that money was spent`,
    );
  }
  const row = await writeTx(
    {
      giftCardId: card._id,
      cardNumber: card.number,
      kind: "void",
      amount,
      balanceAfter: updated.balance,
      currency: card.currency,
      ...(params.sale ? { saleId: String(params.sale._id), saleNumber: params.sale.number, locationId: String(params.sale.locationId) } : {}),
      ...(params.saleLineId ? { saleLineId: String(params.saleLineId) } : {}),
      ...(params.saleReturn ? { returnId: String(params.saleReturn._id), returnNumber: params.saleReturn.number } : {}),
      ...(params.storeCreditCustomerId !== undefined ? { storeCreditCustomerId: params.storeCreditCustomerId } : {}),
      key: params.key,
      ...actorFields(params.actor),
      ...(reason ? { note: reason } : {}),
      at: now,
    },
    tx,
  );
  // accounting: gift_card_void (Dr gift_card_liability / Cr what gave the money back — the void's or return's refund, or for a manual void the account G1 maps; at amount)
  // G1: a sale's void or return carries a card it takes back; a manual void posts in voidGiftCard once committed.
  return toGiftCardTxRow(row);
}

/**
 * Void a card by hand (`gift_cards.void`): a lost or stolen card, only while
 * nothing has been spent from it — or, once blocked (R2), spent or not — with
 * a reason. Its whole remaining balance comes off (owner, 2026-10-12): onto
 * the buyer's store credit when the card has a customer, else it becomes the
 * business's income (nobody to give it to); the void row's amount is that
 * balance, so `giftCardJournal` moves exactly what the liability still holds
 * for the card (what was spent left it with each sale). The void row records
 * which it was (`storeCreditCustomerId`, R12, G14), and the journal reads
 * that, not the card: a buyer deleted since, or a card's customer changed
 * after, cannot make the books credit someone the void did not. A card sold
 * by mistake goes back through its sale's void or return instead. Idempotent
 * on the key.
 */
export async function voidGiftCard(params: {
  giftCardId: string;
  reason: string;
  actor: GiftCardActor;
  idempotencyKey: string;
  now?: Date;
}): Promise<{
  card: GiftCardView;
  transaction: GiftCardTxRow;
  storeCredit: { customerId: string; amount: number } | null;
  /** The card was blocked when it was voided (R2): its block's who and why stay on it. */
  wasBlocked: boolean;
}> {
  const reason = String(params.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why the gift card is voided"] });
  const key = String(params.idempotencyKey ?? "").trim();
  if (!key || key.length > 200) throw new ValidationError("An idempotency key is required");
  const now = params.now ?? new Date();
  const giftCardId = idOf(params.giftCardId);
  const result = await withTransaction("gift-card.void", async (tx) => {
    const existing = await findTxByKey(`manual-void:${key}`, tx);
    const card = await findCard(giftCardId, tx);
    if (!card) throw new NotFoundError("Gift card");
    const buyerRow = card.customerId
      ? (await tx.select({ _id: customers._id }).from(customers).where(eq(customers._id, card.customerId)).limit(1))[0]
      : undefined;
    const buyer = buyerRow ? buyerRow._id : null;
    if (existing) {
      if (String(existing.giftCardId) !== String(card._id)) throw new ConflictError("That Idempotency-Key was used to void another gift card");
      // What the void did, as its row says (R12); a row written before it, as the card says now.
      const credited = existing.storeCreditCustomerId !== undefined ? (existing.storeCreditCustomerId ? String(existing.storeCreditCustomerId) : null) : buyer;
      return {
        card: toGiftCardView(card, now),
        transaction: toGiftCardTxRow(existing),
        storeCredit: credited && existing.amount > 0 ? { customerId: credited, amount: existing.amount } : null,
        wasBlocked: Boolean(card.blockedAt),
      };
    }
    if (card.status === "void") throw new ConflictError(`Gift card ${card.number} is already void`);
    const blocked = card.status === "blocked";
    // A lapsed card's balance is breakage (R7, when the business books it), not something a void moves to store credit; a blocked one's too.
    if (effectiveGiftCardStatus(card, now) === "expired" || (blocked && giftCardPastExpiry(card, now))) {
      throw new ConflictError(`Gift card ${card.number} has expired: it cannot be voided by hand`);
    }
    if (!blocked && (card.redeemed ?? 0) > 0) throw new ConflictError(`Gift card ${card.number} has been spent: block it first, then void it`);
    // Decided once, written on the row, and done below in the same transaction (R12, G14).
    const toCredit = buyer && quantizeToCurrency(card.balance, card.currency) > 0 ? buyer : null;
    const transaction = await takeOff({
      card,
      amount: card.balance,
      wholeCard: true,
      fromBlocked: blocked,
      key: `manual-void:${key}`,
      reason,
      storeCreditCustomerId: toCredit,
      actor: params.actor,
      now,
      tx,
    });
    let storeCredit: { customerId: string; amount: number } | null = null;
    if (toCredit && transaction.amount > 0) {
      await issueStoreCredit({
        customerId: toCredit,
        amount: transaction.amount,
        currency: card.currency,
        expiresAt: card.expiresAt && new Date(card.expiresAt).getTime() > now.getTime() ? new Date(card.expiresAt) : null,
        source: "gift_card_transfer",
        locationId: card.locationId ?? null,
        note: `Gift card ${card.number} voided: ${reason}`,
        actor: params.actor,
        idempotencyKey: `gift-card-void:${key}`,
        tx,
        now,
      });
      // accounting: gift_card_void to store credit (Dr gift_card_liability / Cr store_credit_payable, at amount; no income)
      storeCredit = { customerId: toCredit, amount: transaction.amount };
    }
    // accounting: gift_card_void with no customer (Dr gift_card_liability / Cr other_income, at amount)
    const after = await findCard(giftCardId, tx);
    return { card: toGiftCardView(after!, now), transaction, storeCredit, wasBlocked: blocked };
  });
  // G1: the void's journal (gift_card_liability to the buyer's store credit, else other income).
  await postGiftCardSafely(result.transaction.id);
  return result;
}

/**
 * A void of the sale that sold or reloaded cards takes that money back off
 * them (a sale hook, inside the void's transaction). A card already spent
 * refuses the void: the money is gone, and a return is the way. A sold card
 * past its date refuses it too (`takeOff`, R5).
 */
export async function takeBackGiftCardsForVoid(
  sale: GiftCardSale,
  context: InTx & { actor?: GiftCardActor | null; now?: Date },
): Promise<GiftCardTxRow[]> {
  const lines = sale.lines.filter((entry) => entry.kind === "gift_card");
  if (!lines.some((line) => (line.giftCard?.cards ?? []).length > 0)) return [];
  const tx = requireTx(context);
  const now = context.now ?? new Date();
  const rows: GiftCardTxRow[] = [];
  for (const line of lines) {
    const reload = Boolean(line.giftCard?.reloadCardId);
    for (const [unitIndex, entry] of (line.giftCard?.cards ?? []).entries()) {
      const card = await findCard(requireId(entry.giftCardId), tx);
      if (!card) throw new NotFoundError("Gift card");
      rows.push(
        await takeOff({
          card,
          amount: entry.amount,
          wholeCard: !reload,
          key: `void:${String(sale._id)}:line:${String(line._id)}:${unitIndex}`,
          sale,
          saleLineId: line._id,
          reason: `Sale ${sale.number} voided`,
          actor: context.actor,
          now,
          tx,
        }),
      );
    }
  }
  return rows;
}

/**
 * A return of `gift_card` lines takes those cards back (a sale hook, inside
 * the return's transaction): for a line that sold cards, as many unspent
 * cards as units come back are voided; for a reload, the reloaded amount
 * comes off the card if it still holds it. Anything spent refuses the return,
 * as does a sold card past its date (R5).
 */
export async function takeBackGiftCardsForReturn(
  sale: GiftCardSale,
  saleReturn: GiftCardReturn,
  context: InTx & { actor?: GiftCardActor | null; now?: Date },
): Promise<GiftCardTxRow[]> {
  const backLines = saleReturn.lines.filter((entry) => entry.kind === "gift_card");
  if (backLines.length === 0) return [];
  const tx = requireTx(context);
  const now = context.now ?? new Date();
  const rows: GiftCardTxRow[] = [];
  const byLine = new Map(sale.lines.map((line) => [String(line._id), line]));
  for (const back of backLines) {
    const line = byLine.get(String(back.saleLineId));
    if (!line) continue;
    if (!Number.isInteger(back.qty)) throw new ValidationError("Gift cards come back whole: a whole number of cards");
    const cards = line.giftCard?.cards ?? [];
    if (line.giftCard?.reloadCardId) {
      const entry = cards[0];
      if (!entry) continue;
      const card = await findCard(requireId(entry.giftCardId), tx);
      if (!card) throw new NotFoundError("Gift card");
      rows.push(
        await takeOff({
          card,
          amount: quantizeToCurrency(line.unitPrice * back.qty, card.currency),
          wholeCard: false,
          key: `return:${String(saleReturn._id)}:line:${String(line._id)}`,
          sale,
          saleLineId: line._id,
          saleReturn,
          reason: `Return ${saleReturn.number} of ${sale.number}`,
          actor: context.actor,
          now,
          tx,
        }),
      );
      continue;
    }
    // Which of the line's cards come back: the unspent ones, in order, that are not void yet
    // and not past their date (R5, G6: as a manual void, a lapsed card is never money back).
    const ids = cards.map((entry) => idOrNull(entry.giftCardId)).filter((id): id is string => id !== null);
    const live = ids.length ? (await tx.select(CARD_COLUMNS).from(giftCards).where(inArray(giftCards._id, ids))).map(toCardRecord) : [];
    const untouched = cards.filter((entry) => {
      const card = live.find((row) => String(row._id) === String(entry.giftCardId));
      return card && card.status !== "void" && (card.redeemed ?? 0) <= 0.000001 && Math.abs(card.balance - entry.amount) <= 0.000001;
    });
    const unspent = untouched.filter((entry) => !giftCardPastExpiry(live.find((row) => String(row._id) === String(entry.giftCardId))!, now));
    if (unspent.length < back.qty) {
      const lapsed = untouched.length - unspent.length;
      throw new ConflictError(
        lapsed > 0
          ? `Only ${unspent.length} of the gift cards sold on ${sale.number} can still be returned: ${lapsed} unspent ${lapsed === 1 ? "card has" : "cards have"} expired, and an expired gift card cannot be returned`
          : `Only ${unspent.length} of the gift cards sold on ${sale.number} are still unspent: a spent gift card cannot be returned`,
      );
    }
    for (const entry of unspent.slice(0, back.qty)) {
      const card = live.find((row) => String(row._id) === String(entry.giftCardId))!;
      rows.push(
        await takeOff({
          card,
          amount: entry.amount,
          wholeCard: true,
          key: `return:${String(saleReturn._id)}:card:${String(card._id)}`,
          sale,
          saleLineId: line._id,
          saleReturn,
          reason: `Return ${saleReturn.number} of ${sale.number}`,
          actor: context.actor,
          now,
          tx,
        }),
      );
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Breakage (R7): what an expired card still holds, booked as income
// ---------------------------------------------------------------------------

/** The card fields breakage reads (lib/gift-cards/gift-card-expiry.ts selects them). */
export type ExpiringGiftCard = Pick<CardDoc, "_id" | "number" | "balance" | "currency" | "expiresAt" | "locationId">;

/**
 * Take what an expired card still holds off it (an `expire` row), for the
 * daily job while Settings → Gift cards books breakage. ONE conditional update
 * on the card as it was read: still active (never a blocked or void card),
 * the same balance and the same date — a card a return gave money back to
 * meanwhile, or whose date moved, is left for the next run. Keyed on the card
 * and its date, so a re-run, or two runs at once, move it once; a card whose
 * date was moved on and lapsed again is a new key. Null when nothing moved.
 */
export async function expireGiftCardBalance(params: { card: ExpiringGiftCard; now?: Date }): Promise<GiftCardTxRow | null> {
  const now = params.now ?? new Date();
  const { card } = params;
  if (!card.expiresAt || !giftCardPastExpiry(card, now)) return null;
  const amount = quantizeToCurrency(card.balance, card.currency);
  if (!(amount > 0)) return null;
  const expiresAt = new Date(card.expiresAt);
  const key = `expire:${String(card._id)}:${expiresAt.toISOString()}`;
  const row = await withTransaction("gift-card.expire", async (tx) => {
    if (await findTxByKey(key, tx)) return null;
    const updated = await tx
      .update(giftCards)
      .set({ balance: 0, status: "expired" })
      .where(
        and(
          eq(giftCards._id, String(card._id)),
          inArray(giftCards.status, ["active", "redeemed"]),
          eq(giftCards.balance, card.balance),
          sameInstant(giftCards.expiresAt, expiresAt),
        ),
      )
      .returning({ _id: giftCards._id });
    if (updated.length === 0) return null;
    return writeTx(
      {
        giftCardId: String(card._id),
        cardNumber: card.number,
        kind: "expire",
        amount,
        balanceAfter: 0,
        currency: card.currency,
        ...(card.locationId ? { locationId: String(card.locationId) } : {}),
        key,
        note: "Expired with money left on it",
        at: now,
      },
      tx,
    );
    // accounting: gift_card_expire (Dr gift_card_liability / Cr gift_card_breakage, at amount)
  });
  if (!row) return null;
  // G1: the breakage journal, once committed (a failure waits in Books check → Postings waiting).
  await postGiftCardSafely(String(row._id));
  return toGiftCardTxRow(row);
}

// ---------------------------------------------------------------------------
// Blocking a lost or stolen card (gift_cards.block, R2)
// ---------------------------------------------------------------------------

function blockReasonOf(value: unknown, message: string): string {
  const reason = String(value ?? "").trim().slice(0, GIFT_CARD_BLOCK_REASON_MAX);
  if (!reason) throw new ValidationError({ reason: [message] });
  return reason;
}

export interface GiftCardStatusChange {
  card: GiftCardView;
  /** The status a reader saw before the change (an active card past its date reads "expired"). */
  before: GiftCardStatusLike;
}

/**
 * Stop a card that may be spent, reloaded or given money back — a holder's
 * lost or stolen card, partly spent or not (`gift_cards.block`), with a
 * reason. One conditional update on the card as read: its balance does not
 * move, and money a return or a sale's void owes it still goes back on it. A
 * blocked card is unblocked or voided by hand (`voidGiftCard`) from there.
 */
export async function blockGiftCard(params: { giftCardId: string; reason: string; actor: GiftCardActor; now?: Date }): Promise<GiftCardStatusChange> {
  const reason = blockReasonOf(params.reason, "Say why the gift card is blocked");
  const now = params.now ?? new Date();
  const giftCardId = idOf(params.giftCardId);
  const blocked = { status: "blocked" as const, blockedAt: now, blockedBy: params.actor.id, blockedByName: trimmed(params.actor.name), blockReason: reason };
  // The card as it was before the write (Mongo's `returnDocument: "before"`): read under a row lock in the same unit.
  const before = await withTransaction("gift-card.block", async (tx) => {
    const card = await findCard(giftCardId, tx, { forUpdate: true });
    if (!card || (card.status !== "active" && card.status !== "redeemed")) return { card, changed: false as const };
    await tx.update(giftCards).set(blocked).where(eq(giftCards._id, giftCardId));
    return { card, changed: true as const };
  });
  if (!before.changed) {
    const current = before.card;
    if (!current) throw new NotFoundError("Gift card");
    if (current.status === "blocked") throw new ConflictError(`Gift card ${current.number} is already blocked`);
    if (current.status === "expired") throw new ConflictError(`Gift card ${current.number} has expired: there is nothing to block`);
    throw new ConflictError(`Gift card ${current.number} is void: there is nothing to block`);
  }
  const after: CardDoc = { ...before.card!, ...blocked, blockedByName: params.actor.name };
  return { card: toGiftCardView(after, now), before: effectiveGiftCardStatus(before.card!, now) };
}

/**
 * Let a blocked card be spent again (found by its holder, blocked by
 * mistake), with a reason: active, or redeemed at a zero balance — as it
 * would be had it never been blocked. One conditional update; no money moves.
 */
export async function unblockGiftCard(params: { giftCardId: string; reason: string; actor: GiftCardActor; now?: Date }): Promise<GiftCardStatusChange> {
  blockReasonOf(params.reason, "Say why the gift card is unblocked");
  const now = params.now ?? new Date();
  const giftCardId = idOf(params.giftCardId);
  const [row] = await getDb()
    .update(giftCards)
    .set({
      status: sql<GiftCardStatusLike>`case when ${giftCards.balance} > 0 then 'active' else 'redeemed' end`,
      blockedAt: null,
      blockedBy: null,
      blockedByName: null,
      blockReason: null,
    })
    .where(and(eq(giftCards._id, giftCardId), eq(giftCards.status, "blocked")))
    .returning(CARD_COLUMNS);
  if (!row) {
    const [current] = await getDb().select({ number: giftCards.number }).from(giftCards).where(eq(giftCards._id, giftCardId)).limit(1);
    if (!current) throw new NotFoundError("Gift card");
    throw new ConflictError(`Gift card ${current.number} is not blocked`);
  }
  return { card: toGiftCardView(toCardRecord(row), now), before: "blocked" };
}

// ---------------------------------------------------------------------------
// Managing (gift_cards.manage; a code or a PIN, gift_cards.reveal)
// ---------------------------------------------------------------------------

/** A card's code, for a manager who must give it to its holder again (`gift_cards.reveal`, R3). Never logged. */
export async function revealGiftCardCode(giftCardId: string): Promise<{ number: string; code: string }> {
  const [card] = await getDb()
    .select({ number: giftCards.number, ...CODE_COLUMNS })
    .from(giftCards)
    .where(eq(giftCards._id, idOf(giftCardId)))
    .limit(1);
  if (!card?.code) throw new NotFoundError("Gift card");
  return { number: card.number, code: card.code };
}

/**
 * A new PIN for a card (the holder forgot it, or a card sold before PINs were
 * asked for): typed, or random at Settings → Gift cards' length (R12). Returned
 * once. Any lock goes with the old PIN.
 */
export async function resetGiftCardPin(params: { giftCardId: string; pin?: string | null }): Promise<{ number: string; pin: string }> {
  const pin = params.pin?.trim() || generateGiftCardPin((await readGiftCardSettings()).giftCards.pinLength);
  if (!GIFT_CARD_PIN_PATTERN.test(pin)) throw new ValidationError({ pin: ["A PIN is 4 to 8 digits"] });
  const [card] = await getDb()
    .update(giftCards)
    .set({ pinHash: await hashGiftCardPin(pin), hasPin: true, pinFailedAttempts: 0, pinLockedUntil: null, pinLockouts: 0 })
    .where(and(eq(giftCards._id, idOf(params.giftCardId)), ne(giftCards.status, "void")))
    .returning({ number: giftCards.number });
  if (!card) throw new NotFoundError("Gift card");
  return { number: card.number, pin };
}

export interface GiftCardListQuery {
  status?: GiftCardStatusLike | "all";
  /** A card number (`GC-000012`, or just 12) or the last four of a code. */
  search?: string;
  customerId?: string;
  /** Issued at or after this instant (R9: the list's date filter). */
  issuedFrom?: Date;
  /** Issued before this instant. */
  issuedBefore?: Date;
  page?: number;
  limit?: number;
}

/**
 * The cards a list query selects: the back-office list, its export (R9) and
 * the customer summary (R12) read the same ones. Undefined: every card.
 */
export function giftCardListFilter(query: Omit<GiftCardListQuery, "page" | "limit">, now = new Date()): SQL | undefined {
  const conditions: SQL[] = [];
  const customerId = idOrNull(query.customerId);
  if (customerId) conditions.push(eq(giftCards.customerId, customerId));
  if (query.issuedFrom) conditions.push(gte(giftCards.issuedAt, query.issuedFrom));
  if (query.issuedBefore) conditions.push(lt(giftCards.issuedAt, query.issuedBefore));
  switch (query.status) {
    case "active":
      conditions.push(eq(giftCards.status, "active"), notPastExpiry(now));
      break;
    case "expired":
      // Read from the date, or stored once breakage emptied the card (R7).
      conditions.push(or(and(eq(giftCards.status, "active"), lte(giftCards.expiresAt, now)), eq(giftCards.status, "expired"))!);
      break;
    case "redeemed":
    case "void":
    case "blocked":
      conditions.push(eq(giftCards.status, query.status));
      break;
  }
  const search = String(query.search ?? "").trim().toUpperCase();
  if (search) {
    const digits = search.replace(/\D/g, "");
    const anyOf: SQL[] = [eq(giftCards.number, search)];
    if (digits) anyOf.push(sql`${giftCards.number} ~ ${`-0*${digits}$`}`);
    if (/^[A-Z0-9]{4}$/.test(search)) anyOf.push(eq(giftCards.last4, search));
    conditions.push(or(...anyOf)!);
  }
  return conditions.length > 0 ? and(...conditions) : undefined;
}

function giftCardListPage(query: GiftCardListQuery) {
  const limit = Math.min(100, Math.max(1, query.limit ?? 25));
  const page = Math.max(1, query.page ?? 1);
  return { limit, page };
}

/** Customers' names by id, for the rows that name one. */
async function customerNames(ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (wanted.length === 0) return new Map();
  const rows = await getDb().select({ _id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, wanted));
  return new Map(rows.map((row) => [row._id, row.name]));
}

/** The back office's list (`gift_cards.manage`): each card's view and its buyer's name. */
export async function listGiftCards(query: GiftCardListQuery = {}, now = new Date()) {
  const { limit, page } = giftCardListPage(query);
  const filter = giftCardListFilter(query, now);
  const [found, totals] = await Promise.all([
    getDb()
      .select(CARD_COLUMNS)
      .from(giftCards)
      .where(filter)
      .orderBy(desc(giftCards.issuedAt), desc(giftCards._id))
      .offset((page - 1) * limit)
      .limit(limit),
    getDb().select({ total: count() }).from(giftCards).where(filter),
  ]);
  const rows = found.map(toCardRecord);
  const names = await customerNames(rows.map((row) => row.customerId));
  return {
    rows: rows.map((row) => ({ ...toGiftCardView(row, now), customerName: row.customerId ? (names.get(String(row.customerId)) ?? null) : null })),
    total: Number(totals[0]?.total ?? 0),
    page,
    limit,
  };
}

/**
 * A customer's cards for a caller with `customers.view` alone (R12, G12): the
 * same filter and order, each row only `GiftCardSummaryRow`.
 */
export async function listGiftCardSummaries(query: GiftCardListQuery & { customerId: string }, now = new Date()) {
  const { limit, page } = giftCardListPage(query);
  if (!idOrNull(query.customerId)) throw new ValidationError({ customerId: ["Name the customer"] });
  const filter = giftCardListFilter(query, now);
  const [rows, totals] = await Promise.all([
    getDb()
      .select({
        _id: giftCards._id,
        number: giftCards.number,
        last4: giftCards.last4,
        currency: giftCards.currency,
        status: giftCards.status,
        balance: giftCards.balance,
        expiresAt: giftCards.expiresAt,
      })
      .from(giftCards)
      .where(filter)
      .orderBy(desc(giftCards.issuedAt), desc(giftCards._id))
      .offset((page - 1) * limit)
      .limit(limit),
    getDb().select({ total: count() }).from(giftCards).where(filter),
  ]);
  return { rows: rows.map((row) => toGiftCardSummaryRow(row, now)), total: Number(totals[0]?.total ?? 0), page, limit };
}

/** Rows of a card's history a page shows at a time (R12, G13: was one read of at most 500). */
export const GIFT_CARD_HISTORY_PAGE = 50;

export interface GiftCardHistoryPage {
  transactions: GiftCardTxRow[];
  /** Where the next, older, page starts; null at the card's first row. */
  nextCursor: string | null;
}

const historyCursor = (row: Pick<TxDoc, "_id" | "at">) => `${new Date(row.at).toISOString()}_${String(row._id)}`;

function readHistoryCursor(cursor: string): { at: Date; id: string } {
  const [at, id] = cursor.split("_");
  const date = new Date(at ?? "");
  const rowId = idOrNull(id);
  if (Number.isNaN(date.getTime()) || !rowId) throw new ValidationError({ cursor: ["Unknown page"] });
  return { at: date, id: rowId };
}

/**
 * A card's history, newest first, a page at a time (R12, G13): keyed on
 * (`at`, `_id`) — the order the index keeps — so rows written while someone
 * reads never shift a page, and a card with thousands of rows reads as fast
 * as one with ten.
 */
export async function giftCardHistory(giftCardId: IdLike, options: { cursor?: string | null; limit?: number } = {}): Promise<GiftCardHistoryPage> {
  const limit = Math.min(200, Math.max(1, Math.trunc(options.limit ?? GIFT_CARD_HISTORY_PAGE)));
  const conditions: SQL[] = [eq(giftCardTransactions.giftCardId, idOf(giftCardId))];
  if (options.cursor) {
    const { at, id } = readHistoryCursor(options.cursor);
    conditions.push(or(lt(giftCardTransactions.at, at), and(eq(giftCardTransactions.at, at), lt(giftCardTransactions._id, id)))!);
  }
  const rows = (
    await getDb()
      .select()
      .from(giftCardTransactions)
      .where(and(...conditions))
      .orderBy(desc(giftCardTransactions.at), desc(giftCardTransactions._id))
      .limit(limit + 1)
  ).map(toTxRecord);
  const page = rows.slice(0, limit);
  return { transactions: page.map(toGiftCardTxRow), nextCursor: rows.length > limit ? historyCursor(page[page.length - 1]!) : null };
}

/**
 * A card's note, written by a manager (R12, G13: `gift_cards.manage`): what
 * the business wants to remember about it. Not money; the route audits the
 * change. Empty clears it.
 */
export async function updateGiftCardNote(params: { giftCardId: string; note: string }): Promise<{ number: string; before: string; after: string }> {
  const note = String(params.note ?? "").trim().slice(0, GIFT_CARD_NOTE_MAX);
  const giftCardId = idOf(params.giftCardId);
  // The note as it was (Mongo's `returnDocument: "before"`): read under a row lock in the same unit.
  const before = await withTransaction("gift-card.note", async (tx) => {
    const [card] = await tx
      .select({ number: giftCards.number, note: giftCards.note })
      .from(giftCards)
      .where(eq(giftCards._id, giftCardId))
      .limit(1)
      .for("update");
    if (!card) return null;
    await tx.update(giftCards).set({ note: note || null }).where(eq(giftCards._id, giftCardId));
    return card;
  });
  if (!before) throw new NotFoundError("Gift card");
  return { number: before.number, before: before.note ?? "", after: note };
}

/**
 * Move a card's expiry later by hand (R12, G13: `gift_cards.manage`, with a
 * reason): to the end of the business day `day`, on the business's clock
 * (R7), never before now nor before the date it has (`giftCardExtensionProblem`).
 * A card past its date can be spent again; a blocked one stays blocked. No
 * money moves, so no ledger row: the route's audit row keeps who, when, from
 * what to what and why. One conditional update on the date as read: two
 * managers, or the breakage job, racing it move it once.
 */
export async function extendGiftCardExpiry(params: {
  giftCardId: string;
  day: string;
  reason: string;
  now?: Date;
}): Promise<{ card: GiftCardView; before: string | null; after: string }> {
  const reason = String(params.reason ?? "").trim();
  if (reason.length < GIFT_CARD_EXTEND_REASON.min || reason.length > GIFT_CARD_EXTEND_REASON.max) {
    throw new ValidationError({ reason: [`Say why, in ${GIFT_CARD_EXTEND_REASON.min} to ${GIFT_CARD_EXTEND_REASON.max} characters`] });
  }
  if (!isDay(params.day)) throw new ValidationError({ day: ["Pick a day"] });
  const now = params.now ?? new Date();
  const { timeZone } = await readGiftCardSettings();
  const to = dayEnd(params.day, timeZone);
  const giftCardId = idOf(params.giftCardId);
  const card = await findCard(giftCardId, getDb());
  if (!card) throw new NotFoundError("Gift card");
  const problem = giftCardExtensionProblem(card, to, now);
  if (problem) throw new ValidationError({ day: [problem] });
  const [after] = await getDb()
    .update(giftCards)
    .set({ expiresAt: to })
    .where(and(eq(giftCards._id, giftCardId), inArray(giftCards.status, ["active", "redeemed", "blocked"]), sameInstant(giftCards.expiresAt, card.expiresAt)))
    .returning(CARD_COLUMNS);
  if (!after) throw new ConflictError(`Gift card ${card.number} changed while its expiry was being moved: look it up again`);
  return { card: toGiftCardView(toCardRecord(after), now), before: iso(card.expiresAt), after: to.toISOString() };
}

/**
 * What a printed card slip carries (R12, G13): its number, balance and expiry,
 * and the code for the barcode — `gift_cards.reveal` and a reason, as Show
 * code (the route audits it, never with the code). A void card prints none.
 */
export async function giftCardSlip(giftCardId: string, now = new Date()) {
  const [row] = await getDb()
    .select({ ...CARD_COLUMNS, ...CODE_COLUMNS })
    .from(giftCards)
    .where(eq(giftCards._id, idOf(giftCardId)))
    .limit(1);
  const card = row ? toCardRecord(row) : null;
  if (!card?.code) throw new NotFoundError("Gift card");
  if (card.status === "void") throw new ConflictError(`Gift card ${card.number} is void: it has no slip`);
  return {
    number: card.number,
    code: card.code,
    balance: card.balance,
    currency: card.currency,
    expiresAt: iso(card.expiresAt),
    status: effectiveGiftCardStatus(card, now),
    hasPin: Boolean(card.hasPin),
  };
}

export async function giftCardDetail(giftCardId: string, now = new Date()) {
  const card = await findCard(idOf(giftCardId), getDb());
  if (!card) throw new NotFoundError("Gift card");
  const [history, names] = await Promise.all([giftCardHistory(card._id), customerNames([card.customerId])]);
  return {
    card: {
      ...toGiftCardView(card, now),
      customerName: card.customerId ? (names.get(card.customerId) ?? null) : null,
      // The back office's own: who blocked it and why (R2). Not on the till's lookup answer.
      blockedAt: card.status === "blocked" ? iso(card.blockedAt) : null,
      blockedByName: card.status === "blocked" ? (card.blockedByName ?? null) : null,
      blockReason: card.status === "blocked" ? (card.blockReason ?? null) : null,
    },
    // The first page of its history (R12, G13); GET /api/gift-cards/:id/history reads on.
    transactions: history.transactions,
    historyCursor: history.nextCursor,
  };
}
