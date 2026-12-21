import * as z from "zod";

/**
 * Request shapes of the accountant's tools added on 2026-10-19: bank
 * reconciliation (lib/accounting/bank-reconciliation.ts) and fixed assets
 * (lib/accounting/fixed-assets.ts). Client-safe.
 */

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Choose a month");
const text = (max: number) => z.string().trim().max(max);
const money = z.number().finite("Must be a number").min(-1e12).max(1e12);
const positive = z.number().finite("Must be a number").min(0, "Cannot be negative").max(1e12);

// ---------------------------------------------------------------------------
// Bank reconciliation
// ---------------------------------------------------------------------------

export const ReconciliationQuerySchema = z.object({ account: recordId });

export const StartReconciliationSchema = z.object({
  accountId: recordId,
  statementDay: day,
  /** What the statement shows the bank held; below zero for an overdraft. */
  statementBalance: money,
  note: text(500).nullish(),
});

export const UpdateReconciliationSchema = z.object({
  tick: z.array(recordId).max(5000).optional(),
  untick: z.array(recordId).max(5000).optional(),
  statementDay: day.optional(),
  statementBalance: money.optional(),
  note: text(500).nullish(),
});

// ---------------------------------------------------------------------------
// Fixed assets
// ---------------------------------------------------------------------------

/** How long an asset may be written off over: 50 years. */
export const MAX_USEFUL_LIFE_MONTHS = 600;

export const FIXED_ASSET_FUNDING = ["paid", "existing"] as const;
export type FixedAssetFunding = (typeof FIXED_ASSET_FUNDING)[number];

export const FixedAssetCreateSchema = z.object({
  name: text(120).min(1, "Name the asset"),
  description: text(500).nullish(),
  /** The branch it is at; none = the whole business. */
  locationId: recordId.nullish(),
  acquiredDay: day,
  cost: positive.refine((value) => value > 0, "What did it cost?"),
  salvageValue: positive.default(0),
  usefulLifeMonths: z.number().int("Whole months").min(1, "At least one month").max(MAX_USEFUL_LIFE_MONTHS),
  /** The first month written off; none = the month it was acquired. */
  depreciationStart: month.nullish(),
  /** "paid": money left a cash or bank account; "existing": already owned when the books began. */
  funding: z.enum(FIXED_ASSET_FUNDING),
  paidAccountId: recordId.nullish(),
  /** A fixed-asset account of the chart; none = the system's Fixed assets. */
  assetAccountId: recordId.nullish(),
});

export const FixedAssetUpdateSchema = z.object({
  name: text(120).min(1, "Name the asset").optional(),
  description: text(500).nullish(),
});

export const FixedAssetDisposeSchema = z.object({
  day,
  /** What it was sold for; 0 when scrapped or given away. */
  proceeds: positive.default(0),
  /** The cash or bank account the money went into (with proceeds). */
  accountId: recordId.nullish(),
  note: text(500).nullish(),
});

export const FixedAssetVoidSchema = z.object({ reason: text(500).min(1, "Say why it is voided") });

export const FixedAssetListQuerySchema = z.object({
  status: z.enum(["active", "disposed", "voided", "all"]).default("all"),
});
