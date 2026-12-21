import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { auditUpdate, createAuditContext } from "@/lib/audit";
import { ownPhoneContact } from "@/lib/access/own-phone";
import { updateOwnPhone } from "@/lib/access/team-users";

const PhoneSchema = z.object({ phone: z.string().trim().max(40).nullable() });

/**
 * PUT /api/profile/phone — the number the signed-in person's text
 * notifications go to (N1; Settings → Notifications picks which events go by
 * text). Changes only the caller, so no permission; `null` clears it.
 */
export const PUT = withApi(
  {
    auth: "user",
    demo: "block-mutations",
    rateLimit: { action: "profile:phone", preset: "moderate" },
  },
  async ({ request, session }) => {
    const { phone } = await validateBody(request, PhoneSchema);
    const before = await ownPhoneContact(session.user.id);
    const saved = await updateOwnPhone(session.user.id, phone);
    if ((before?.phone ?? null) !== saved) {
      await auditUpdate(createAuditContext(request, session), "user", session.user.id, { phone: before?.phone ?? null }, { phone: saved }, session.user.email);
    }
    return successResponse({ phone: saved });
  },
);
