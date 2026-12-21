import "server-only";

import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { getStorageService, type PrivateDownload } from "@/lib/storage";
import type { ExpenseReceiptFile as IExpenseReceipt } from "@/lib/pg/schema";
import {
  EXPENSE_RECEIPT_KEY_PREFIX,
  EXPENSE_RECEIPT_MAX_SIZE_MB,
  isExpenseReceiptKey,
  isExpenseReceiptMimeType,
} from "@/lib/expenses/expense-receipts";
import { loadExpense, type ExpenseViewer } from "@/lib/expenses/expenses";

/**
 * Expense receipts in private storage (main-app's receipt upload): the file
 * lands under `private/expense-receipts/<stamp>-<random>/<name>`, never in the
 * media library, and is opened only through the expense it is attached to,
 * by someone who may see that expense.
 */

const VIEW_URL_TTL_SECONDS = 300;

/** The bytes must be what the type says: a script renamed `receipt.pdf` is refused (journal attachments check the same). */
export const SIGNATURES: Record<string, (bytes: Buffer) => boolean> = {
  "application/pdf": (b) => b.subarray(0, 5).toString("latin1") === "%PDF-",
  "image/png": (b) => b.length > 8 && b[0] === 0x89 && b.subarray(1, 4).toString("latin1") === "PNG",
  "image/jpeg": (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/webp": (b) => b.length > 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP",
};

/** Stores an uploaded receipt privately; the expense form keeps what this returns. */
export async function storeExpenseReceipt(file: { bytes: Buffer; name: string; contentType: string }): Promise<IExpenseReceipt> {
  const contentType = file.contentType.toLowerCase().split(";")[0]!.trim();
  if (!isExpenseReceiptMimeType(contentType)) throw new ValidationError("Use a PDF, PNG, JPG or WebP file");
  if (file.bytes.length === 0) throw new ValidationError("The file is empty");
  if (file.bytes.length > EXPENSE_RECEIPT_MAX_SIZE_MB * 1024 * 1024) {
    throw new ValidationError(`That file is larger than ${EXPENSE_RECEIPT_MAX_SIZE_MB} MB`);
  }
  if (!SIGNATURES[contentType]?.(file.bytes)) throw new ValidationError("The file is not the kind of file its name says");
  const storage = await getStorageService();
  // A folder: the storage adds a unique sub-folder and the cleaned file name.
  const stored = await storage.uploadPrivateFile(file.bytes, {
    fileName: file.name,
    contentType,
    fileSize: file.bytes.length,
    customPath: EXPENSE_RECEIPT_KEY_PREFIX,
    metadata: { purpose: "expense-receipt" },
  });
  if (!isExpenseReceiptKey(stored.key)) throw new Error(`The storage kept the receipt at an unexpected key: ${stored.key}`);
  return { key: stored.key, name: file.name.slice(0, 200) || "receipt", contentType, size: file.bytes.length };
}

/** The receipt of an expense the viewer may see, for the browser to show, with its file name. */
export async function openExpenseReceipt(
  expenseId: string,
  viewer: Pick<ExpenseViewer, "scope">,
): Promise<PrivateDownload & { filename: string }> {
  const expense = await loadExpense(expenseId, viewer);
  if (!expense.receipt) throw new NotFoundError("Receipt");
  const filename = expense.receipt.key.split("/").pop() || "receipt";
  const storage = await getStorageService();
  const download = await storage.getPrivateDownload(expense.receipt.key, { disposition: "inline", filename, expiresInSeconds: VIEW_URL_TTL_SECONDS });
  return { ...download, filename };
}
