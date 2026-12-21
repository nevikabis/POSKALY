import * as z from "zod";
import { MONEY_METHODS } from "@/lib/accounting/money-methods";
import { RECURRING_INTERVALS } from "@/lib/expenses/recurring-schedule";

/**
 * G2's request shapes (receipts, supplier payment reversals, expenses, fund
 * transfers, opening balances, statements), shared by the routes and the
 * pages. Client-safe: the forms read their limits here.
 */

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const text = (max: number) => z.string().trim().max(max);
const page = z.coerce.number().int().min(1).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(20);
const positive = (message: string) => z.number().finite("Must be a number").positive(message).max(1e12);
const reason = z.object({ reason: text(500).pipe(z.string().min(1, "Say why")) });
/** Paid out of a cash account the books say is short: record it anyway (lib/accounting/cash-guard.ts). */
const allowOverdraw = z.boolean().optional();

export const MAX_ALLOCATIONS = 200;

/** A sale's due or an opening due (exactly one). */
const DueAllocationSchema = z
  .object({ saleId: recordId.optional(), openingDueId: recordId.optional(), amount: z.number().finite("Must be a number").min(0).max(1e12) })
  .refine((row) => Boolean(row.saleId) !== Boolean(row.openingDueId), { message: "Choose a sale or an opening due", path: ["saleId"] });

/** Money review gap 1: a sale's or an opening due's id (exactly one). */
const DueRefSchema = z
  .object({ saleId: recordId.optional(), openingDueId: recordId.optional() })
  .refine((row) => Boolean(row.saleId) !== Boolean(row.openingDueId), { message: "Choose a sale or an opening due", path: ["saleId"] });

/** Money review gap 1: the dues a receipt settles in full, their rest written off (a settlement discount), and why. */
const SettlementWriteOffSchema = z.object({
  dues: z.array(DueRefSchema).min(1, "Choose what to write off").max(MAX_ALLOCATIONS),
  reason: text(500).pipe(z.string().min(1, "Say why")),
});

// ---------------------------------------------------------------------------
// Customer receipts
// ---------------------------------------------------------------------------

export const CustomerReceiptSchema = z.object({
  customerId: recordId,
  locationId: recordId,
  method: z.enum(MONEY_METHODS),
  accountId: recordId.nullish(),
  amount: positive("A receipt receives something"),
  day: day.nullish(),
  reference: text(120).nullish(),
  note: text(2000).nullish(),
  allocations: z.array(DueAllocationSchema).max(MAX_ALLOCATIONS).default([]),
  autoAllocate: z.boolean().default(false),
  till: z
    .object({ registerId: recordId, registerSessionId: recordId.nullish(), registerSessionKey: text(120).nullish() })
    .nullish(),
  writeOff: SettlementWriteOffSchema.nullish(),
});

export const ApplyAdvanceSchema = z.object({
  allocations: z.array(DueAllocationSchema).max(MAX_ALLOCATIONS).default([]),
  autoAllocate: z.boolean().default(false),
});

export const ReverseSchema = reason;

/** Money review gap 2: part or all of a receipt's advance paid back to the customer. */
export const AdvanceRefundSchema = z.object({
  amount: positive("A refund pays back something"),
  day: day.nullish(),
  method: z.enum(MONEY_METHODS),
  accountId: recordId.nullish(),
  reference: text(120).nullish(),
  reason: text(500).pipe(z.string().min(1, "Say why")),
  allowOverdraw,
});

/** Money review gap 1: dues written off from the customer's page (a bad debt). */
export const CustomerWriteOffSchema = z.object({
  customerId: recordId,
  dues: z
    .array(DueAllocationSchema.refine((row) => row.amount > 0, { message: "Write off more than zero", path: ["amount"] }))
    .min(1, "Choose what to write off")
    .max(MAX_ALLOCATIONS),
  reason: text(500).pipe(z.string().min(1, "Say why")),
});

export const CustomerWriteOffListQuerySchema = z.object({ customerId: recordId });

