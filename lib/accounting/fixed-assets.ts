import "server-only";

import { and, asc, desc, eq, ne, or, isNull, type SQL } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { byBytes } from "@/lib/access/pg-helpers";
import { audit } from "@/lib/audit";
import { businessDay, businessMonth, dayEnd, dayStart, isDay, isMonth } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { nextDocumentNumber } from "@/lib/numbering";
import { getDb } from "@/lib/pg/client";
import { fixedAssets, journals, ledgerAccounts } from "@/lib/pg/schema";
import { actorValues, idOf, idOrNull, inBranches } from "@/lib/accounting/books-db";
import { accountRecordOf, fixedAssetRecordOf, type AccountRecord, type FixedAssetRecord } from "@/lib/accounting/books-records";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { assertWholeBusiness, seesWholeBusiness, type AccountingActor, type AccountingViewer } from "@/lib/accounting/accounting-actor";
import { ensureSystemAccounts, systemAccount } from "@/lib/accounting/accounts";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { checkCashCovers } from "@/lib/accounting/cash-guard";
import { shiftMonth, type DepreciationRow } from "@/lib/accounting/depreciation";
import { scheduleOf, dueRows, type FixedAssetLike } from "@/lib/accounting/fixed-asset-postings";
import { getClosedThrough } from "@/lib/accounting/journal";
import { cashBranchOf, moneyAccountOptions, requireMoneyAccount, type MoneyAccountOption } from "@/lib/accounting/money-accounts";
import {
  accountLabels,
  isDuplicateKey,
  labelOf,
  locationNames,
  OBJECT_ID,
  requireOpenBranch,
  type AccountLabel,
} from "@/lib/accounting/money-docs";
import { postFixedAssetSafely, recordRecovery, replayAccountingEvent } from "@/lib/accounting/post-events";
import type { FixedAssetFunding } from "@/lib/accounting/books-tools-schemas";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";

type FixedAssetStatus = FixedAssetRecord["status"];

/** Who did it, as the `{ userId, name }` a fixed asset's nested record keeps. */
function actorOf(actor: { userId: string; name: string }) {
  return actorValues(actor);
}

/**
 * Fixed assets (gap 5 of the 2026-10-19 accounting review): what the
 * business keeps for years — a fridge, a counter, an air conditioner, a van
 * — written off over its useful life, a share each month (straight line),
 * instead of counting the whole cost as the month's expense.
 *
 * - **Entered** with what it cost, what it will still be worth at the end
 *   (salvage, often 0), how many months it lasts, and how it came: paid from
 *   a cash or bank account, or already owned when the books began (then its
 *   value today and the months it has left).
 * - **Written off** every month that ends, by the nightly books job (and at
 *   once for the months already over when it is entered dated back).
 * - **Sold or scrapped**: what was written off and the cost leave the books;
 *   what it fetched against what it was still worth is a gain or a loss.
 *   Not written off in that month or after.
 * - **Voided** when entered by mistake: every journal reversed on its own
 *   date. Then entered again. The money fields never change in place.
 *
 * Who: `accounting.view` sees them (a person limited to some branches, the
 * ones at their branches); `accounting.journal` enters, sells and voids, for
 * someone who sees the whole business (the asset's money is the business's).
 */

export interface FixedAssetView {
  id: string;
  number: string;
  name: string;
  description: string | null;
  location: { id: string; name: string } | null;
  assetAccount: AccountLabel;
  acquiredDay: string;
  cost: number;
  salvageValue: number;
  usefulLifeMonths: number;
  depreciationStart: string;
  /** The last month of the schedule. */
  depreciationEnd: string | null;
  /** The share written off in a usual month. */
  monthly: number;
  funding: FixedAssetFunding;
  paidAccount: AccountLabel | null;
  currency: string;
  status: FixedAssetStatus;
  /** Written off by now (the months over, before a sale). */
  accumulated: number;
  /** Cost − accumulated (what a sale is measured against). */
  bookValue: number;
  disposal: { day: string; proceeds: number; account: AccountLabel | null; note: string | null; by: string | null; gain: number } | null;
  voided: { at: string; reason: string; by: string | null } | null;
  createdBy: string | null;
  createdAt: string;
  can: { edit: boolean; dispose: boolean; void: boolean };
}

