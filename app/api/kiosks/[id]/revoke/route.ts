import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { scopeOf } from "@/lib/access/scope";
import { auditUpdate, createAuditContext } from "@/lib/audit";
import { revokeKiosk } from "@/lib/kiosk/kiosks";

type Params = { id: string };

export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "settings.registers",
    rateLimit: { action: "kiosks:revoke", preset: "strict" },
    demo: "block-mutations",
  },
  async ({ request, session, params }) => {
    const kiosk = await revokeKiosk(scopeOf(session.user), params.id);
    await auditUpdate(
      createAuditContext(request, session),
      "settings",
      kiosk.id,
      { kiosk: { paired: true } },
      { kiosk: { paired: false, revokedAt: kiosk.revokedAt } },
      `Kiosk revoked: ${kiosk.name}`,
    );
    return successResponse({ kiosk });
  },
);
