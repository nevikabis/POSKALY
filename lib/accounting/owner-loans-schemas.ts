import * as z from "zod";

/**
 * Request shapes of the owner's money and loans (Money review gap 16,
 * lib/accounting/owner-loans.ts). Client-safe. A reversal takes
 * money-schemas.ts's `ReverseSchema`.
 */

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const text = (max: number) => z.string().trim().max(max);
const positive = (message: string) => z.number().finite("Must be a number").positive(message).max(1e12);
const allowOverdraw = z.boolean().optional();

export const OWNER_MONEY_KIND_VALUES = ["capital", "drawing"] as const;

export const OwnerMoneySchema = z.object({
  /** "capital": the owner put money in; "drawing": the owner took money out. */
  kind: z.enum(OWNER_MONEY_KIND_VALUES),
  amount: positive("Enter the amount"),
  /** The business day it moved; none = now. */
  day: day.nullish(),
  accountId: recordId,
  locationId: recordId.nullish(),
  ownerName: text(120).nullish(),
  reference: text(120).nullish(),
  note: text(1000).nullish(),
  allowOverdraw,
});

export const OwnerMoneyListQuerySchema = z.object({
  from: day.optional(),
  to: day.optional(),
  kind: z.enum(OWNER_MONEY_KIND_VALUES).optional(),
  location: recordId.optional(),
});

export const LoanSchema = z.object({
  lenderName: text(120).pipe(z.string().min(1, "Who lent it?")),
  amount: positive("Enter the amount"),
  day: day.nullish(),
  /** The cash or bank account the money landed in. */
  accountId: recordId,
  locationId: recordId.nullish(),
  /** Yearly interest in percent, for the record. */
  interestRate: z.number().finite("Must be a number").min(0, "Cannot be negative").max(1000).nullish(),
  reference: text(120).nullish(),
  note: text(1000).nullish(),
});

export const LoanRepaymentSchema = z
  .object({
    principal: z.number().finite("Must be a number").min(0, "Cannot be negative").max(1e12).default(0),
    interest: z.number().finite("Must be a number").min(0, "Cannot be negative").max(1e12).default(0),
    day: day.nullish(),
    /** The cash or bank account it was paid from. */
    accountId: recordId,
    reference: text(120).nullish(),
    note: text(1000).nullish(),
    allowOverdraw,
  })
  .refine((value) => value.principal + value.interest > 0, { message: "Enter what was repaid", path: ["principal"] });

export const LoanListQuerySchema = z.object({
  from: day.optional(),
  to: day.optional(),
  status: z.enum(["open", "repaid", "reversed", "all"]).default("all"),
  location: recordId.optional(),
});
