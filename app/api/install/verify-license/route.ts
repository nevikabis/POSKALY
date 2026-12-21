import { ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { assertInstallToken } from "@/lib/install/install-token";
import { assertLicense } from "@/lib/install/license-gate";
import { installLicenseSchema } from "@/lib/install/payload";
import { assertInstallable } from "@/lib/install/status";

/**
 * The wizard's first step checks the purchase code here, so a mistyped or
 * already-used one is said at once rather than after the last step. The
 * finish step checks again — this route is a courtesy, not the gate.
 *
 * Behind the same two gates as every wizard route that reaches out: 404 once
 * the store is installed, and the install token, so a stranger who found the
 * address cannot spend the store's attempts at the license server.
 */
export const POST = withApi(
  {
    auth: "optional",
    rateLimit: { action: "install:verify-license", preset: "moderate" },
  },
  async ({ request }) => {
    await assertInstallable();
    assertInstallToken(request);

    const body = await request.json().catch(() => null);
    const parsed = installLicenseSchema.safeParse(body);
    if (!parsed.success) {
      throw new ValidationError("Enter your Envato purchase code");
    }
    await assertLicense(request, parsed.data.purchaseCode);
    return successResponse({ ok: true });
  },
);
