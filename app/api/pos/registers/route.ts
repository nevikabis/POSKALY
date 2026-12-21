import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { scopeOf } from "@/lib/access/scope";
import { listRegistersForTill } from "@/lib/locations/registers";

/**
 * GET /api/pos/registers — where this account may stand: the active
 * registers of active, selling branches in its scope, grouped by branch.
 * The till's register picker (T1) offers these and remembers the pick per
 * device.
 */
export const GET = withApi(
  {
    auth: "user",
    permission: "pos.access",
    rateLimit: { action: "pos:registers:read", preset: "lenient" },
  },
  async ({ session }) => successResponse({ branches: await listRegistersForTill(scopeOf(session.user)) }),
);
