import "server-only";

import { and, desc, eq, inArray, lte, or, sql } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { audit } from "@/lib/audit";
import { businessDay, dayEnd, isDay } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { nextDocumentNumber } from "@/lib/numbering";
import { getDb } from "@/lib/pg/client";
import { journalLines, journals, taxSettlements, type TaxSettlementBranchJson } from "@/lib/pg/schema";
import { accountingContext } from "@/lib/accounting/accounting-context";
import type { AccountingActor, AccountingViewer } from "@/lib/accounting/accounting-actor";
import { actorValues, idOf } from "@/lib/accounting/books-db";
import { systemAccount } from "@/lib/accounting/accounts";
import { getClosedThrough } from "@/lib/accounting/journal";
import { cashBranchOf, requireMoneyAccount } from "@/lib/accounting/money-accounts";
import { accountLabels, documentInstant, isDuplicateKey, labelOf, OBJECT_ID, type AccountLabel } from "@/lib/accounting/money-docs";
import { postTaxSettlementSafely } from "@/lib/accounting/post-events";
import { taxSettlementRecordOf, type TaxSettlementRecord } from "@/lib/accounting/tax-settlement-postings";

/**
 * G15 (2026-10-26 tax review): settling a tax period with the authority —
 * what used to need a journal typed by hand.
 *
 * The output tax owed, less the input tax reclaimed (plus, when included, the
 * withholding tax held back from suppliers, G16), as each account's balance
 * stood at the end of the period's last day, is paid from a cash or bank
 * account — or, below zero, received back into it. One journal clears the
 * balances branch by branch (lib/accounting/tax-settlement-postings.ts), so
 * the tax accounts read zero for the period settled while later sales keep
 * adding to them. The tax report leaves settlements out of its figures (they
 * move the accounts without being tax charged) and lists them on their own.
 *
 * Optional throughout: a business that settles with a manual journal, or not
 * at all here, keeps doing so.
 *
 * Who: `accounting.journal` records, `accounting.reverse` reverses (the
 * mirror journal, dated now; the original stays). The balances are the whole
 * business's, so only someone who sees every branch settles.
 */

const RECORD_PERMISSION = "accounting.journal";
const REVERSE_PERMISSION = "accounting.reverse";
const LIST_LIMIT = 100;

export interface TaxSettlementPreview {
  periodTo: string;
  currency: string;
  outputTax: number;
  inputTax: number;
  withholdingTax: number;
  /** output − input (+ withholding when included): paid when above zero, received when below. */
  net: number;
  netWithWithholding: number;
  byBranch: TaxSettlementBranchJson[];
  /** The last settlement still posted, when there is one: a new one starts after its period. */
  lastSettledTo: string | null;
  canSettle: boolean;
}

export interface TaxSettlementView {
  id: string;
  number: string;
  day: string;
  periodFrom: string;
  periodTo: string;
  outputTax: number;
  inputTax: number;
  withholdingTax: number;
  amount: number;
  currency: string;
  account: AccountLabel;
  reference: string | null;
  note: string | null;
  status: "posted" | "reversed";
  reversedAt: string | null;
  reversedBy: string | null;
  reversalReason: string | null;
  createdBy: string | null;
  can: { reverse: boolean };
}

export interface CreateTaxSettlementInput {
  periodFrom: string;
  periodTo: string;
  /** The day the money moved; absent: today. */
  day?: string | null;
  accountId: string;
  /** G16: pay the withholding tax held back from suppliers with it. */
  includeWithholding?: boolean;
  reference?: string | null;
  note?: string | null;
  requestKey?: string;
}

type Viewer = Pick<AccountingViewer, "permissions" | "scope">;

const text = (value: string | null | undefined) => value?.trim() || null;
const iso = (value: Date | null | undefined) => (value ? new Date(value).toISOString() : null);

function canSettle(viewer: Viewer): boolean {
  return hasPermission(viewer.permissions, RECORD_PERMISSION) && viewer.scope.locationIds === null;
}

