import { ConflictError, ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { giftCardSecretsForSaleAnswer } from "@/lib/gift-cards/gift-cards";
import { posActorOf } from "@/lib/pos/pos-actor";
import { loadTillRegister } from "@/lib/pos/register-session";
import { findSaleByClientRequestId } from "@/lib/sales/create-sale";
import { saleDetail } from "@/lib/sales/sale-read";
import { CLIENT_REQUEST_ID_PATTERN } from "@/lib/sales/sale-types";
import { requireKioskTill } from "@/lib/kiosk/order-claims";

/**
 * GET /api/pos/sales/by-request/[key]?registerId= — did the sale this key
 * names go through? Gift Cards R1 (G1): the till asks when its POST gave no
 * answer and the sale cannot be queued (lib/pos/sale-outcome-check.ts).
 *
 * The register is checked as the POST checks it (`loadTillRegister`: this
 * cashier works this till). Found: the POST's own answer, as a replay
 * (`replayed: true`, and the gift card codes under the same rule as a
 * replayed POST) plus `found: true`. Unknown key: `{ found: false }` with a
 * 200, never a 404, so a 404 from anywhere else can never read as "the sale
 * was not taken". A key that names another till's sale is refused.
 */
export const GET = withApi<{ key: string }>(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:sales:by-request", preset: "lenient" } },
  async ({ request, params, session }) => {
    const actor = await posActorOf(request, session);
    const key = String(params.key ?? "").trim();
    if (!CLIENT_REQUEST_ID_PATTERN.test(key)) throw new ValidationError("The request key is malformed");
    const registerId = new URL(request.url).searchParams.get("registerId")?.trim() ?? "";
    if (!registerId) throw new ValidationError("Choose the register this sale is rung up at");
    const till = await loadTillRegister(registerId, actor.operator);
    const sale = await findSaleByClientRequestId(key);
    if (!sale) return successResponse({ found: false });
    // The opaque sale key is not enough to reveal a kiosk settlement: the
    // switched operator must also have the kiosk permission at this till.
    if (sale.kioskOrderId) await requireKioskTill(actor, registerId);
    if (sale.channel !== "pos" || String(sale.registerId) !== String(till.register._id)) {
      throw new ConflictError("This request belongs to a sale at another register");
    }
    const detail = await saleDetail(sale);
    const giftCards = await giftCardSecretsForSaleAnswer(sale, { replayed: true, operatorId: actor.operator.id });
    return successResponse({ ...detail, replayed: true, found: true, ...giftCards });
  },
);
