import "server-only";

import { and, asc, desc, eq, gte, inArray, isNotNull, lte, or, sql } from "drizzle-orm";
import { isUniqueViolation } from "@/lib/api/errors";
import { escapeLike } from "@/lib/access/pg-helpers";
import { businessDay, businessMonth } from "@/lib/dates/business-time";
import { getDb } from "@/lib/pg/client";
import { fiscalPeriods, journalLines, journals } from "@/lib/pg/schema";
import { runTransaction } from "@/lib/pg/transaction";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { accountingContext, type AccountingContext } from "@/lib/accounting/accounting-context";
import { resolveAccountRefs } from "@/lib/accounting/accounts";
import { idOrNull } from "@/lib/accounting/books-db";
import type { JournalSourceKind } from "@/lib/accounting/journal-sources";
import { findJournal, findJournals, type JournalRecord } from "@/lib/accounting/journal-record";
import {
  applyPeriodClose,
  assertBalanced,
  ClosedPeriodError,
  datedBeforeThisMonth,
  interBranchLines,
  journalKey,
  normalizeLines,
  reverseLines,
  type JournalLineInput,
} from "@/lib/accounting/journal-lines";

/**
 * Writing journals (D-E11, PLAN §4.7).
 *
 * - **Balanced or refused.** `postJournal` rounds each line to the currency
 *   and throws `JournalUnbalancedError` unless the debits equal the credits;
 *   a rule never gets a "close enough" journal.
 * - **Idempotent by key.** The same key posts once: a second call answers
 *   `replayed` with the first journal and writes nothing, whatever its lines.
 * - **Append-only.** Nothing here updates or deletes a journal (a trigger
 *   refuses both); `reverseJournal` posts the mirror image instead.
 * - **Dated in the business timezone, never into a closed period.**
 * - **Each branch balanced.** Lines at more than one branch get the
 *   `inter_branch` lines that balance each (journal-lines.ts); the journal's
 *   amount stays the event's.
 *
 * A journal and its lines are written in one transaction, so nobody reads
 * one without the other, as the MongoDB document was one write.
 *
 * These throw. The best-effort wrappers that never fail an operational write
 * are `post…Safely` in lib/accounting/post-events.ts.
 */

export { applyPeriodClose, journalKey };
export type { JournalLineRecord, JournalRecord } from "@/lib/accounting/journal-record";

/** A journal's and a line's memo, at most. */
export const JOURNAL_MEMO_MAX_LENGTH = 500;
/** Lines a journal holds, at most (and at least 2). */
export const JOURNAL_MAX_LINES = 500;

/** A document id as the callers hold it: a string, or a value that reads as one. */
type IdLike = string | { toString(): string };

export interface JournalActor {
  userId?: string | null;
  name?: string | null;
}

export interface PostJournalInput {
  /** Unique per event, from the source document: `sale:<id>`, `sale:<id>:void`. */
  key: string;
  /** When the event happened. A closed period moves it forward, never back. */
  date: Date;
  lines: readonly JournalLineInput[];
  source: { kind: JournalSourceKind; id?: IdLike | null; ref?: string | null };
  memo?: string | null;
  /** The document's branch, when the whole event happened at one. */
  locationId?: string | null;
  postedBy?: JournalActor | null;
  reversalOf?: IdLike | null;
}

export interface PostJournalOptions {
  /** A journal typed by hand: every account must be active. */
  requireActiveAccounts?: boolean;
  /** A journal typed by hand: refused (`ClosedPeriodError`) rather than moved out of a closed period. */
  refuseClosedPeriod?: boolean;
  /** Already read in this call (the reconcile reads it once per run). */
  context?: AccountingContext;
}

export type PostJournalResult =
  | { status: "posted"; journal: JournalRecord }
  | { status: "replayed"; journal: JournalRecord }
  | { status: "empty" };

/**
 * The last closed instant, cached for the process.
 *
 * The cached copy serves the screens and the postings dated in this month,
 * which no close can reach. Another process sees a close within the minute,
 * so a posting dated back and a journal typed by hand read the database
 * (`fresh`): a stale copy would date a journal into a month closed a moment
 * ago, and the month would no longer read what its close recorded (G2). The
 * close and reopen paths invalidate this process's copy.
 */
let closedThroughCache: { value: Date | null; at: number } | null = null;
const CLOSED_THROUGH_TTL_MS = 60_000;