function assertWholeBusiness(viewer: Viewer, what: string): void {
  if (viewer.scope.locationIds !== null) throw new AuthorizationError(`Only someone who sees every branch can ${what}`);
}

/**
 * Each tax account's balance by branch through the end of `periodTo` (output
 * and withholding: credit − debit; input: debit − credit), as the journals
 * stand: what a settlement for the period clears. Every settlement journal
 * counts whatever its date (it is dated when the money moved, after the
 * period it cleared), and so does its reversal: a period settled is not owed
 * again, a settlement reversed makes it owed again.
 */
async function balancesThrough(periodTo: string, currency: string): Promise<TaxSettlementBranchJson[]> {
  const q = (value: number) => quantizeToCurrency(value, currency);
  const [output, input, withholding] = await Promise.all([
    systemAccount("output_tax_payable"),
    systemAccount("input_tax_receivable"),
    systemAccount("withholding_tax_payable"),
  ]);
  const rows = await getDb()
    .select({
      locationId: journalLines.locationId,
      accountId: journalLines.accountId,
      debit: sql<string>`coalesce(sum(${journalLines.debit}), 0)`,
      credit: sql<string>`coalesce(sum(${journalLines.credit}), 0)`,
    })
    .from(journalLines)
    .innerJoin(journals, eq(journals._id, journalLines.journalId))
    .where(
      and(
        inArray(journalLines.accountId, [output.id, input.id, withholding.id]),
        or(lte(journalLines.day, periodTo), eq(journals.sourceKind, "tax_settlement")),
      ),
    )
    .groupBy(journalLines.locationId, journalLines.accountId);
  const byBranch = new Map<string, TaxSettlementBranchJson>();
  for (const row of rows) {
    const key = row.locationId ?? "";
    const entry = byBranch.get(key) ?? { locationId: row.locationId ?? null, output: 0, input: 0, withholding: 0 };
    const debit = Number(row.debit) || 0;
    const credit = Number(row.credit) || 0;
    if (row.accountId === output.id) entry.output = q(entry.output + credit - debit);
    else if (row.accountId === input.id) entry.input = q(entry.input + debit - credit);
    else entry.withholding = q(entry.withholding + credit - debit);
    byBranch.set(key, entry);
  }
  return [...byBranch.values()].filter((entry) => entry.output !== 0 || entry.input !== 0 || entry.withholding !== 0);
}

/** What settling through `periodTo` would clear (the dialog's figures). */
export async function previewTaxSettlement(periodTo: string, viewer: Viewer): Promise<TaxSettlementPreview> {
  if (!isDay(periodTo)) throw new ValidationError({ periodTo: ["Choose a day"] });
  const { currency } = await accountingContext();
  const q = (value: number) => quantizeToCurrency(value, currency);
  const [byBranch, [last]] = await Promise.all([
    balancesThrough(periodTo, currency),
    getDb()
      .select({ periodTo: taxSettlements.periodTo })
      .from(taxSettlements)
      .where(eq(taxSettlements.status, "posted"))
      .orderBy(desc(taxSettlements.periodTo))
      .limit(1),
  ]);
  const outputTax = q(byBranch.reduce((sum, entry) => sum + entry.output, 0));
  const inputTax = q(byBranch.reduce((sum, entry) => sum + entry.input, 0));
  const withholdingTax = q(byBranch.reduce((sum, entry) => sum + entry.withholding, 0));
  return {
    periodTo,
    currency,
    outputTax,
    inputTax,
    withholdingTax,
    net: q(outputTax - inputTax),
    netWithWithholding: q(outputTax - inputTax + withholdingTax),
    byBranch,
    lastSettledTo: last?.periodTo ?? null,
    canSettle: canSettle(viewer),
  };
}