export interface FixedAssetDetail extends FixedAssetView {
  schedule: Array<DepreciationRow & { posted: boolean }>;
  journals: Array<{ id: string; number: string; day: string; memo: string; amount: number; reversal: boolean }>;
}

export interface FixedAssetFormOptions {
  branches: Array<{ id: string; name: string }>;
  moneyAccounts: MoneyAccountOption[];
  assetAccounts: Array<{ id: string; code: string; name: string; systemKey: SystemAccountKey | null }>;
  today: string;
  closedThrough: string | null;
}

function canWrite(viewer: Pick<AccountingViewer, "permissions" | "scope">): boolean {
  return hasPermission(viewer.permissions, "accounting.journal") && seesWholeBusiness(viewer);
}

function assertCanWrite(actor: Pick<AccountingViewer, "permissions" | "scope">): void {
  assertWholeBusiness(actor, "enter or change fixed assets");
  if (!hasPermission(actor.permissions, "accounting.journal")) throw new AuthorizationError("You cannot enter or change fixed assets");
}

/** The last month that is over in the business's calendar. */
function lastEndedMonth(now: Date, timezone: string): string {
  return shiftMonth(businessMonth(now, timezone), -1);
}

async function viewsOf(docs: FixedAssetRecord[], viewer: Pick<AccountingViewer, "permissions" | "scope">, now = new Date()): Promise<FixedAssetView[]> {
  const { timezone } = await accountingContext();
  const throughMonth = lastEndedMonth(now, timezone);
  const [names, accounts] = await Promise.all([
    locationNames(docs.map((doc) => doc.locationId)),
    accountLabels(docs.flatMap((doc) => [doc.assetAccountId, doc.paidAccountId, doc.disposal?.accountId])),
  ]);
  const writable = canWrite(viewer);
  return docs.map((doc) => {
    const q = (value: number) => quantizeToCurrency(value, doc.currency);
    const schedule = scheduleOf(doc, doc.currency);
    const due = doc.status === "voided" ? [] : dueRows(doc as FixedAssetLike, { currency: doc.currency }, throughMonth);
    const accumulated = q(due.reduce((sum, row) => sum + row.amount, 0));
    const bookValue = q(doc.cost - accumulated);
    return {
      id: doc._id,
      number: doc.number,
      name: doc.name,
      description: doc.description ?? null,
      location: doc.locationId ? { id: doc.locationId, name: names.get(doc.locationId) ?? "" } : null,
      assetAccount: labelOf(accounts, doc.assetAccountId),
      acquiredDay: doc.acquiredDay,
      cost: doc.cost,
      salvageValue: doc.salvageValue,
      usefulLifeMonths: doc.usefulLifeMonths,
      depreciationStart: doc.depreciationStart,
      depreciationEnd: schedule.at(-1)?.month ?? null,
      monthly: schedule[0]?.amount ?? 0,
      funding: doc.funding,
      paidAccount: doc.paidAccountId ? labelOf(accounts, doc.paidAccountId) : null,
      currency: doc.currency,
      status: doc.status,
      accumulated,
      bookValue,
      disposal: doc.disposal
        ? {
            day: doc.disposal.day,
            proceeds: doc.disposal.proceeds,
            account: doc.disposal.accountId ? labelOf(accounts, doc.disposal.accountId) : null,
            note: doc.disposal.note ?? null,
            by: doc.disposal.by?.name ?? null,
            gain: q(doc.disposal.proceeds - bookValue),
          }
        : null,
      voided: doc.voided ? { at: new Date(doc.voided.at).toISOString(), reason: doc.voided.reason, by: doc.voided.by?.name ?? null } : null,
      createdBy: doc.createdBy?.name ?? null,
      createdAt: new Date(doc.createdAt).toISOString(),
      can: {
        edit: writable && doc.status !== "voided",
        dispose: writable && doc.status === "active",
        void: writable && doc.status !== "voided",
      },
    };
  });
}

function visible(doc: Pick<FixedAssetRecord, "locationId">, viewer: Pick<AccountingViewer, "scope">): boolean {
  const ids = viewer.scope.locationIds;
  if (ids === null) return true;
  return Boolean(doc.locationId) && ids.includes(String(doc.locationId));
}

