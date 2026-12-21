import * as z from "zod";
import { EXCHANGE_SETTLEMENT_KINDS } from "@/lib/sales/sale-types";

/**
 * What POST /api/sales/returns/:id/exchange-credit accepts (Q1,
 * lib/sales/exchange-credit.ts). Apart from lib/sales/sale-schemas.ts, which
 * the till's client tests read and so imports no model.
 */
export const ExchangeCreditSettleSchema = z.object({
  kind: z.enum(EXCHANGE_SETTLEMENT_KINDS),
  registerSessionId: z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id").nullish(),
});