async function views(docs: TaxSettlementRecord[], viewer: Viewer): Promise<TaxSettlementView[]> {
  const accounts = await accountLabels(docs.map((doc) => doc.accountId));
  return docs.map((doc) => ({
    id: doc._id,
    number: doc.number,
    day: doc.day,
    periodFrom: doc.periodFrom,
    periodTo: doc.periodTo,
    outputTax: doc.outputTax,
    inputTax: doc.inputTax,
    withholdingTax: doc.withholdingTax,
    amount: doc.amount,
    currency: doc.currency,
    account: labelOf(accounts, doc.accountId),
    reference: doc.reference,
    note: doc.note,
    status: doc.status === "reversed" ? "reversed" : "posted",
    reversedAt: iso(doc.reversedAt),
    reversedBy: doc.reversedByName,
    reversalReason: doc.reversalReason,
    createdBy: doc.createdByName,
    can: { reverse: doc.status === "posted" && hasPermission(viewer.permissions, REVERSE_PERMISSION) && viewer.scope.locationIds === null },
  }));
}

/** The settlements whose period ends within `from`–`to`, newest first. */
export async function listTaxSettlements(query: { from: string; to: string }, viewer: Viewer): Promise<TaxSettlementView[]> {
  const rows = await getDb()
    .select()
    .from(taxSettlements)
    .where(and(sql`${taxSettlements.periodTo} >= ${query.from}`, sql`${taxSettlements.periodTo} <= ${query.to}`))
    .orderBy(desc(taxSettlements.periodTo), desc(taxSettlements._id))
    .limit(LIST_LIMIT);
  return views(rows.map(taxSettlementRecordOf), viewer);
}

async function settlementWhere(where: ReturnType<typeof eq>): Promise<TaxSettlementRecord | null> {
  const [row] = await getDb().select().from(taxSettlements).where(where).limit(1);
  return row ? taxSettlementRecordOf(row) : null;
}