async function assetWhere(where: SQL): Promise<FixedAssetRecord | null> {
  const [row] = await getDb().select().from(fixedAssets).where(where).limit(1);
  return row ? fixedAssetRecordOf(row) : null;
}

async function accountWhere(where: SQL): Promise<AccountRecord | null> {
  const [row] = await getDb().select().from(ledgerAccounts).where(where).limit(1);
  return row ? accountRecordOf(row) : null;
}

async function load(id: string, viewer: Pick<AccountingViewer, "scope">): Promise<FixedAssetRecord> {
  const doc = OBJECT_ID.test(id) ? await assetWhere(eq(fixedAssets._id, idOf(id))) : null;
  if (!doc || !visible(doc, viewer)) throw new NotFoundError("Fixed asset");
  return doc;
}

export interface FixedAssetList {
  assets: FixedAssetView[];
  totals: { cost: number; accumulated: number; bookValue: number };
  currency: string;
  canCreate: boolean;
}

export async function listFixedAssets(query: { status: FixedAssetStatus | "all" }, viewer: AccountingViewer): Promise<FixedAssetList> {
  const { currency } = await accountingContext();
  const rows = await getDb()
    .select()
    .from(fixedAssets)
    .where(and(inBranches(viewer.scope, fixedAssets.locationId), query.status !== "all" ? eq(fixedAssets.status, query.status) : undefined))
    .orderBy(desc(fixedAssets.acquiredDay), desc(fixedAssets._id))
    .limit(500);
  const assets = await viewsOf(rows.map(fixedAssetRecordOf), viewer);
  const q = (value: number) => quantizeToCurrency(value, currency);
  // What the business still holds: the assets that are neither sold nor voided.
  const held = assets.filter((asset) => asset.status === "active");
  return {
    assets,
    totals: {
      cost: q(held.reduce((sum, asset) => sum + asset.cost, 0)),
      accumulated: q(held.reduce((sum, asset) => sum + asset.accumulated, 0)),
      bookValue: q(held.reduce((sum, asset) => sum + asset.bookValue, 0)),
    },
    currency,
    canCreate: canWrite(viewer),
  };
}

export async function getFixedAsset(id: string, viewer: AccountingViewer, now = new Date()): Promise<FixedAssetDetail> {
  const doc = await load(id, viewer);
  const [view] = await viewsOf([doc], viewer, now);
  const posted = (
    await getDb()
      .select({ _id: journals._id, number: journals.number, day: journals.day, memo: journals.memo, amount: journals.amount, key: journals.key, reversalOf: journals.reversalOf })
      .from(journals)
      .where(and(eq(journals.sourceKind, "fixed_asset"), eq(journals.sourceId, doc._id)))
      .orderBy(asc(journals.day), asc(journals._id))
  ).map((journal) => ({ ...journal, amount: Number(journal.amount) }));
  const reversed = new Set(posted.filter((journal) => journal.reversalOf).map((journal) => String(journal.reversalOf)));
  const postedMonths = new Set(
    posted
      .filter((journal) => !journal.reversalOf && !reversed.has(String(journal._id)))
      .map((journal) => /:dep:(\d{4}-\d{2})/.exec(journal.key)?.[1])
      .filter((month): month is string => Boolean(month)),
  );
  return {
    ...view!,
    schedule: scheduleOf(doc, doc.currency).map((row) => ({ ...row, posted: postedMonths.has(row.month) })),
    journals: posted.map((journal) => ({
      id: journal._id,
      number: journal.number,
      day: journal.day,
      memo: journal.memo ?? "",
      amount: journal.amount,
      reversal: Boolean(journal.reversalOf),
    })),
  };
}

