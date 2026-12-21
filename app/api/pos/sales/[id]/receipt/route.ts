import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { posActorOf } from "@/lib/pos/pos-actor";
import { sendTillReceipt, tillReceiptSale } from "@/lib/pos/route-data";
import { ReceiptBodySchema } from "@/lib/sales/sale-schemas";

/**
 * POST /api/pos/sales/[id]/receipt — email or text a counter sale's receipt
 * (`pos.access`). Rate limited per cashier: it makes the business send
 * mail and texts to an address the caller types.
 */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:receipts", preset: "moderate" }, demo: "block-mutations" },
  async ({ request, params, session }) => {
    const actor = await posActorOf(request, session);
    const sale = await tillReceiptSale(params.id, actor.viewer.scope);
    const body = await validateBody(request, ReceiptBodySchema);
    return successResponse(await sendTillReceipt({ sale, channel: body.channel, to: body.to || undefined, sentBy: actor.operator.id }));
  },
);
