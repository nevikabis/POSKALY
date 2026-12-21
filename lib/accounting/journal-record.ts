import "server-only";

import { asc, inArray, type SQL } from "drizzle-orm";
import { journalLines, journals } from "@/lib/pg/schema";
import type { JournalPartyType, JournalSourceKind } from "@/lib/accounting/journal-sources";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import { executorOf, type Executor } from "@/lib/accounting/books-db";

/**
 * A journal as the services read one: its `journals` row and its
 * `journal_lines` rows put back together in the shape a lean MongoDB read
 * gave the document (models/journal.model.ts), ids as strings and the lines
 * in the order they were written. Every report is a grouping of `lines`.
 */

export interface JournalLineRecord {
  _id: string;
  accountId: string;
  /** The account's code when posted. */
  accountCode: string;
  systemKey: SystemAccountKey | null;
  debit: number;
  credit: number;
  memo?: string;
  partyType: JournalPartyType | null;
  partyId: string | null;
  locationId: string | null;
}

export interface JournalRecord {
  _id: string;
  number: string;
  date: Date;
  day: string;
  period: string;
  originalDate: Date | null;
  originalDay: string | null;
  redirectedFrom: string | null;
  currency: string;
  lines: JournalLineRecord[];
  amount: number;
  source: { kind: JournalSourceKind; id: string | null; ref: string | null };
  key: string;
  reversalOf: string | null;
  memo?: string;
  locationId: string | null;
  postedBy: { userId: string | null; name: string | null };
  createdAt: Date;
}

export type JournalRow = typeof journals.$inferSelect;
export type JournalLineRow = typeof journalLines.$inferSelect;

export function journalLineRecordOf(row: JournalLineRow): JournalLineRecord {
  return {
    _id: row._id,
    accountId: row.accountId,
    accountCode: row.accountCode,
    systemKey: row.systemKey ?? null,
    debit: Number(row.debit),
    credit: Number(row.credit),
    ...(row.memo !== null ? { memo: row.memo } : {}),
    partyType: row.partyType ?? null,
    partyId: row.partyId ?? null,
    locationId: row.locationId ?? null,
  };
}

export function journalRecordOf(row: JournalRow, lines: JournalLineRecord[]): JournalRecord {
  return {
    _id: row._id,
    number: row.number,
    date: row.date,
    day: row.day,
    period: row.period,
    originalDate: row.originalDate ?? null,
    originalDay: row.originalDay ?? null,
    redirectedFrom: row.redirectedFrom ?? null,
    currency: row.currency,
    lines,
    amount: Number(row.amount),
    source: { kind: row.sourceKind, id: row.sourceId ?? null, ref: row.sourceRef ?? null },
    key: row.key,
    reversalOf: row.reversalOf ?? null,
    ...(row.memo !== null ? { memo: row.memo } : {}),
    locationId: row.locationId ?? null,
    postedBy: { userId: row.postedByUserId ?? null, name: row.postedByName ?? null },
    createdAt: row.createdAt,
  };
}

/** The lines of these journals, by journal, in the order written. */
export async function linesOf(journalIds: readonly string[], executor: Executor = executorOf()): Promise<Map<string, JournalLineRecord[]>> {
  const byJournal = new Map<string, JournalLineRecord[]>();
  if (journalIds.length === 0) return byJournal;
  const rows = await executor
    .select()
    .from(journalLines)
    .where(inArray(journalLines.journalId, [...new Set(journalIds)]))
    .orderBy(asc(journalLines.journalId), asc(journalLines.position));
  for (const row of rows) {
    const list = byJournal.get(row.journalId);
    if (list) list.push(journalLineRecordOf(row));
    else byJournal.set(row.journalId, [journalLineRecordOf(row)]);
  }
  return byJournal;
}

/** Journal rows as records, their lines read in one query. */
export async function journalRecordsOf(rows: readonly JournalRow[], executor: Executor = executorOf()): Promise<JournalRecord[]> {
  const lines = await linesOf(rows.map((row) => row._id), executor);
  return rows.map((row) => journalRecordOf(row, lines.get(row._id) ?? []));
}

/** The journals matching `where`, in `orderBy` order (default: oldest first), as records. */
export async function findJournals(
  where: SQL | undefined,
  { orderBy, limit, executor = executorOf() }: { orderBy?: SQL[]; limit?: number; executor?: Executor } = {},
): Promise<JournalRecord[]> {
  const query = executor
    .select()
    .from(journals)
    .where(where)
    .orderBy(...(orderBy ?? [asc(journals._id)]));
  const rows = limit === undefined ? await query : await query.limit(limit);
  return journalRecordsOf(rows, executor);
}

/** One journal matching `where`, or null. */
export async function findJournal(where: SQL, executor: Executor = executorOf()): Promise<JournalRecord | null> {
  const [row] = await executor.select().from(journals).where(where).limit(1);
  if (!row) return null;
  return journalRecordOf(row, (await linesOf([row._id], executor)).get(row._id) ?? []);
}