/** What the asset form offers: branches, the money accounts, the fixed-asset accounts. */
export async function fixedAssetFormOptions(viewer: AccountingViewer, now = new Date()): Promise<FixedAssetFormOptions> {
  await ensureSystemAccounts();
  const { timezone } = await accountingContext();
  const [branches, moneyAccounts, assetRows, closedThrough] = await Promise.all([
    visibleBranches(viewer.scope),
    moneyAccountOptions({ scope: viewer.scope }),
    getDb()
      .select()
      .from(ledgerAccounts)
      .where(
        and(
          eq(ledgerAccounts.subtype, "fixed_asset"),
          eq(ledgerAccounts.isActive, true),
          // MongoDB's `$ne` matched an account with no key too.
          or(isNull(ledgerAccounts.systemKey), ne(ledgerAccounts.systemKey, "accumulated_depreciation")),
        ),
      )
      .orderBy(asc(byBytes(ledgerAccounts.code))),
    getClosedThrough(),
  ]);
  return {
    branches: branches.map((branch) => ({ id: branch._id, name: branch.name })),
    moneyAccounts,
    assetAccounts: assetRows.map((row) => ({
      id: row._id,
      code: row.code,
      name: row.name,
      systemKey: row.systemKey ?? null,
    })),
    today: businessDay(now, timezone),
    closedThrough: closedThrough ? businessDay(closedThrough, timezone) : null,
  };
}

/** A day an asset's money moves on: a real day, not after today, and after the last closed period. */
async function openDay(day: string, field: string, today: string, timezone: string): Promise<void> {
  if (!isDay(day)) throw new ValidationError({ [field]: ["Choose a date"] });
  if (day > today) throw new ValidationError({ [field]: ["A date in the future cannot be used"] });
  const closed = await getClosedThrough({ fresh: true });
  if (closed && dayEnd(day, timezone).getTime() <= closed.getTime()) {
    throw new ValidationError({ [field]: [`The books are closed through ${businessDay(closed, timezone)}: choose a later date`] });
  }
}

export interface CreateFixedAssetInput {
  name: string;
  description?: string | null;
  locationId?: string | null;
  acquiredDay: string;
  cost: number;
  salvageValue?: number;
  usefulLifeMonths: number;
  depreciationStart?: string | null;
  funding: FixedAssetFunding;
  paidAccountId?: string | null;
  assetAccountId?: string | null;
  /** Paid from a cash account the books say is short: record it anyway (`accounting.journal`). */
  allowOverdraw?: boolean;
  requestKey?: string;
}

