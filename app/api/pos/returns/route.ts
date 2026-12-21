import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { posActorOf } from "@/lib/pos/pos-actor";
import { returnSale } from "@/lib/sales/return-sale";
import { saleDetail, toReturnRow } from "@/lib/sales/sale-read";
import { ReturnBodySchema } from "@/lib/sales/sale-schemas";

/**
 * POST /api/pos/returns — take goods back at the till against a counter
 * sale: the units go back on this branch's shelf and the money goes back
 * (lib/sales/return-sale.ts). Retry with the same `requestId`: the first
 * return is answered.
 */
export const POST = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:returns", preset: "moderate" }, requestScope: true },
  async ({ request, session }) => {
    const actor = await posActorOf(request, session);
    const body = await validateBody(request, ReturnBodySchema);
    const result = await returnSale({ ...body, channel: "pos" }, actor);
    const payload = { return: toReturnRow(result.saleReturn), sale: await saleDetail(result.sale), replayed: result.replayed };
    return result.replayed ? successResponse(payload) : createdResponse(payload);
  },
);
