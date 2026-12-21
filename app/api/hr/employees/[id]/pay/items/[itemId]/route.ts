import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { deletePayItem, updatePayItem } from "@/lib/hr/pay-rates";
import { PayItemPatchSchema } from "@/lib/hr/pay-schemas";

/** PATCH /api/hr/employees/{id}/pay/items/{itemId} — a pay line changed; one a pay run already paid only takes a last day. */
export const PATCH = withApi<{ id: string; itemId: string }>(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:pay:item", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay.item.update" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, PayItemPatchSchema);
    return successResponse({ pay: await updatePayItem(params.id, params.itemId, body, accountingActorOf(request, session)) });
  },
);

/** DELETE /api/hr/employees/{id}/pay/items/{itemId} — a pay line no pay run has paid, removed (one already paid is ended instead). */
export const DELETE = withApi<{ id: string; itemId: string }>(
  { auth: "user", permission: "hr.run_payroll", rateLimit: { action: "hr:pay:item", preset: "moderate" } },
  async ({ request, params, session }) => {
    await assertHrOn();
    return successResponse({ pay: await deletePayItem(params.id, params.itemId, accountingActorOf(request, session)) });
  },
);
