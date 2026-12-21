import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { hasPermission } from "@/lib/access/permissions";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { posActorOf } from "@/lib/pos/pos-actor";
import { createSale } from "@/lib/sales/create-sale";
import { saleViewerOf } from "@/lib/sales/sale-access";
import { listSales, saleDetail } from "@/lib/sales/sale-read";
import { BackofficeSaleBodySchema } from "@/lib/sales/sale-schemas";
import { SALE_CHANNELS, SALE_PAYMENT_STATUSES, SALE_STATUSES } from "@/lib/sales/sale-types";
import { TENDER_KINDS } from "@/lib/settings/sections/tenders";

const ListQuerySchema = z.object({
  search: z.string().max(200).optional(),
  channel: z.enum(SALE_CHANNELS).optional(),
  status: z.enum([...SALE_STATUSES, "open_due"]).optional(),
  locationId: z.string().max(64).optional(),
  registerId: z.string().max(64).optional(),
  cashierId: z.string().max(64).optional(),
  customerId: z.string().max(64).optional(),
  paymentStatus: z.enum(SALE_PAYMENT_STATUSES).optional(),
  method: z.enum(TENDER_KINDS).optional(),
  minTotal: z.coerce.number().min(0).optional(),
  maxTotal: z.coerce.number().min(0).optional(),
  from: z.string().max(40).optional(),
  to: z.string().max(40).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const asDate = (value?: string) => {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
};

/** GET /api/sales — every channel's sales inside the viewer's branches (`sales.view`). */
export const GET = withApi(
  { auth: "user", permission: "sales.view", rateLimit: { action: "sales:list", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, ListQuerySchema);
    return successResponse(await listSales({ ...query, from: asDate(query.from), to: asDate(query.to) }, saleViewerOf(session.user).scope));
  },
);

/**
 * POST /api/sales — a back-office invoice: a sale typed in rather than rung
 * up, at a branch, with or without a register. Same service as the till
 * (lib/sales/create-sale.ts), so it prices, taxes and moves stock the same.
 */
export const POST = withApi(
  { auth: "user", permission: "sales.create", rateLimit: { action: "sales:create", preset: "moderate" }, idempotency: { routeId: "sales.create" }, requestScope: true },
  async ({ request, session }) => {
    const actor = await posActorOf(request, session);
    const body = await validateBody(request, BackofficeSaleBodySchema);
    const result = await createSale({ ...body, channel: "backoffice" }, actor);
    const detail = await saleDetail(result.sale, { canViewCost: hasPermission(session.user.permissions, "products.view_cost") });
    return result.replayed ? successResponse({ ...detail, replayed: true }) : createdResponse({ ...detail, replayed: false });
  },
);