export function invalidateClosedPeriodCache(): void {
  closedThroughCache = null;
}

export async function getClosedThrough({ fresh = false }: { fresh?: boolean } = {}): Promise<Date | null> {
  if (!fresh && closedThroughCache && Date.now() - closedThroughCache.at < CLOSED_THROUGH_TTL_MS) {
    return closedThroughCache.value;
  }
  const [latest] = await getDb()
    .select({ to: fiscalPeriods.to })
    .from(fiscalPeriods)
    .where(eq(fiscalPeriods.status, "closed"))
    .orderBy(desc(fiscalPeriods.to))
    .limit(1);
  closedThroughCache = { value: latest?.to ?? null, at: Date.now() };
  return closedThroughCache.value;
}

/** The label of the closed period an instant falls in (the redirect's "belongs to"). */
async function closedPeriodLabel(date: Date, timezone: string): Promise<string> {
  const [period] = await getDb()
    .select({ label: fiscalPeriods.label })
    .from(fiscalPeriods)
    .where(and(eq(fiscalPeriods.status, "closed"), lte(fiscalPeriods.from, date), gte(fiscalPeriods.to, date)))
    .limit(1);
  return period?.label ?? businessMonth(date, timezone);
}

function clip(text: string | null | undefined): string | null {
  const value = text?.trim();
  if (!value) return null;
  return value.length > JOURNAL_MEMO_MAX_LENGTH ? `${value.slice(0, JOURNAL_MEMO_MAX_LENGTH - 1)}…` : value;
}

const journalByKey = (key: string) => findJournal(eq(journals.key, key));

export async function postJournal(
  input: PostJournalInput,
  options: PostJournalOptions = {},
): Promise<PostJournalResult> {
  const key = input.key?.trim();
  if (!key) throw new Error("A journal needs a key");
  if (!(input.date instanceof Date) || Number.isNaN(input.date.getTime())) {
    throw new Error("A journal needs a valid date");
  }

  const existing = await journalByKey(key);
  if (existing) return { status: "replayed", journal: existing };

  const ctx = options.context ?? (await accountingContext());
  const lines = normalizeLines(input.lines, ctx.currency);
  if (lines.length === 0) return { status: "empty" };
  const amount = assertBalanced(lines);
  // Gap 6: what the branches owe one another, so each branch's lines balance (never refused as inactive).
  const interBranch = interBranchLines(lines, ctx.currency);
  const accounts = [
    ...(await resolveAccountRefs(
      lines.map((line) => line.account),
      { requireActive: options.requireActiveAccounts === true },
    )),
    ...(interBranch.length > 0 ? await resolveAccountRefs(interBranch.map((line) => line.account)) : []),
  ];
  const written = [...lines, ...interBranch];
  // What the Mongo model's validator held: a journal has between 2 and 500 lines.
  if (written.length < 2 || written.length > JOURNAL_MAX_LINES) {
    throw new Error("Journal validation failed: lines: A journal has between 2 and 500 lines");
  }

  const closedThrough = await getClosedThrough({ fresh: datedBeforeThisMonth(input.date, new Date(), ctx.timezone) });
  const { date, redirected } = applyPeriodClose(input.date, closedThrough);
  if (redirected && options.refuseClosedPeriod) throw new ClosedPeriodError(closedThrough!);
  const day = businessDay(date, ctx.timezone);
  const number = await nextDocumentNumberFor("journal", { seedFrom: { column: journals.number } });
  const reversalOf = idOrNull(input.reversalOf);

  const row: typeof journals.$inferInsert = {
    number,
    date,
    day,
    period: day.slice(0, 7),
    originalDate: redirected ? input.date : null,
    originalDay: redirected ? businessDay(input.date, ctx.timezone) : null,
    redirectedFrom: redirected ? await closedPeriodLabel(input.date, ctx.timezone) : null,
    currency: ctx.currency,
    amount,
    sourceKind: input.source.kind,
    sourceId: idOrNull(input.source.id),
    sourceRef: input.source.ref?.trim() || null,
    key,
    reversalOf,
    memo: clip(input.memo),
    locationId: idOrNull(input.locationId),
    postedByUserId: idOrNull(input.postedBy?.userId),
    postedByName: input.postedBy?.name?.trim() || null,
  };

  try {
    const journalId = await runTransaction("accounting.journal", async (tx) => {
      const [created] = await tx.insert(journals).values(row).returning({ _id: journals._id });
      await tx.insert(journalLines).values(
        written.map((line, index) => ({
          journalId: created!._id,
          day,
          position: index,
          accountId: accounts[index]!.id,
          accountCode: accounts[index]!.code,
          systemKey: accounts[index]!.systemKey,
          debit: line.debit,
          credit: line.credit,
          memo: clip(line.memo),
          partyType: line.partyId ? (line.partyType ?? null) : null,
          partyId: idOrNull(line.partyId),
          locationId: idOrNull(line.locationId),
        })),
      );
      return created!._id;
    });
    const created = await findJournal(eq(journals._id, journalId));
    return { status: "posted", journal: created! };
  } catch (error) {
    if (isUniqueViolation(error)) {
      // A concurrent post of the same event won (or this journal's original
      // was reversed meanwhile): the key, or the one-reversal index, absorbs it.
      const winner =
        (await journalByKey(key)) ?? (reversalOf ? await findJournal(eq(journals.reversalOf, reversalOf)) : null);
      if (winner) return { status: "replayed", journal: winner };
    }
    throw error;
  }
}

