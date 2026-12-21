import * as z from "zod";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { canAccessLocation } from "@/lib/access/scope";
import { audit, createAuditContext } from "@/lib/audit";
import { idempotencyKeyOf } from "@/lib/customers/customer-actor";
import { saleViewerOf } from "@/lib/sales/sale-access";
import { emailQuotation, quotationEmailDeliveries } from "@/lib/sales/quotation-email";
import { loadQuotation } from "@/lib/sales/quotations/quotation-store";
import { assertQuotationsOn } from "@/lib/sales/quotations/quotation-switch";

type Params = { id: string };

const EmailSchema = z.object({
  /** Another address; absent or empty: the quotation's own. */
  to: z.string().trim().max(320).nullable().optional(),
  /** Sent as a pro-forma invoice. */
  proForma: z.boolean().optional(),
});

/**
 * GET /api/sales/quotations/:id/email — what became of each email sent about
 * the quotation (docs/QUOTATION_PLAN.md §4.5: the delivery status), newest
 * first, read from the outbox. `quotations.view`, inside the viewer's
 * branches; 404 while quotations are switched off (P15).
 */
export const GET = withApi<Params>(
  { auth: "user", permission: "quotations.view", rateLimit: { action: "quotations:read", preset: "lenient" } },
  async ({ params, session }) => {
    await assertQuotationsOn();
    const quotation = await loadQuotation(params.id);
    if (!quotation || !canAccessLocation(saleViewerOf(session.user).scope, quotation.locationId)) throw new NotFoundError("Quotation");
    return successResponse({ deliveries: await quotationEmailDeliveries(quotation) });
  },
);

/**
 * POST /api/sales/quotations/:id/email — email the quotation to the customer
 * (P18) through the outbox, to its own address or one typed here. A draft
 * becomes sent; the quotation's history names the address and the email.
 * `quotations.create` (P16), inside the caller's branches, an open quotation
 * within its days only. It reaches outside the shop, so a demo refuses it.
 * An Idempotency-Key: a retry sends one email. The answer says what became
 * of the email.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "quotations.create",
    rateLimit: { action: "quotations:email", preset: "strict" },
    idempotency: { routeId: "sales.quotations.email", required: true },
    demo: "block-mutations",
  },
  async ({ request, session, params }) => {
    await assertQuotationsOn();
    const input = await validateBody(request, EmailSchema);
    const key = idempotencyKeyOf(request);
    if (!key) throw new ValidationError("An Idempotency-Key header is required");
    const result = await emailQuotation({
      quotationId: params.id,
      to: input.to,
      proForma: input.proForma,
      actor: { userId: session.user.id, name: session.user.name },
      scope: saleViewerOf(session.user).scope,
      idempotencyKey: key,
    });
    await audit(createAuditContext(request, session), {
      action: "UPDATE",
      resource: "quotation",
      resourceId: result.quotation._id,
      resourceName: result.quotation.number,
      changes: {
        ...(result.movedToSent ? { before: { status: "draft" }, after: { status: "sent" }, fields: ["status"] } : {}),
        summary: `Emailed quotation ${result.quotation.number}${input.proForma ? " as a pro-forma invoice" : ""} to ${result.to} (${result.delivery.status})${result.movedToSent ? "; it is now sent" : ""}`,
      },
      metadata: { to: result.to, delivery: result.delivery.status, proForma: Boolean(input.proForma), emailId: result.delivery.jobId ?? null },
    });
    return successResponse(result);
  },
);
