import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { auditCreate, auditUpdate, createAuditContext } from "@/lib/audit";
import { customerActorOf } from "@/lib/customers/customer-actor";
import { consentAuditSides } from "@/lib/customers/customer-marketing";
import { CounterCustomerSchema } from "@/lib/customers/customer-schemas";
import { upsertCustomer, withTier } from "@/lib/customers/customers";

/**
 * POST /api/customers/counter — the till's quick add: a name and a phone (or
 * an email). The customer who already has that number or email is found, not
 * refused, and never renamed; `created` says which. An offline till sends its
 * `clientRequestId`, so a replay finds what the first try made. The till's
 * "agrees to offers" ticks (`smsConsent`, `emailConsent`) are written with
 * source `pos`, an offline till's at its own `consentAt`.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "customers.create",
    rateLimit: { action: "customers:counter", preset: "moderate" },
    idempotency: { routeId: "customers.counter" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, CounterCustomerSchema);
    const result = await upsertCustomer(input, customerActorOf(session.user), { source: "pos" });
    const consent = consentAuditSides(result.consent);
    if (result.created) {
      await auditCreate(
        createAuditContext(request, session),
        "customer",
        result.customer.id,
        { name: result.customer.name, phone: result.customer.phone, email: result.customer.email, source: "pos", ...consent.after },
        result.customer.name,
      );
    } else if (result.consent.length > 0) {
      await auditUpdate(createAuditContext(request, session), "customer", result.customer.id, consent.before, consent.after, result.customer.name);
    }
    // The answer the till reads, as before (the consent moves are for the log),
    // and the customer found keeps their tier on the till's chip (CRM P6).
    return successResponse({ customer: await withTier(result.customer), created: result.created }, undefined, result.created ? 201 : 200);
  },
);
