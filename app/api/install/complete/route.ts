import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { audit, createSystemAuditContext } from "@/lib/audit";
import { invalidateSettingsCache } from "@/lib/cache-invalidation";
import { installCompletion, type InstallWarningCode } from "@/lib/install/completion";
import { createInstallOwner } from "@/lib/install/create-owner";
import { assertInstallToken } from "@/lib/install/install-token";
import { assertLicense } from "@/lib/install/license-gate";
import { installPayloadSchema } from "@/lib/install/payload";
import { installDefaults, installSampleData, presetCategoriesWithSample } from "@/lib/install/sample-data";
import { applyInstallSettings, ensureSettingsDocument } from "@/lib/settings/install-settings";
import { applyBusinessTypeBranchStarter, setBusinessType } from "@/lib/business-type";
import {
  assertInstallable,
  claimInstall,
  markInstalled,
  releaseInstallClaim,
} from "@/lib/install/status";
import { clearStorageConfigCache } from "@/lib/storage";

/**
 * POST /api/install/complete — the one request that stands the business up:
 * settings, the owner account, the default branch/register/units, the sample
 * data if asked for, and the install stamp that locks this wizard forever.
 *
 * Nothing is written before the token and the license pass; the install
 * lease (`claimInstall`) keeps two buyers who press Install at the same
 * moment from creating two owners.
 */
export const POST = withApi(
  {
    auth: "optional",
    rateLimit: { action: "install:complete", preset: "moderate" },
  },
  async ({ request }) => {
    await assertInstallable();
    assertInstallToken(request);

    const body = await request.json().catch(() => null);
    const parsed = installPayloadSchema.safeParse(body);
    if (!parsed.success) {
      throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid installation payload");
    }
    const payload = parsed.data;

    await assertLicense(request, payload.license?.purchaseCode ?? "");

    await ensureSettingsDocument();
    if (!(await claimInstall())) {
      throw new NotFoundError("Not found");
    }

    let userId: string;
    try {
      await applyInstallSettings(payload);
      // BT port wave 0: the chosen type, its preset rows and its defaults, in one transaction; locked by the stamp.
      // A shop that asked for sample data gets the sample's catalogue, not the preset's categories (a hotel: both, T5 B5).
      await setBusinessType(payload.businessType, { categories: !payload.sampleData || presetCategoriesWithSample(payload.businessType), locale: payload.business.language, currency: payload.business.currency }).catch((error: unknown) => {
        throw error instanceof Error && /not ready|no longer offered|Unknown business type/.test(error.message) ? new ValidationError(error.message) : error;
      });
      clearStorageConfigCache();

      ({ userId } = await createInstallOwner(payload.admin));
    } catch (error) {
      await releaseInstallClaim().catch((releaseError: unknown) => {
        console.error("[install] The install lease was not released:", releaseError);
      });
      throw error;
    }

    try {
      await audit(
        { ...createSystemAuditContext(), request },
        {
          action: "CREATE",
          resource: "user",
          resourceId: userId,
          resourceName: payload.admin.email,
          changes: {
            after: { name: payload.admin.name, email: payload.admin.email, role: "owner" },
            summary: `The owner, ${payload.admin.email}, was created through the install wizard`,
          },
        },
      );
    } catch (error) {
      console.error("[install] The owner's audit entry was not written:", error);
    }

    const warnings: InstallWarningCode[] = [];
    const context = { ownerId: userId, businessName: payload.business.name, businessType: payload.businessType, currency: payload.business.currency };

    try {
      await installDefaults();
    } catch (error) {
      console.error("[install] The default branch, register and units were not created:", error);
      warnings.push("defaults_failed");
    }

    if (payload.sampleData) {
      try {
        const { created } = await installSampleData(context);
        if (created === 0) warnings.push("sample_data_empty");
      } catch (error) {
        console.error("[install] The sample data could not be created:", error);
        warnings.push("sample_data_failed");
      }
    }

    try {
      // BT port wave 8: a restaurant's floor and kitchen station, at the branch installDefaults just made.
      await applyBusinessTypeBranchStarter();
    } catch (error) {
      console.error("[install] The business type's branch starter was not created:", error);
    }

    try {
      await markInstalled();
    } catch (error) {
      console.error("[install] The install stamp was not written:", error);
    }

    try {
      invalidateSettingsCache();
    } catch (error) {
      console.error("[install] The settings cache was not expired:", error);
    }

    return successResponse(installCompletion(true, warnings));
  },
);
