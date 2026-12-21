import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { scopeOf } from "@/lib/access/scope";
import { auditUpdate, createAuditContext } from "@/lib/audit";
import { issueKioskPairingCode } from "@/lib/kiosk/kiosks";

type Params = { id: string };

/** Issues a staff-visible, one-use code. Wave 3 consumes it on the public kiosk pairing route. */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "settings.registers",
    rateLimit: { action: "kiosks:pairing-code", preset: "strict" },
    demo: "block-mutations",
  },
  async ({ request, session, params }) => {
    const result = await issueKioskPairingCode(scopeOf(session.user), params.id);
    await auditUpdate(
      createAuditContext(request, session),
      "settings",
      result.kiosk.id,
      { kiosk: { pairingReady: false } },
      { kiosk: { pairingReady: true } },
      `Kiosk pairing code: ${result.kiosk.name}`,
    );
    return successResponse(result);
  },
);
