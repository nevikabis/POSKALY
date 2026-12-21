import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { CustomerReceiptListQuerySchema, CustomerReceiptSchema } from "@/lib/accounting/money-schemas";
import { posActorOf } from "@/lib/pos/pos-actor";
import { listCustomerReceipts, recordCustomerReceipt, type ReceiptActor } from "@/lib/receivables/customer-receipts";
import { receiptListDocument } from "@/lib/receivables/receipt-list-document";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { businessDaysOf } from "@/lib/accounting/journal-read";
import { fileAnswer } from "@/lib/accounting/statements/statement-request";
import { businessDay } from "@/lib/dates/business-time";
import { EXPORT_MAX_ROWS } from "@/lib/exports/report-document";
import { formatDay } from "@/lib/exports/report-html";

/**
 * GET /api/accounting/receipts — customers' receipts, newest first, at the viewer's branches, filtered by
 * search, status, branch, advance, customer and dates (`date`, the shared period filter). With
 * `format=csv|pdf` (and `locale`), the file of the filtered list, every row up to the export limit
 * (Money review, C2 item 5).
 */
export const GET = withApi(
  { auth: "user", permission: ["sales.receipt", "accounting.view"], rateLimit: { action: "accounting:receipts:list", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, CustomerReceiptListQuerySchema);
    const viewer = accountingViewerOf(session.user);
    const now = new Date();
    if (query.format === "json") return successResponse(await listCustomerReceipts({ ...query, now }, viewer));
    const [list, { currency, timezone }] = await Promise.all([listCustomerReceipts({ ...query, now, page: 1, limit: EXPORT_MAX_ROWS }, viewer), accountingContext()]);
    const days = businessDaysOf(query.date, now, timezone);
    const rows = list.items.map((row) => ({ ...row, day: businessDay(new Date(row.receivedAt), timezone) }));
    return fileAnswer({
      format: query.format,
      locale: query.locale,
      cookies: request.cookies,
      scope: viewer.scope,
      locationId: query.location ?? null,
      build: (ctx) => receiptListDocument(rows, ctx, currency, days ? `${formatDay(days.from, ctx.locale)} – ${formatDay(days.to, ctx.locale)}` : null),
      landscape: true,
    });
  },
);

/**
 * POST /api/accounting/receipts — money a customer paid toward their dues
 * (D-E19), allocated to their credit sales (or oldest first); the rest is an
 * advance. From the till (`till`), the person working it (PIN switch) is the
 * one who took it, and a cash receipt joins the drawer's open session. The
 * same Idempotency-Key records once.
 */
export const POST = withApi(
  {
    auth: "user",
    // At the till the switched-in operator is the actor: the service checks sales.receipt on them.
    permission: ["sales.receipt", "pos.access"],
    rateLimit: { action: "accounting:receipts:create", preset: "moderate" },
    idempotency: { routeId: "accounting.receipts.create", required: true },
  },
  async ({ request, session }) => {
    const body = await validateBody(request, CustomerReceiptSchema);
    let actor: ReceiptActor;
    if (body.till) {
      // The till: the person working it (PIN switch) takes the money, with their own rights.
      const pos = await posActorOf(request, session);
      actor = { userId: pos.operator.id, name: pos.operator.name, scope: pos.viewer.scope, permissions: pos.operator.permissions, audit: pos.audit };
    } else {
      actor = accountingActorOf(request, session);
    }
    const receipt = await recordCustomerReceipt(
      { ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) },
      actor,
    );
    return createdResponse({ receipt });
  },
);
