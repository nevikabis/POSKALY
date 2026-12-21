import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { CustomerConsentBodySchema } from "@/lib/customers/customer-schemas";
import { changeCustomerConsent, readCustomerMarketing } from "@/lib/customers/customer-marketing";

type Params = { id: string };

/**
 * POST /api/customers/:id/consent — one channel's marketing consent, from the
 * profile's Marketing card (docs/CRM_PLAN.md §4.2, P3): agrees or does not.
 * Subscribing someone who unsubscribed needs a `note`, kept with the change
 * and in the activity log. Answers with the card's data as it now stands.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "customers.edit",
    rateLimit: { action: "customers:consent", preset: "moderate" },
    idempotency: { routeId: "customers.consent" },
  },
  async ({ request, session, params }) => {
    const input = await validateBody(request, CustomerConsentBodySchema);
    const { move, name } = await changeCustomerConsent(params.id, input, session.user);
    if (move) {
      const field = `${move.channel}Consent`;
      await audit(createAuditContext(request, session), {
        action: "UPDATE",
        resource: "customer",
        resourceId: params.id.toLowerCase(),
        resourceName: name,
        changes: {
          before: { [field]: move.from },
          after: { [field]: move.to },
          fields: [field],
          summary: `Updated customer fields: ${field}`,
        },
        ...(input.note?.trim() ? { metadata: { note: input.note.trim() } } : {}),
      });
    }
    return successResponse({ changed: Boolean(move), marketing: await readCustomerMarketing(params.id) });
  },
);
