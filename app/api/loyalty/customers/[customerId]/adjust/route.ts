import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { idempotencyKeyOf } from "@/lib/customers/customer-actor";
import { findCustomerForSale } from "@/lib/customers/customers";
import { adjustLoyaltyPoints, loyaltySummary } from "@/lib/loyalty/loyalty";

type Params = { customerId: string };

const AdjustSchema = z.object({
  points: z.number().int("Enter a whole number of points").refine((value) => value !== 0, "Enter points other than 0"),
  reason: z.string().trim().min(1, "Say why").max(500),
});

/**
 * POST /api/loyalty/customers/:customerId/adjust — add points by hand
 * (positive) or take them off (negative), with the reason. Points are value
 * the business owes, so `loyalty.adjust` and an Idempotency-Key: a retry
 * changes nothing twice. Taking off never goes below zero, and an archived
 * customer is refused (G13, checked inside the adjustment's transaction so a
 * retry of one that went through still answers with it). The audit entry
 * says the balance before → after (G14).
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "loyalty.adjust",
    rateLimit: { action: "loyalty:adjust", preset: "moderate" },
    idempotency: { routeId: "loyalty.adjust", required: true },
  },
  async ({ request, session, params }) => {
    const input = await validateBody(request, AdjustSchema);
    const customer = await findCustomerForSale(params.customerId);
    if (!customer) throw new NotFoundError("Customer");
    const key = idempotencyKeyOf(request);
    if (!key) throw new ValidationError("An Idempotency-Key header is required");
    const actor = { id: session.user.id, name: session.user.name || session.user.email };
    const { row, created } = await adjustLoyaltyPoints({
      customerId: customer.id,
      points: input.points,
      reason: input.reason,
      actor,
      idempotencyKey: `${session.user.id}:${key}`,
    });
    if (created) {
      // G14: the row's own balance, so the trail says what the points were and became.
      const after = row.balanceAfter;
      const before = after === null ? null : after - row.points;
      const balance = after === null ? "" : ` (balance ${before} → ${after})`;
      await audit(createAuditContext(request, session), {
        action: "UPDATE",
        resource: "loyalty",
        resourceId: row.id,
        resourceName: customer.name,
        changes: {
          summary: `${row.points > 0 ? "Added" : "Took off"} ${Math.abs(row.points)} points ${row.points > 0 ? "to" : "from"} ${customer.name}${balance}: ${row.reason}`,
          ...(after === null ? {} : { before: { loyaltyPoints: before }, after: { loyaltyPoints: after } }),
        },
        metadata: { customerId: customer.id, points: row.points, value: row.value, balanceBefore: before, balanceAfter: after },
      });
    }
    const body = { transaction: row, summary: await loyaltySummary(customer.id) };
    return created ? createdResponse(body) : successResponse(body);
  },
);