export async function createTaxSettlement(input: CreateTaxSettlementInput, actor: AccountingActor, now = new Date()): Promise<TaxSettlementView> {
  if (!hasPermission(actor.permissions, RECORD_PERMISSION)) throw new AuthorizationError("You cannot settle tax");
  assertWholeBusiness(actor, "settle tax");
  if (input.requestKey) {
    const existing = await settlementWhere(eq(taxSettlements.requestKey, input.requestKey));
    if (existing) return (await views([existing], actor))[0]!;
  }
  if (!isDay(input.periodFrom)) throw new ValidationError({ periodFrom: ["Choose a day"] });
  if (!isDay(input.periodTo)) throw new ValidationError({ periodTo: ["Choose a day"] });
  if (input.periodFrom > input.periodTo) throw new ValidationError({ periodTo: ["The period ends before it starts"] });
  const { currency, timezone } = await accountingContext();
  const q = (value: number) => quantizeToCurrency(value, currency);
  const today = businessDay(now, timezone);
  if (input.periodTo > today) throw new ValidationError({ periodTo: ["A period still to come cannot be settled"] });
  const { date, day } = documentInstant(input.day, timezone, now);
  if (day < input.periodTo) throw new ValidationError({ day: ["The money moves on or after the period's last day"] });
  const closed = await getClosedThrough({ fresh: true });
  if (closed && dayEnd(day, timezone).getTime() <= closed.getTime()) {
    throw new ValidationError({ day: [`The books are closed through ${businessDay(closed, timezone)}: choose a later date`] });
  }
  const preview = await previewTaxSettlement(input.periodTo, actor);
  // Settled in order, once: a period ending on or before the last one settled is that one's (reverse it to redo it).
  if (preview.lastSettledTo && input.periodTo <= preview.lastSettledTo) {
    throw new ValidationError({ periodTo: [`Tax is settled through ${preview.lastSettledTo} already: choose a later period, or reverse that settlement first`] });
  }
  const includeWithholding = input.includeWithholding === true;
  const byBranch = preview.byBranch
    .map((entry) => ({ ...entry, withholding: includeWithholding ? entry.withholding : 0 }))
    .filter((entry) => entry.output !== 0 || entry.input !== 0 || entry.withholding !== 0);
  const withholdingTax = includeWithholding ? preview.withholdingTax : 0;
  const amount = q(preview.outputTax - preview.inputTax + withholdingTax);
  if (byBranch.length === 0) throw new ValidationError({ periodTo: ["There is no tax to settle through this day"] });
  const account = await requireMoneyAccount(input.accountId, { scope: actor.scope, field: "accountId" });
  const accountLocationId = await cashBranchOf(account);
  const number = await nextDocumentNumber({ kind: "taxSettlement", prefix: "TAX-", seedFrom: { column: taxSettlements.number } });
  const createdBy = actorValues(actor);
  let saved: TaxSettlementRecord;
  try {
    const [row] = await getDb()
      .insert(taxSettlements)
      .values({
        number,
        day,
        paidAt: date,
        periodFrom: input.periodFrom,
        periodTo: input.periodTo,
        outputTax: preview.outputTax,
        inputTax: preview.inputTax,
        withholdingTax,
        amount,
        currency,
        byBranch,
        accountId: account._id,
        accountLocationId: accountLocationId ?? null,
        reference: text(input.reference),
        note: text(input.note),
        status: "posted",
        createdByUserId: createdBy.userId,
        createdByName: createdBy.name,
        requestKey: input.requestKey ?? null,
      })
      .returning();
    saved = taxSettlementRecordOf(row!);
  } catch (error) {
    if (input.requestKey && isDuplicateKey(error)) {
      const winner = await settlementWhere(eq(taxSettlements.requestKey, input.requestKey));
      if (winner) return (await views([winner], actor))[0]!;
    }
    throw error;
  }
  // accounting: tax_settlement (Dr output / Dr withholding / Cr input / Cr the money account, branch by branch)
  await postTaxSettlementSafely(saved._id);
  await audit(actor.audit, {
    action: "CREATE",
    resource: "taxSettlement",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: {
      summary: `Settled tax ${saved.periodFrom} to ${saved.periodTo}: output ${saved.outputTax}, input ${saved.inputTax}${
        withholdingTax ? `, withholding ${withholdingTax}` : ""
      }; ${amount >= 0 ? "paid" : "received"} ${Math.abs(amount)} ${currency} through ${account.code} ${account.name} (${saved.number})`,
      after: { outputTax: saved.outputTax, inputTax: saved.inputTax, withholdingTax, amount },
    },
  });
  return (await views([saved], actor))[0]!;
}

export async function reverseTaxSettlement(id: string, input: { reason: string }, actor: AccountingActor): Promise<TaxSettlementView> {
  if (!hasPermission(actor.permissions, REVERSE_PERMISSION)) throw new AuthorizationError("You cannot reverse a tax settlement");
  assertWholeBusiness(actor, "reverse a tax settlement");
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why it is reversed"] });
  const current = OBJECT_ID.test(id) ? await settlementWhere(eq(taxSettlements._id, idOf(id))) : null;
  if (!current) throw new NotFoundError("Tax settlement");
  if (current.status === "reversed") return (await views([current], actor))[0]!;
  const by = actorValues(actor);
  const [row] = await getDb()
    .update(taxSettlements)
    .set({ status: "reversed", reversedAt: new Date(), reversedByUserId: by.userId, reversedByName: by.name, reversalReason: reason, updatedAt: new Date() })
    .where(and(eq(taxSettlements._id, current._id), eq(taxSettlements.status, "posted")))
    .returning();
  if (!row) throw new ConflictError("This settlement was reversed meanwhile");
  const saved = taxSettlementRecordOf(row);
  // accounting: tax_settlement (reversed: its mirror, dated now)
  await postTaxSettlementSafely(saved._id);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "taxSettlement",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: { before: { status: "posted" }, after: { status: "reversed" }, summary: `Reversed ${saved.number}: ${reason}` },
  });
  return (await views([saved], actor))[0]!;
}
