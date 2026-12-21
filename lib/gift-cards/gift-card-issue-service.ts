import "server-only";

import { and, eq, inArray, like, or, type SQL } from "drizzle-orm";
import { escapeLike } from "@/lib/access/pg-helpers";
import { postGiftCardImportSafely, postGiftCardSafely } from "@/lib/accounting/post-events";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { businessDay, dayEnd, isDay, resolveTimeZone } from "@/lib/dates/business-time";
import { generateGiftCardPin, hashGiftCardPin } from "@/lib/gift-cards/gift-card-codes";
import { sendIssuedGiftCardEmail } from "@/lib/gift-cards/gift-card-email";
import {
  checkGiftCardImportRows,
  GIFT_CARD_IMPORT_BATCH_PATTERN,
  GIFT_CARD_IMPORT_LIMITS,
  GIFT_CARD_ISSUE_PURPOSES,
  GIFT_CARD_NOTE_MAX,
  latestGiftCardExpiryDay,
  type CheckedGiftCardImportRow,
  type GiftCardImportProblem,
  type GiftCardImportRow,
  type GiftCardIssuePurpose,
} from "@/lib/gift-cards/gift-card-issue";
import { formatGiftCardCode, giftCardAmountProblem, giftCardExpiry } from "@/lib/gift-cards/gift-card-rules";
import {
  CARD_COLUMNS,
  duplicateKeyOn,
  findCard,
  findTxByKey,
  idOrNull,
  insertTx,
  toCardRecord,
  toTxRecord,
  trimmed,
  type GiftCardTxRecord,
} from "@/lib/gift-cards/gift-card-store";
import {
  peekMintedGiftCards,
  readGiftCardSettings,
  stashMinted,
  toGiftCardTxRow,
  toGiftCardView,
  uniqueCode,
  type GiftCardActor,
  type GiftCardCodeWithheld,
  type GiftCardTxRow,
  type GiftCardView,
  type MintedGiftCard,
} from "@/lib/gift-cards/gift-cards";
import { newId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { normalizeEmail } from "@/lib/parties/contact";
import { partyDefaultsFrom } from "@/lib/parties/party-settings";
import { getDb } from "@/lib/pg/client";
import { customers, giftCards, giftCardTransactions } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import type { GiftCardSettings } from "@/lib/settings/sections/gift-cards";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { type ISettingsData } from "@/lib/settings/settings-types";

/**
 * Gift cards with no sale behind them (gift card audit R6, G4): issued from
 * the back office, or imported from a file. The rules the screens share are
 * in gift-card-issue.ts; this is what writes.
 *
 * Both write the card and its `issue` row (no sale; `source` on both) in one
 * transaction, keyed so a retry writes nothing twice, and post after the
 * commit (`postGiftCard…Safely`; the reconcile replays both):
 * - issued: Dr gift_card_giveaway / Cr gift_card_liability, per card;
 * - imported: Dr opening_balance_equity / Cr gift_card_liability, per batch.
 *
 * A code is a bearer secret here as everywhere: never logged, never in a
 * problem (rows are named by number), shown once to whoever issued or
 * imported the card — and again to that same person on a retry while this
 * process keeps it (`stashMinted`, as a sale's answer). The routes therefore
 * do not keep their answers for replay (withApi's `idempotency` stores the
 * answer's body): the ledger keys are the replay protection.
 */

type TxDoc = GiftCardTxRecord;

const iso = (value: Date | null | undefined) => (value ? new Date(value).toISOString() : null);

/** A new card's code in its printed form, for an answer. */
function printed(card: MintedGiftCard, settings: GiftCardSettings): MintedGiftCard {
  return { ...card, code: formatGiftCardCode(card.code, settings.codeFormat) };
}

function businessTimeZone(settings: ISettingsData): string {
  return resolveTimeZone((settings.general as { timezone?: unknown } | undefined)?.timezone);
}

// ---------------------------------------------------------------------------
// Issuing one card from the back office (gift_cards.issue)
// ---------------------------------------------------------------------------

export interface IssueGiftCardInput {
  amount: number;
  purpose: GiftCardIssuePurpose;
  customerId?: string | null;
  recipientEmail?: string | null;
  note?: string | null;
  /** The business day the card lapses at the end of; null: never; absent: the settings' default, as at the till. */
  expiresOn?: string | null;
}

export interface IssuedGiftCard {
  card: GiftCardView;
  transaction: GiftCardTxRow;
  /** The code (printed form) and PIN: the first answer, and the same person's retry while this process keeps them. */
  giftCardSecret?: MintedGiftCard;
  /** A retry that came too late for the code: a manager shows it again (`gift_cards.reveal`). */
  giftCardCodeWithheld?: GiftCardCodeWithheld;
  /** The code went to the recipient's address. */
  emailed: boolean;
  replayed: boolean;
}

/**
 * Give a card with nothing paid for it (`gift_cards.issue`): a promotion,
 * compensation, another reason. Its amount within Settings → Gift cards'
 * smallest and largest, its expiry the settings' default unless a day is
 * chosen, a PIN when the business asks for one. One transaction: the card
 * and its `issue` row, keyed `issue:<user>:<idempotency key>` — a retry
 * issues once. Once committed: the journal, and the code by email when an
 * address was given.
 */
export async function issueGiftCard(
  input: IssueGiftCardInput,
  params: { actor: GiftCardActor; idempotencyKey: string; now?: Date; settings?: ISettingsData },
): Promise<IssuedGiftCard> {
  const idempotencyKey = String(params.idempotencyKey ?? "").trim();
  if (!idempotencyKey || idempotencyKey.length > 200) throw new ValidationError("An idempotency key is required");
  const now = params.now ?? new Date();
  const settingsData = params.settings ?? (await getSettingsLean());
  const { giftCards: settings, currency } = await readGiftCardSettings(settingsData);
  if (!settings.acceptRedemption) {
    throw new ValidationError("Gift cards are not taken as payment (Settings → Gift cards): a card issued now could not be spent");
  }

  const raw = Number(input.amount);
  const amount = quantizeToCurrency(raw, currency);
  if (!Number.isFinite(raw) || Math.abs(amount - raw) > 1e-9) throw new ValidationError({ amount: [`Enter an amount in ${currency}`] });
  const amountProblem = giftCardAmountProblem(amount, settings, currency);
  if (amountProblem) throw new ValidationError({ amount: [amountProblem] });
  if (!(GIFT_CARD_ISSUE_PURPOSES as readonly string[]).includes(input.purpose)) throw new ValidationError({ purpose: ["Choose why the card is given"] });
  const note = String(input.note ?? "").trim();
  if (note.length > GIFT_CARD_NOTE_MAX) throw new ValidationError({ note: [`A note is at most ${GIFT_CARD_NOTE_MAX} characters`] });
  const typedEmail = String(input.recipientEmail ?? "").trim();
  const recipientEmail = typedEmail ? normalizeEmail(typedEmail) : null;
  if (typedEmail && !recipientEmail) throw new ValidationError({ recipientEmail: ["Enter an email address"] });

  let expiresAt: Date | null;
  const timeZone = businessTimeZone(settingsData);
  if (input.expiresOn === undefined) expiresAt = giftCardExpiry(settings, now, timeZone);
  else if (input.expiresOn === null || input.expiresOn === "") expiresAt = null;
  else {
    const today = businessDay(now, timeZone);
    if (!isDay(input.expiresOn) || input.expiresOn < today || input.expiresOn > latestGiftCardExpiryDay(today)) {
      throw new ValidationError({ expiresOn: ["Choose an expiry from today, at most ten years ahead"] });
    }
    expiresAt = dayEnd(input.expiresOn, timeZone);
  }

  let customerId: string | null = null;
  if (input.customerId) {
    const id = idOrNull(input.customerId);
    const [found] = id ? await getDb().select({ _id: customers._id }).from(customers).where(eq(customers._id, id)).limit(1) : [];
    if (!found) throw new ValidationError({ customerId: ["That customer does not exist"] });
    customerId = found._id;
  }

  const key = `issue:${params.actor.id}:${idempotencyKey}`;
  const run = () =>
    withTransaction("gift-card.issue", async (tx) => {
      const existing = await findTxByKey(key, tx);
      if (existing) {
        if (Math.abs(existing.amount - amount) > 1e-9) throw new ConflictError("That Idempotency-Key was used to issue another gift card");
        const card = await findCard(existing.giftCardId, tx);
        if (!card) throw new NotFoundError("Gift card");
        return { card, row: existing, minted: null as MintedGiftCard | null };
      }
      const code = await uniqueCode(settings, tx);
      const pin = settings.pinRequired ? generateGiftCardPin(settings.pinLength) : null;
      const number = await nextDocumentNumberFor("giftCard", { seedFrom: { column: giftCards.number }, tx });
      const [created] = await tx
        .insert(giftCards)
        .values({
          number: number.trim(),
          code,
          last4: code.slice(-4),
          ...(pin ? { pinHash: await hashGiftCardPin(pin), hasPin: true } : { hasPin: false }),
          currency,
          initialValue: amount,
          balance: amount,
          loaded: amount,
          redeemed: 0,
          status: "active",
          expiresAt,
          issuedAt: now,
          issuedBy: params.actor.id,
          issuedByName: trimmed(params.actor.name),
          source: "backoffice",
          issuePurpose: input.purpose,
          customerId,
          ...(recipientEmail ? { recipientEmail } : {}),
          ...(note ? { note } : {}),
        })
        .returning(CARD_COLUMNS);
      const card = toCardRecord(created!);
      const row = await insertTx(
        {
          giftCardId: card._id,
          cardNumber: number,
          kind: "issue",
          amount,
          balanceAfter: amount,
          currency,
          source: "backoffice",
          key,
          by: params.actor.id,
          byName: params.actor.name,
          ...(note ? { note } : {}),
          at: now,
        },
        tx,
      );
      // accounting: gift_card_issue from the back office (Dr gift_card_giveaway / Cr gift_card_liability, at amount)
      return {
        card,
        row,
        minted: { giftCardId: String(card._id), number, code, pin, amount, expiresAt: iso(expiresAt) } as MintedGiftCard | null,
      };
    });

  let result: Awaited<ReturnType<typeof run>>;
  try {
    result = await run();
  } catch (error) {
    // The same key sent twice at once: the second finds the first's row.
    if (duplicateKeyOn(error) !== "key") throw error;
    result = await run();
  }

  const stashKey = `issue:${key}`;
  if (result.minted) stashMinted(stashKey, [result.minted]);
  const secret = result.minted ?? peekMintedGiftCards(stashKey)[0] ?? null;
  // G1/R6: the journal, after the commit (a replay posts nothing twice; the reconcile catches a lost one).
  await postGiftCardSafely(result.row._id);
  let emailed = false;
  if (result.minted && result.card.recipientEmail) {
    emailed = await sendIssuedGiftCardEmail(result.minted, result.card.recipientEmail, currency, settingsData).catch((error: unknown) => {
      console.error("Gift card: the issued card's email failed", result.card.number, error instanceof Error ? error.message : error);
      return false;
    });
  }
  return {
    card: toGiftCardView(result.card, now),
    transaction: toGiftCardTxRow(result.row),
    ...(secret
      ? { giftCardSecret: printed(secret, settings) }
      : { giftCardCodeWithheld: { giftCardId: String(result.card._id), number: result.card.number, last4: result.card.last4 } }),
    emailed,
    replayed: !result.minted,
  };
}

// ---------------------------------------------------------------------------
// Importing the cards a business already owes (gift_cards.import)
// ---------------------------------------------------------------------------

export interface GiftCardImportRowProblems {
  row: number;
  problems: GiftCardImportProblem[];
}

interface ImportContext {
  settingsData: ISettingsData;
  settings: GiftCardSettings;
  currency: string;
  timeZone: string;
}

async function importContext(now: Date, settings?: ISettingsData): Promise<ImportContext & { today: string; defaultCountry: string | null }> {
  const settingsData = settings ?? (await getSettingsLean());
  const { giftCards, currency } = await readGiftCardSettings(settingsData);
  const timeZone = businessTimeZone(settingsData);
  return {
    settingsData,
    settings: giftCards,
    currency,
    timeZone,
    today: businessDay(now, timeZone),
    defaultCountry: partyDefaultsFrom(settingsData).defaultCountry ?? null,
  };
}

/**
 * Every row checked on its own, against the file, and against the database:
 * a code already on a card (`code_taken`), a customer no phone or email
 * names (`customer_unknown`). Rows with no problem get their customer's id.
 */
async function checkImportRows(
  rows: readonly GiftCardImportRow[],
  context: Awaited<ReturnType<typeof importContext>>,
  executor: Executor = getDb(),
): Promise<Array<CheckedGiftCardImportRow & { customerId: string | null }>> {
  const checked = checkGiftCardImportRows(rows, {
    currency: context.currency,
    maxValue: context.settings.maxValue,
    today: context.today,
    defaultCountry: context.defaultCountry,
  });
  const codes = [...new Set(checked.map((row) => row.code).filter(Boolean))];
  const taken = new Set(
    codes.length ? (await executor.select({ code: giftCards.code }).from(giftCards).where(inArray(giftCards.code, codes))).map((card) => card.code) : [],
  );
  const emails = [...new Set(checked.filter((row) => row.customer?.kind === "email").map((row) => row.customer!.value))];
  const phones = [...new Set(checked.filter((row) => row.customer?.kind === "phone").map((row) => row.customer!.value))];
  const contacts: SQL[] = [...(emails.length ? [inArray(customers.email, emails)] : []), ...(phones.length ? [inArray(customers.phone, phones)] : [])];
  const found = contacts.length
    ? await executor
        .select({ _id: customers._id, email: customers.email, phone: customers.phone })
        .from(customers)
        .where(or(...contacts))
    : [];
  const byContact = new Map<string, string>();
  for (const customer of found) {
    if (customer.email) byContact.set(`email:${customer.email}`, customer._id);
    if (customer.phone) byContact.set(`phone:${customer.phone}`, customer._id);
  }
  return checked.map((row) => {
    if (row.code && taken.has(row.code)) row.problems.push("code_taken");
    const customerId = row.customer ? (byContact.get(`${row.customer.kind}:${row.customer.value}`) ?? null) : null;
    if (row.customer && !customerId) row.problems.push("customer_unknown");
    return { ...row, customerId };
  });
}

export interface GiftCardImportPreview {
  currency: string;
  rows: number;
  valid: number;
  invalid: number;
  /** Σ of the valid rows' balances. */
  amount: number;
  /** Valid rows with no code: a new one is made for each. */
  newCodes: number;
  /** Rows with problems, by row number (never their codes). */
  problems: GiftCardImportRowProblems[];
}

/** Step 1 of an import: every row checked, nothing written. */
export async function previewGiftCardImport(rows: readonly GiftCardImportRow[], options: { now?: Date; settings?: ISettingsData } = {}): Promise<GiftCardImportPreview> {
  if (rows.length > GIFT_CARD_IMPORT_LIMITS.rows) throw new ValidationError(`A file holds at most ${GIFT_CARD_IMPORT_LIMITS.rows} gift cards`);
  const context = await importContext(options.now ?? new Date(), options.settings);
  const checked = await checkImportRows(rows, context);
  const valid = checked.filter((row) => row.problems.length === 0);
  return {
    currency: context.currency,
    rows: checked.length,
    valid: valid.length,
    invalid: checked.length - valid.length,
    amount: quantizeToCurrency(valid.reduce((sum, row) => sum + row.balance, 0), context.currency),
    newCodes: valid.filter((row) => !row.code).length,
    problems: checked.filter((row) => row.problems.length > 0).map((row) => ({ row: row.row, problems: row.problems })),
  };
}


const rowOfKey = (key: string) => Number(key.split(":")[2]);

export interface GiftCardImportBatchResult {
  batchId: string;
  imported: number;
  amount: number;
  /** The cards this batch wrote, by row: number and last four, never the code. */
  cards: Array<{ row: number; giftCardId: string; number: string; last4: string }>;
  /**
   * Codes made for rows with none, printed form: shown once to whoever
   * imported them, and again on their own retry while this process keeps
   * them. A row the file left without a code and not listed here: a manager
   * shows its code again (`gift_cards.reveal`).
   */
  newCodes: Array<{ row: number; number: string; code: string }>;
  /** Rows not written, by row number. */
  problems: GiftCardImportRowProblems[];
  replayed: boolean;
}

/**
 * Step 2: one batch of the file (at most `GIFT_CARD_IMPORT_LIMITS.batch`
 * rows), checked again and written in one transaction — each card with its
 * `issue` row keyed `import:<batchId>:<row>`. Rows that fail the check now (a
 * code taken since the preview) are left out and named. A batch is written
 * once: sent again, it answers what it wrote and writes nothing more, so its
 * one journal (Σ of its cards) stays whole. Imported cards carry no PIN (the
 * file has none; a manager may set one).
 */
export async function importGiftCardBatch(params: {
  batchId: string;
  rows: readonly GiftCardImportRow[];
  actor: GiftCardActor;
  now?: Date;
  settings?: ISettingsData;
}): Promise<GiftCardImportBatchResult> {
  const batchId = String(params.batchId ?? "").trim();
  if (!GIFT_CARD_IMPORT_BATCH_PATTERN.test(batchId)) throw new ValidationError({ batchId: ["A batch id is 8 to 80 letters, digits, - or _"] });
  if (params.rows.length === 0) throw new ValidationError({ rows: ["The batch has no rows"] });
  if (params.rows.length > GIFT_CARD_IMPORT_LIMITS.batch) throw new ValidationError({ rows: [`A batch is at most ${GIFT_CARD_IMPORT_LIMITS.batch} rows`] });
  if (new Set(params.rows.map((row) => row.row)).size !== params.rows.length) throw new ValidationError({ rows: ["Each row number once"] });
  const now = params.now ?? new Date();
  const context = await importContext(now, params.settings);
  const prefix = `import:${batchId}:`;
  const stashKey = `import:${params.actor.id}:${batchId}`;
  type Minted = MintedGiftCard & { row: number };

  const run = () =>
    withTransaction("gift-card.import", async (tx) => {
      const earlier = (
        await tx
          .select()
          .from(giftCardTransactions)
          .where(and(like(giftCardTransactions.key, `${escapeLike(prefix)}%`), eq(giftCardTransactions.kind, "issue")))
      ).map(toTxRecord);
      if (earlier.length > 0) return { written: earlier, problems: [] as GiftCardImportRowProblems[], minted: [] as Minted[], replayed: true };
      const checked = await checkImportRows(params.rows, context, tx);
      const problems = checked.filter((row) => row.problems.length > 0).map((row) => ({ row: row.row, problems: row.problems }));
      const valid = checked.filter((row) => row.problems.length === 0);
      const fileCodes = new Set(valid.map((row) => row.code).filter(Boolean));
      const cards: Array<typeof giftCards.$inferInsert> = [];
      const ledger: Array<typeof giftCardTransactions.$inferInsert> = [];
      const minted: Minted[] = [];
      for (const row of valid) {
        let code = row.code;
        if (!code) {
          // A made code repeats neither a card's (uniqueCode) nor one this batch is about to write.
          do code = await uniqueCode(context.settings, tx);
          while (fileCodes.has(code));
          fileCodes.add(code);
        }
        const _id = newId();
        const number = await nextDocumentNumberFor("giftCard", { seedFrom: { column: giftCards.number }, tx });
        const expiresAt = row.expiresOn ? dayEnd(row.expiresOn, context.timeZone) : null;
        const note = trimmed(row.note);
        cards.push({
          _id,
          number: number.trim(),
          code,
          last4: code.slice(-4),
          hasPin: false,
          currency: context.currency,
          initialValue: row.balance,
          balance: row.balance,
          loaded: row.balance,
          redeemed: 0,
          status: "active",
          expiresAt,
          issuedAt: now,
          issuedBy: params.actor.id,
          issuedByName: trimmed(params.actor.name),
          source: "import",
          importBatchId: batchId,
          customerId: row.customerId,
          ...(note ? { note } : {}),
        });
        ledger.push({
          giftCardId: _id,
          cardNumber: number.trim(),
          kind: "issue",
          amount: row.balance,
          balanceAfter: row.balance,
          currency: context.currency,
          source: "import",
          key: `${prefix}${row.row}`,
          by: params.actor.id,
          byName: trimmed(params.actor.name),
          ...(note ? { note } : {}),
          at: now,
        });
        if (!row.code) minted.push({ row: row.row, giftCardId: _id, number, code, pin: null, amount: row.balance, expiresAt: iso(expiresAt) });
      }
      if (cards.length === 0) return { written: [] as TxDoc[], problems, minted, replayed: false };
      await tx.insert(giftCards).values(cards);
      const written = (await tx.insert(giftCardTransactions).values(ledger).returning()).map(toTxRecord);
      // accounting: gift_card_import (Dr opening_balance_equity / Cr gift_card_liability, at Σ the batch: one journal)
      return { written, problems, minted, replayed: false };
    });

  let result: Awaited<ReturnType<typeof run>>;
  try {
    result = await run();
  } catch (error) {
    const index = duplicateKeyOn(error);
    // The same batch sent twice at once: the second finds the first's rows.
    if (index === "key") result = await run();
    else if (index === "code") throw new ConflictError("A code in this batch was put on another gift card meanwhile: check the file again");
    else throw error;
  }

  if (result.minted.length > 0) stashMinted(stashKey, result.minted);
  // G1/R6: the batch's journal, after the commit (the reconcile replays a lost one).
  if (result.written.length > 0) await postGiftCardImportSafely(batchId);

  const cardIds = result.written.map((row) => row.giftCardId);
  const last4 = new Map(
    (cardIds.length ? await getDb().select({ _id: giftCards._id, last4: giftCards.last4 }).from(giftCards).where(inArray(giftCards._id, cardIds)) : []).map(
      (card) => [String(card._id), card.last4],
    ),
  );
  // The importer's own retry reads the made codes back while this process keeps them; the key holds their id.
  const made = (result.replayed ? (peekMintedGiftCards(stashKey) as Minted[]) : result.minted).filter((card) => typeof card.row === "number");
  return {
    batchId,
    imported: result.written.length,
    amount: quantizeToCurrency(result.written.reduce((sum, row) => sum + row.amount, 0), context.currency),
    cards: result.written
      .map((row) => ({ row: rowOfKey(row.key), giftCardId: String(row.giftCardId), number: row.cardNumber, last4: last4.get(String(row.giftCardId)) ?? "" }))
      .sort((a, b) => a.row - b.row),
    newCodes: made
      .map((card) => ({ row: card.row, number: card.number, code: formatGiftCardCode(card.code, context.settings.codeFormat) }))
      .sort((a, b) => a.row - b.row),
    problems: result.problems,
    replayed: result.replayed,
  };
}
