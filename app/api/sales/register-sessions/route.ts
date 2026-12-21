import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { drawerReaderOf, listRegisterSessions, registerSessionTotals } from "@/lib/pos/register-session";
import { registerSessionViews } from "@/lib/pos/register-session-dto";
import { saleViewerOf } from "@/lib/sales/sale-access";

const QuerySchema = z.object({
  locationId: z.string().max(64).optional(),
  registerId: z.string().max(64).optional(),
  status: z.enum(["open", "closed"]).optional(),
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

/** GET /api/sales/register-sessions — the drawers the viewer may read (a cashier's own), newest first, open ones with live totals unless counted blind (`sales.view`). */
export const GET = withApi(
  { auth: "user", permission: "sales.view", rateLimit: { action: "sales:list", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, QuerySchema);
    const reader = await drawerReaderOf(saleViewerOf(session.user));
    const result = await listRegisterSessions({ ...query, from: asDate(query.from), to: asDate(query.to) }, reader);
    const totals = new Map(
      await Promise.all(
        result.sessions.filter((row) => reader.seesExpected && row.status === "open").map(async (row) => [String(row._id), await registerSessionTotals(row)] as const),
      ),
    );
    return successResponse({ rows: await registerSessionViews(result.sessions, totals), total: result.total, page: result.page, limit: result.limit });
  },
);
