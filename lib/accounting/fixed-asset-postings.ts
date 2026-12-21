import { quantizeToCurrency } from "@/lib/intl/money";
import { depreciationSchedule, dueDepreciation, type DepreciationRow } from "@/lib/accounting/depreciation";
import { journalKey, type AccountRef, type JournalLineInput } from "@/lib/accounting/journal-lines";
import type { JournalDraft, PostingContext } from "@/lib/accounting/postings";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";

/**
 * The posting rules of a fixed asset (models/fixed-asset.model.ts), pure like
 * lib/accounting/postings.ts: the same asset and the same "now" always give
 * the same journals with the same keys, so the nightly reconcile posts each
 * month's depreciation once, whoever asks first.
 *
 *   acquire        Dr asset account (cost)              / Cr the money account it was paid from,
 *                                                         or opening_balance_equity when already owned
 *   dep:<month>    Dr depreciation_expense              / Cr accumulated_depreciation
 *   dispose        Dr accumulated_depreciation (written off so far)
 *                  Dr the money account (what it fetched)
 *                  Cr asset account (cost)
 *                  and the difference: Cr asset_disposal (a gain) or Dr asset_disposal (a loss)
 *
 * Every line sits at the asset's branch (none: the whole business); the cash
 * it was paid from, or that it fetched, at that cash's own branch.
 */

export interface FixedAssetLike {
  _id: unknown;
  number: string;
  name: string;
  locationId?: unknown;
  assetAccountId: unknown;
  acquiredAt: Date;
  cost: number;
  salvageValue: number;
  usefulLifeMonths: number;
  depreciationStart: string;
  funding: "paid" | "existing";
  paidAccountId?: unknown;
  paidLocationId?: unknown;
  status: "active" | "disposed" | "voided";
  disposal?: { day: string; at: Date; proceeds: number; accountId?: unknown; accountLocationId?: unknown } | null;
}

const idOf = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));
const sys = (systemKey: SystemAccountKey): AccountRef => ({ systemKey });

function line(account: AccountRef, side: "debit" | "credit", amount: number, extra: Omit<JournalLineInput, "account" | "debit" | "credit"> = {}): JournalLineInput {
  return { account, [side]: amount, ...extra };
}

function draftOrNull(draft: JournalDraft): JournalDraft | null {
  const lines = draft.lines.filter((entry) => Number(entry.debit ?? 0) !== 0 || Number(entry.credit ?? 0) !== 0);
  return lines.length >= 2 ? { ...draft, lines } : null;
}

export const fixedAssetAcquireKey = (assetId: unknown) => journalKey("fixed_asset", String(assetId), "acquire");
export const fixedAssetDepreciationKey = (assetId: unknown, month: string) => journalKey("fixed_asset", String(assetId), "dep", month);
export const fixedAssetDisposeKey = (assetId: unknown) => journalKey("fixed_asset", String(assetId), "dispose");

function sourceOf(asset: FixedAssetLike) {
  return { kind: "fixed_asset" as const, id: String(asset._id), ref: asset.number };
}

export function scheduleOf(asset: Pick<FixedAssetLike, "cost" | "salvageValue" | "usefulLifeMonths" | "depreciationStart">, currency: string): DepreciationRow[] {
  return depreciationSchedule({
    cost: asset.cost,
    salvageValue: asset.salvageValue,
    usefulLifeMonths: asset.usefulLifeMonths,
    startMonth: asset.depreciationStart,
    currency,
  });
}

/** The months written off by now: ended (`throughMonth`), and before the month it was sold or scrapped. */
export function dueRows(asset: FixedAssetLike, ctx: Pick<PostingContext, "currency">, throughMonth: string): DepreciationRow[] {
  return dueDepreciation(scheduleOf(asset, ctx.currency), { throughMonth, disposedMonth: asset.disposal?.day.slice(0, 7) ?? null });
}

export function acquisitionJournal(asset: FixedAssetLike, ctx: PostingContext): JournalDraft | null {
  const cost = quantizeToCurrency(asset.cost, ctx.currency);
  const locationId = idOf(asset.locationId);
  const credit: AccountRef = asset.funding === "paid" && asset.paidAccountId ? { accountId: String(asset.paidAccountId) } : sys("opening_balance_equity");
  return draftOrNull({
    key: fixedAssetAcquireKey(asset._id),
    date: new Date(asset.acquiredAt),
    source: sourceOf(asset),
    memo: `Fixed asset ${asset.number}: ${asset.name}`,
    locationId,
    lines: [
      line({ accountId: String(asset.assetAccountId) }, "debit", cost, { locationId }),
      line(credit, "credit", cost, {
        locationId: asset.funding === "paid" ? (idOf(asset.paidLocationId) ?? locationId) : locationId,
        memo: asset.funding === "paid" ? "paid" : "already owned",
      }),
    ],
  });
}

/** One journal per month written off by now, each dated `dateOfMonth(month)` (its last day). */
export function depreciationJournals(
  asset: FixedAssetLike,
  ctx: PostingContext,
  { throughMonth, dateOfMonth }: { throughMonth: string; dateOfMonth: (month: string) => Date },
): JournalDraft[] {
  const locationId = idOf(asset.locationId);
  return dueRows(asset, ctx, throughMonth)
    .map((row) =>
      draftOrNull({
        key: fixedAssetDepreciationKey(asset._id, row.month),
        date: dateOfMonth(row.month),
        source: sourceOf(asset),
        memo: `Depreciation ${row.month} of ${asset.number}: ${asset.name}`,
        locationId,
        lines: [
          line(sys("depreciation_expense"), "debit", row.amount, { locationId }),
          line(sys("accumulated_depreciation"), "credit", row.amount, { locationId }),
        ],
      }),
    )
    .filter((draft): draft is JournalDraft => Boolean(draft));
}

/** The asset sold or scrapped: its cost and what was written off leave the books, the rest is a gain or a loss. */
export function disposalJournal(asset: FixedAssetLike, ctx: PostingContext, { throughMonth }: { throughMonth: string }): JournalDraft | null {
  const disposal = asset.disposal;
  if (!disposal) return null;
  const q = (value: number) => quantizeToCurrency(value, ctx.currency);
  const locationId = idOf(asset.locationId);
  const cost = q(asset.cost);
  const writtenOff = q(dueRows(asset, ctx, throughMonth).reduce((sum, row) => sum + row.amount, 0));
  const proceeds = q(disposal.proceeds);
  // What it fetched less what it was still worth in the books.
  const gain = q(proceeds - (cost - writtenOff));
  return draftOrNull({
    key: fixedAssetDisposeKey(asset._id),
    date: new Date(disposal.at),
    source: sourceOf(asset),
    memo: `${proceeds > 0 ? "Sold" : "Scrapped"}: fixed asset ${asset.number}, ${asset.name}`,
    locationId,
    lines: [
      line(sys("accumulated_depreciation"), "debit", writtenOff, { locationId }),
      ...(proceeds > 0 && disposal.accountId
        ? [line({ accountId: String(disposal.accountId) }, "debit", proceeds, { locationId: idOf(disposal.accountLocationId) ?? locationId, memo: "sold for" })]
        : []),
      line({ accountId: String(asset.assetAccountId) }, "credit", cost, { locationId }),
      gain >= 0
        ? line(sys("asset_disposal"), "credit", gain, { locationId, memo: "gain" })
        : line(sys("asset_disposal"), "debit", -gain, { locationId, memo: "loss" }),
    ],
  });
}
