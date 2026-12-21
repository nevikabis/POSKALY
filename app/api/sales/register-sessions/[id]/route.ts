import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { drawerReaderOf, loadReadableSession, registerSessionTotals } from "@/lib/pos/register-session";
import { registerSessionView } from "@/lib/pos/register-session-dto";
import { saleViewerOf } from "@/lib/sales/sale-access";

/** GET /api/sales/register-sessions/[id] — a session's X (open) or Z (closed) report (`sales.view`; a cashier's own drawers only). */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "sales.view", rateLimit: { action: "sales:read", preset: "lenient" } },
  async ({ params, session }) => {
    const reader = await drawerReaderOf(saleViewerOf(session.user));
    const found = await loadReadableSession(params.id, reader);
    return successResponse(await registerSessionView(found, found.status === "open" && reader.seesExpected ? await registerSessionTotals(found) : null));
  },
);