export const CustomerReceiptListQuerySchema = z.object({
  page,
  limit,
  search: text(60).optional(),
  customerId: recordId.optional(),
  location: recordId.optional(),
  status: z.enum(["posted", "reversed"]).optional(),
  advance: z
    .enum(["1", "0", "true", "false"])
    .optional()
    .transform((value) => value === "1" || value === "true"),
  // Money review, C2 item 5: the list's date filter, and the filtered list as a file (and its language).
  date: text(40).optional(),
  /** A clicked column header. */
  sortBy: z.enum(["number", "receivedAt", "customer", "amount"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
  format: z.enum(["json", "csv", "pdf"]).default("json"),
  locale: text(10).optional(),
});

export const OpenDuesQuerySchema = z.object({ customerId: recordId });

// ---------------------------------------------------------------------------
// Statements and aging
// ---------------------------------------------------------------------------

export const StatementQuerySchema = z.object({ from: day.optional(), to: day.optional() });
/**
 * `asOf` (Money review gap 4): the aging at the end of a past business day
 * (none: today). Date-only; a day after today is refused by the route, which
 * knows the business's timezone.
 */
export const AgingQuerySchema = z.object({ location: recordId.optional(), asOf: day.optional() });

// ---------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------

const ExpenseReceiptFileSchema = z.object({
  key: text(512).pipe(z.string().min(1)),
  name: text(200).pipe(z.string().min(1)),
  contentType: text(100),
  size: z.number().int().min(0).max(1e9),
});

const RecurringSchema = z.object({
  enabled: z.boolean(),
  interval: z.enum(RECURRING_INTERVALS),
  endsDay: day.nullish(),
  backfill: z.boolean().optional(),
  /** Money review gap 2: mark each copy paid from the template's account (off: each copy is a bill owed). */
  autoPay: z.boolean().optional(),
});

export const CreateExpenseSchema = z.object({
  day,
  locationId: recordId.nullish(),
  categoryAccountId: recordId,
  amount: positive("An expense costs something"),
  /** G13, optional: the tax group of the input tax inside the amount. */
  taxGroupId: recordId.nullish(),
  /** G13, optional: the tax as the bill states it. */
  taxAmount: z.number().finite("Must be a number").min(0).max(1e12).nullish(),
  description: text(300).pipe(z.string().min(1, "Say what it was for")),
  payee: text(200).nullish(),
  /** The account it was paid from; null: not paid yet (a payable). */
  paidAccountId: recordId.nullish(),
  reference: text(120).nullish(),
  note: text(1000).nullish(),
  receipt: ExpenseReceiptFileSchema.nullish(),
  recurring: RecurringSchema.nullish(),
  allowOverdraw,
});

export const UpdateExpenseSchema = CreateExpenseSchema.partial().extend({ version: z.number().int().min(0) });

export const SettleExpenseSchema = z.object({ version: z.number().int().min(0), day: day.nullish(), accountId: recordId, allowOverdraw });
export const VersionSchema = z.object({ version: z.number().int().min(0) });
export const VoidExpenseSchema = reason.extend({ version: z.number().int().min(0) });

/** The Expenses list's columns a header click sorts by. */
export const EXPENSE_LIST_SORTS = ["day", "amount"] as const;

export const ExpenseListQuerySchema = z.object({
  page,
  limit,
  search: text(60).optional(),
  category: recordId.optional(),
  location: recordId.optional(),
  status: z.enum(["active", "void"]).optional(),
  payment: z.enum(["paid", "unpaid"]).optional(),
  recurring: z.enum(["templates"]).optional(),
  from: day.optional(),
  to: day.optional(),
  /** A clicked column header. */
  sortBy: z.enum(EXPENSE_LIST_SORTS).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
});

export const ExpenseCategorySchema = z.object({
  name: text(120).pipe(z.string().min(1, "Enter a name")),
  code: text(20).nullish(),
});

export const ExpenseReceiptQuerySchema = z.object({ expense: recordId });

// ---------------------------------------------------------------------------
// Cash and bank
// ---------------------------------------------------------------------------

export const FundTransferSchema = z.object({
  fromAccountId: recordId,
  toAccountId: recordId,
  amount: positive("A transfer moves something"),
  day: day.nullish(),
  locationId: recordId.nullish(),
  reference: text(120).nullish(),
  note: text(1000).nullish(),
  allowOverdraw,
});

export const FundTransferListQuerySchema = z.object({
  page,
  limit,
  search: text(60).optional(),
  account: recordId.optional(),
  location: recordId.optional(),
  status: z.enum(["posted", "reversed"]).optional(),
});

export const OpeningBalanceSchema = z.object({
  accountId: recordId,
  amount: z.number().finite("Must be a number").min(-1e12).max(1e12).refine((value) => value !== 0, "Enter the balance"),
  day,
  locationId: recordId.nullish(),
  note: text(1000).nullish(),
});

// ---------------------------------------------------------------------------
// Opening dues (owner, 2026-10-13)
// ---------------------------------------------------------------------------

export const OpeningDueSchema = z.object({
  partyType: z.enum(["customer", "supplier"]),
  partyId: recordId,
  locationId: recordId,
  day,
  dueDay: day.nullish(),
  amount: z.number().finite("Must be a number").positive("Enter what is owed").max(1e12),
  reference: text(120).nullish(),
  note: text(1000).nullish(),
});

export const OpeningDueListQuerySchema = z.object({
  partyType: z.enum(["customer", "supplier"]),
  partyId: recordId,
  open: z.enum(["1", "0", "true", "false"]).optional().transform((value) => value === "1" || value === "true"),
});

export const MoneyAccountSchema = z.object({
  kind: z.enum(["bank", "cash"]),
  name: text(120).pipe(z.string().min(1, "Enter a name")),
  code: text(20).nullish(),
  description: text(500).nullish(),
  locationId: recordId.nullish(),
});

export const MoneyAccountOptionsQuerySchema = z.object({
  transit: z
    .enum(["1", "0", "true", "false"])
    .optional()
    .transform((value) => value === "1" || value === "true"),
  /** A branch: also answer which account its cash and its bank money land in by default. */
  defaultsFor: recordId.optional(),
});
