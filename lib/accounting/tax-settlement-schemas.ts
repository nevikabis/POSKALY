import * as z from "zod";

/**
 * Request shapes of a tax settlement (G15, lib/accounting/tax-settlements.ts).
 * Client-safe. A reversal takes money-schemas.ts's `ReverseSchema`.
 */

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const text = (max: number) => z.string().trim().max(max);

export const TaxSettlementSchema = z.object({
  periodFrom: day,
  periodTo: day,
  /** The business day the money moved; none = now. */
  day: day.nullish(),
  accountId: recordId,
  /** G16: pay the withholding tax held back from suppliers with it. */
  includeWithholding: z.boolean().optional(),
  reference: text(120).nullish(),
  note: text(1000).nullish(),
});

export const TaxSettlementListQuerySchema = z.object({
  from: day,
  to: day,
  /** The period's last day to preview a settlement for. */
  preview: day.optional(),
});