export async function createFixedAsset(input: CreateFixedAssetInput, actor: AccountingActor, now = new Date()): Promise<FixedAssetView> {
  assertCanWrite(actor);
  if (input.requestKey) {
    const existing = await assetWhere(eq(fixedAssets.requestKey, input.requestKey));
    if (existing) return (await viewsOf([existing], actor, now))[0]!;
  }
  const { currency, timezone } = await accountingContext();
  const q = (value: number) => quantizeToCurrency(value, currency);
  const today = businessDay(now, timezone);
  await openDay(input.acquiredDay, "acquiredDay", today, timezone);

  const problems: Record<string, string[]> = {};
  const cost = q(Number(input.cost));
  const salvageValue = q(Number(input.salvageValue ?? 0));
  if (!(cost > 0)) problems.cost = ["What did it cost?"];
  if (salvageValue < 0) problems.salvageValue = ["Cannot be negative"];
  else if (salvageValue >= cost && cost > 0) problems.salvageValue = ["What it will be worth at the end must be less than what it cost"];
  const life = Math.floor(Number(input.usefulLifeMonths));
  if (!(life >= 1 && life <= 600)) problems.usefulLifeMonths = ["Between 1 and 600 months"];
  const acquiredMonth = input.acquiredDay.slice(0, 7);
  const start = input.depreciationStart || acquiredMonth;
  if (!isMonth(start)) problems.depreciationStart = ["Choose a month"];
  else if (start < acquiredMonth) problems.depreciationStart = ["It cannot be written off before it was acquired"];
  if (input.funding === "paid" && !input.paidAccountId) problems.paidAccountId = ["Choose the cash or bank account it was paid from"];
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);

  const locationId = input.locationId || null;
  if (locationId) await requireOpenBranch(locationId);
  const assetAccount = input.assetAccountId
    ? OBJECT_ID.test(input.assetAccountId)
      ? await accountWhere(eq(ledgerAccounts._id, idOf(input.assetAccountId)))
      : null
    : await accountWhere(eq(ledgerAccounts._id, (await systemAccount("fixed_assets")).id));
  if (!assetAccount || assetAccount.isActive === false || assetAccount.subtype !== "fixed_asset" || assetAccount.systemKey === "accumulated_depreciation") {
    throw new ValidationError({ assetAccountId: ["Choose a fixed-asset account"] });
  }
  let paidAccount: AccountRecord | null = null;
  let paidLocationId: string | null = null;
  let cash: { overdrawn: number } | null = null;
  if (input.funding === "paid") {
    paidAccount = await requireMoneyAccount(input.paidAccountId!, { scope: actor.scope, field: "paidAccountId" });
    paidLocationId = await cashBranchOf(paidAccount);
    // A cash account gives only what it holds (G2's rule).
    cash = await checkCashCovers(paidAccount, cost, { permissions: actor.permissions, currency, allowOverdraw: input.allowOverdraw });
  }

  const number = await nextDocumentNumber({ kind: "fixedAsset", prefix: "FA-", seedFrom: { column: fixedAssets.number } });
  let saved: FixedAssetRecord;
  try {
    const createdBy = actorOf(actor);
    const [row] = await getDb()
      .insert(fixedAssets)
      .values({
        number,
        name: input.name.trim(),
        description: input.description?.trim() || null,
        locationId: idOrNull(locationId),
        assetAccountId: assetAccount._id,
        acquiredDay: input.acquiredDay,
        acquiredAt: dayStart(input.acquiredDay, timezone),
        cost,
        salvageValue,
        usefulLifeMonths: life,
        depreciationStart: start,
        method: "straight_line",
        funding: input.funding,
        paidAccountId: paidAccount?._id ?? null,
        paidLocationId: paidLocationId ?? null,
        currency,
        status: "active",
        createdByUserId: createdBy.userId,
        createdByName: createdBy.name,
        requestKey: input.requestKey ?? null,
      })
      .returning();
    saved = fixedAssetRecordOf(row!);
  } catch (error) {
    if (input.requestKey && isDuplicateKey(error)) {
      const winner = await assetWhere(eq(fixedAssets.requestKey, input.requestKey));
      if (winner) return (await viewsOf([winner], actor, now))[0]!;
    }
    throw error;
  }
  // accounting: fixed_asset (acquire, and the months already over)
  await postFixedAssetSafely(saved._id);
  await audit(actor.audit, {
    action: "CREATE",
    resource: "fixedAsset",
    resourceId: saved._id,
    resourceName: `${saved.number} ${saved.name}`,
    changes: {
      summary: `Entered fixed asset ${saved.number} ${saved.name}: ${cost} ${currency} over ${life} months from ${start}${
        paidAccount ? `, paid from ${paidAccount.code} ${paidAccount.name}` : ", already owned"
      }${cash ? `; recorded anyway, the cash below zero by ${cash.overdrawn} ${currency}` : ""}`,
    },
  });
  return (await viewsOf([saved], actor, now))[0]!;
}

/** Its name and description; nothing that moves money. */
export async function updateFixedAsset(id: string, input: { name?: string; description?: string | null }, actor: AccountingActor): Promise<FixedAssetView> {
  assertCanWrite(actor);
  const doc = await load(id, actor);
  if (doc.status === "voided") throw new ConflictError("A voided asset is not changed");
  const set: { name?: string; description?: string | null } = {};
  if (input.name !== undefined) set.name = input.name.trim();
  if (input.description !== undefined) set.description = input.description?.trim() || null;
  const [row] = Object.keys(set).length
    ? await getDb().update(fixedAssets).set(set).where(eq(fixedAssets._id, doc._id)).returning()
    : await getDb().select().from(fixedAssets).where(eq(fixedAssets._id, doc._id)).limit(1);
  if (!row) throw new NotFoundError("Fixed asset");
  const saved = fixedAssetRecordOf(row);
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "fixedAsset",
    resourceId: saved._id,
    resourceName: `${saved.number} ${saved.name}`,
    changes: { before: { name: doc.name, description: doc.description ?? null }, after: set },
  });
  return (await viewsOf([saved], actor))[0]!;
}

