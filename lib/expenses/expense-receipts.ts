import { PRIVATE_UPLOAD_PREFIX } from "@/lib/storage/private-prefixes";

/**
 * Expense receipts: where the evidence behind a cost is kept.
 *
 * Invoices, salary slips and bank transfer confirmations carry names, amounts
 * and account numbers. They land in PRIVATE storage and the expense stores
 * the KEY; the only way to open one is the expense receipt route, which
 * checks who is asking. They never appear in the Media Library (keys under
 * `private/` are never listed there).
 *
 * Kept free of server imports: the form builds its View link in the browser.
 */

export const EXPENSE_RECEIPT_KEY_PREFIX = `${PRIVATE_UPLOAD_PREFIX}expense-receipts/`;

/** What a receipt may be: a photo of a paper receipt, or the PDF a biller sent. */
export const EXPENSE_RECEIPT_MIME_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export const EXPENSE_RECEIPT_ACCEPT = EXPENSE_RECEIPT_MIME_TYPES.join(",");

export const EXPENSE_RECEIPT_MAX_SIZE_MB = 10;

/** The route that serves a private receipt. */
export const EXPENSE_RECEIPT_ROUTE = "/api/accounting/expenses/receipts";

const SAFE_KEY_SEGMENT = /^[a-zA-Z0-9._-]+$/;

/**
 * A private-storage key minted by the receipt upload route.
 *
 * The segment check is what keeps the receipt route scoped: "." and ".."
 * segments would let a crafted key climb out of the prefix and read other
 * private files.
 */
export function isExpenseReceiptKey(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (!value.startsWith(EXPENSE_RECEIPT_KEY_PREFIX)) return false;
  if (value.length > 512) return false;
  return value
    .split("/")
    .every((segment) => SAFE_KEY_SEGMENT.test(segment) && segment !== "." && segment !== "..");
}

export function isExpenseReceiptMimeType(value: unknown): boolean {
  return typeof value === "string" && (EXPENSE_RECEIPT_MIME_TYPES as readonly string[]).includes(value.toLowerCase());
}

/** Where "View" goes: the expense receipt route, which checks who is asking. */
export function expenseReceiptViewUrl(expenseId: string): string {
  return `${EXPENSE_RECEIPT_ROUTE}?expense=${encodeURIComponent(expenseId)}`;
}
