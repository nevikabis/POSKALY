import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { idempotencyKeyOf } from "@/lib/customers/customer-actor";
import { findCustomerForSale } from "@/lib/customers/customers";
import {
  deductStoreCredit,
  issueStoreCredit,
  storeCreditHistory,
  storeCreditSummary,
} from "@/lib/store-credit/store-credit";

type Params = { customerId: string };

/** GET /api/store-credit/:customerId — the customer's balance, what is on hold, what expires next, and the history. */
export const GET = withApi<Params>({ auth: "user", permission: "customers.view" }, async ({ params }) => {
  if (!(await findCustomerForSale(params.customerId))) throw new NotFoundError("Customer");
  const [summary, history] = await Promise.all([
    storeCreditSummary(params.customerId),
    storeCreditHistory(params.customerId),
  ]);
  return successResponse({ summary, history });
});

const ManualCreditSchema = z.object({
  action: z.enum(["issue", "deduct"]),
  amount: z.number().finite().positive("Enter an amount above 0").max(1_000_000_000),
  /** issue only: the day the credit lapses; absent, it never does. */
  expiresAt: z.iso.datetime({ offset: true }).optional(),
  note: z.string().trim().min(1, "Say why").max(500),
});

/**
 * POST /api/store-credit/:customerId — give store credit by hand (goodwill)
 * or take it off (credit given by mistake), with the reason. Money, so it
 * needs `customers.manage_credit` and an Idempotency-Key: a retry gives or
 * takes nothing twice. Refunds to credit are not made here: the till's
 * return (T1 through L1) and G2's refunds call the store credit service.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "customers.manage_credit",
    rateLimit: { action: "store-credit:manual", preset: "moderate" },
    idempotency: { routeId: "store-credit.manual", required: true },
  },
  async ({ request, session, params }) => {
    const input = await validateBody(request, ManualCreditSchema);
    const customer = await findCustomerForSale(params.customerId);
    if (!customer) throw new NotFoundError("Customer");
    const key = idempotencyKeyOf(request);
    if (!key) throw new ValidationError("An Idempotency-Key header is required");
    const actor = { id: session.user.id, name: session.user.name || session.user.email };
    const idempotencyKey = `manual:${session.user.id}:${key}`;

    let row;
    if (input.action === "issue") {
      if (!customer.isActive) throw new ValidationError("This customer is archived. Restore them to give them store credit.");
      row = await issueStoreCredit({
        customerId: customer.id,
        amount: input.amount,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        source: "goodwill",
        note: input.note,
        actor,
        idempotencyKey,
      });
    } else {
      row = await deductStoreCredit({ customerId: customer.id, amount: input.amount, note: input.note, actor, idempotencyKey });
    }
    await audit(createAuditContext(request, session), {
      action: input.action === "issue" ? "CREATE" : "UPDATE",
      resource: "storeCredit",
      resourceId: row.id,
      resourceName: customer.name,
      changes: {
        summary: `${input.action === "issue" ? "Gave" : "Took off"} ${row.amount} store credit ${input.action === "issue" ? "to" : "from"} ${customer.name}: ${input.note}`,
      },
      metadata: { customerId: customer.id, amount: row.amount, expiresAt: row.expiresAt },
    });
    return createdResponse({ transaction: row, summary: await storeCreditSummary(customer.id) });
  },
);
