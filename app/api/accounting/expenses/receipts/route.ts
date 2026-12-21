/**
 * Expense receipts, kept private (main-app's route).
 *
 * GET  ?expense=… — show the receipt of an expense the caller may see: S3/R2
 *                   installs get a 302 to a short-lived signed URL, a provider
 *                   that streams gets the bytes.
 * POST            — store a receipt privately and return what the expense
 *                   then carries (`receipt`: key, name, type, size).
 *
 * Private because a receipt is an invoice, a salary slip or a bank transfer —
 * names, amounts and account numbers. Opened by its expense, never by a key
 * the caller names: who may see the expense (its branch) may see its receipt.
 */

import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/handler";
import { ValidationError } from "@/lib/api/errors";
import { readFormBody } from "@/lib/api/form-body";
import { notFoundResponse, successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { ExpenseReceiptQuerySchema } from "@/lib/accounting/money-schemas";
import { openExpenseReceipt, storeExpenseReceipt } from "@/lib/expenses/expense-receipt-files";

/** What a streamed receipt is served as, read off the extension the key keeps. */
const CONTENT_TYPE_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

/** RFC 6266 Content-Disposition with a UTF-8 fallback for non-ASCII names. */
function inlineDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export const GET = withApi(
  {
    auth: "user",
    permission: ["accounting.expenses", "accounting.view"],
    rateLimit: { action: "accounting:expense-receipts:view", preset: "lenient" },
  },
  async ({ request, session }) => {
    const { expense } = validateQuery(request, ExpenseReceiptQuerySchema);
    let download;
    try {
      download = await openExpenseReceipt(expense, accountingViewerOf(session.user));
    } catch (error) {
      // A provider that stats the file first: a removed receipt reads as missing, not as a server error.
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return notFoundResponse("Receipt");
      throw error;
    }
    if (download.kind === "redirect") return NextResponse.redirect(download.url, 302);

    const filename = download.filename;
    const extension = filename.split(".").pop()?.toLowerCase() ?? "";
    const headers = new Headers({
      // Only the four types the upload accepts are shown inline; anything else
      // is handed over as bytes, never interpreted on this origin.
      "Content-Type": CONTENT_TYPE_BY_EXTENSION[extension] ?? "application/octet-stream",
      "Content-Disposition": CONTENT_TYPE_BY_EXTENSION[extension] ? inlineDisposition(filename) : "attachment",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    });
    if (download.size) headers.set("Content-Length", String(download.size));
    return new Response(download.body, { headers });
  },
);

export const POST = withApi(
  {
    auth: "user",
    permission: "accounting.expenses",
    rateLimit: { action: "accounting:expense-receipts:upload", preset: "moderate" },
  },
  async ({ request }) => {
    const formData = await readFormBody(request);
    const file = formData.get("file");
    if (!(file instanceof File)) throw new ValidationError("No file provided");
    const receipt = await storeExpenseReceipt({
      bytes: Buffer.from(await file.arrayBuffer()),
      name: file.name,
      contentType: file.type || "application/octet-stream",
    });
    return successResponse({ receipt });
  },
);