export interface ReverseJournalOptions {
  /** Default `reversal:<the original's key>`. */
  key?: string;
  /** Default: the original's own event date, so the reversal cancels in the period it belongs to. */
  date?: Date;
  memo?: string | null;
  postedBy?: JournalActor | null;
}

/**
 * Posts the mirror image of a journal: every debit a credit, on the same
 * accounts, branches and parties, with `reversalOf` naming the original.
 * One reversal per journal (a second call replays the first).
 *
 * Dated by default with the original's event date, never "today": a
 * correction reversed on today's date charges the original's month twice. A
 * closed period moves it forward as any other journal.
 */
export async function reverseJournal(
  journalId: IdLike,
  options: ReverseJournalOptions = {},
): Promise<PostJournalResult> {
  const id = idOrNull(journalId);
  const original = id ? await findJournal(eq(journals._id, id)) : null;
  if (!original) throw new Error(`No such journal: ${String(journalId)}`);
  const already = await findJournal(eq(journals.reversalOf, original._id));
  if (already) return { status: "replayed", journal: already };

  return postJournal({
    key: options.key ?? journalKey("reversal", original.key),
    date: options.date ?? original.originalDate ?? original.date,
    lines: reverseLines(original.lines).map((line) => ({
      account: { accountId: line.accountId },
      debit: line.debit,
      credit: line.credit,
      memo: line.memo,
      partyType: line.partyType ?? null,
      partyId: line.partyId,
      locationId: line.locationId,
    })),
    source: { kind: original.source.kind, id: original.source.id, ref: original.source.ref },
    memo: options.memo ?? `Reversal of ${original.number}`,
    locationId: original.locationId,
    postedBy: options.postedBy ?? null,
    reversalOf: original._id,
  });
}

/** `key` itself, or a rebuild of it (`<key>:r<n>`). */
export function keyOrRebuildOf(key: string) {
  return or(
    eq(journals.key, key),
    and(sql`${journals.key} like ${`${escapeLike(key)}:r%`}`, sql`${journals.key} ~ ${`^${escapeRegex(key)}:r[0-9]+$`}`),
  );
}

/** `text` with a POSIX regular expression's special characters taken literally. */
export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Which of these journals a reversal names. */
export async function reversedAmong(journalIds: readonly string[]): Promise<Set<string>> {
  if (journalIds.length === 0) return new Set();
  const rows = await getDb()
    .select({ reversalOf: journals.reversalOf })
    .from(journals)
    .where(and(isNotNull(journals.reversalOf), inArray(journals.reversalOf, [...journalIds])));
  return new Set(rows.map((row) => row.reversalOf!));
}

/**
 * The journals posted under a key: the original and its rebuilds (`<key>:r<n>`, the
 * reconcile's), oldest first, and which of them are live (not reversed). A void reverses the
 * live ones; the reconcile compares the live one with the rules.
 */
export async function journalChain(key: string): Promise<{ chain: JournalRecord[]; live: JournalRecord[] }> {
  const chain = await findJournals(keyOrRebuildOf(key), { orderBy: [asc(journals._id)] });
  if (chain.length === 0) return { chain, live: [] };
  const reversed = await reversedAmong(chain.map((journal) => journal._id));
  return { chain, live: chain.filter((journal) => !reversed.has(journal._id)) };
}