export async function disposeFixedAsset(
  id: string,
  input: { day: string; proceeds?: number; accountId?: string | null; note?: string | null },
  actor: AccountingActor,
  now = new Date(),
): Promise<FixedAssetView> {
  assertCanWrite(actor);
  const doc = await load(id, actor);
  if (doc.status !== "active") throw new ConflictError(doc.status === "disposed" ? "This asset is already sold or scrapped" : "This asset is voided");
  const { currency, timezone } = await accountingContext();
  const today = businessDay(now, timezone);
  await openDay(input.day, "day", today, timezone);
  if (input.day < doc.acquiredDay) throw new ValidationError({ day: [`It was acquired on ${doc.acquiredDay}: choose that day or later`] });
  const proceeds = quantizeToCurrency(Number(input.proceeds ?? 0), currency);
  if (proceeds < 0) throw new ValidationError({ proceeds: ["Cannot be negative"] });
  let account: AccountRecord | null = null;
  let accountLocationId: string | null = null;
  if (proceeds > 0) {
    if (!input.accountId) throw new ValidationError({ accountId: ["Choose the cash or bank account the money went into"] });
    account = await requireMoneyAccount(input.accountId, { scope: actor.scope, field: "accountId" });
    accountLocationId = await cashBranchOf(account);
  }
  const at = input.day === today ? now : dayEnd(input.day, timezone);
  const by = actorOf(actor);
  const [row] = await getDb()
    .update(fixedAssets)
    .set({
      status: "disposed",
      disposalDay: input.day,
      disposalAt: at,
      disposalProceeds: proceeds,
      disposalAccountId: account?._id ?? null,
      disposalAccountLocationId: accountLocationId ?? null,
      disposalNote: input.note?.trim() || null,
      disposalByUserId: by.userId,
      disposalByName: by.name,
    })
    .where(and(eq(fixedAssets._id, doc._id), eq(fixedAssets.status, "active")))
    .returning();
  if (!row) throw new ConflictError("This asset changed meanwhile: reload it");
  const saved = fixedAssetRecordOf(row);
  // accounting: fixed_asset (dispose; and the months written off from the sale's month on, reversed)
  await postFixedAssetSafely(saved._id);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "fixedAsset",
    resourceId: saved._id,
    resourceName: `${saved.number} ${saved.name}`,
    changes: {
      before: { status: "active" },
      after: { status: "disposed" },
      summary: `${proceeds > 0 ? `Sold for ${proceeds} ${currency}` : "Scrapped"} on ${input.day}${input.note?.trim() ? `: ${input.note.trim()}` : ""}`,
    },
  });
  return (await viewsOf([saved], actor, now))[0]!;
}

export async function voidFixedAsset(id: string, input: { reason: string }, actor: AccountingActor): Promise<FixedAssetView> {
  assertCanWrite(actor);
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why it is voided"] });
  const doc = await load(id, actor);
  if (doc.status === "voided") return (await viewsOf([doc], actor))[0]!;
  const by = actorOf(actor);
  const [row] = await getDb()
    .update(fixedAssets)
    .set({ status: "voided", voidedAt: new Date(), voidedReason: reason, voidedByUserId: by.userId, voidedByName: by.name })
    .where(and(eq(fixedAssets._id, doc._id), eq(fixedAssets.status, doc.status)))
    .returning();
  if (!row) throw new ConflictError("This asset changed meanwhile: reload it");
  const saved = fixedAssetRecordOf(row);
  // accounting: fixed_asset (every journal it posted, reversed on its own date)
  await postFixedAssetSafely(saved._id);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "fixedAsset",
    resourceId: saved._id,
    resourceName: `${saved.number} ${saved.name}`,
    changes: { before: { status: doc.status }, after: { status: "voided" }, summary: `Voided ${saved.number}: ${reason}` },
  });
  return (await viewsOf([saved], actor))[0]!;
}

/**
 * Posts every month written off that is not on the books yet, for every
 * asset still held (the nightly books job runs it first, so a month's
 * depreciation never waits on the reconcile's time budget). One asset that
 * fails leaves a recovery row and does not stop the others.
 */
export async function postDueDepreciation(): Promise<{ assets: number; failed: number }> {
  const ids = await getDb().select({ _id: fixedAssets._id }).from(fixedAssets).where(eq(fixedAssets.status, "active"));
  let failed = 0;
  for (const { _id } of ids) {
    try {
      await replayAccountingEvent("fixed_asset", String(_id));
    } catch (error) {
      failed += 1;
      await recordRecovery("fixed_asset", String(_id), error);
    }
  }
  return { assets: ids.length, failed };
}
