import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { getStorageConfig, testStorageConnection } from "@/lib/storage";
import { isStorageConfigured } from "@/lib/storage/storage-readiness";

/**
 * GET /api/settings/storage-status — what the saved storage settings amount
 * to: configured or not, reachable or not, and the non-secret details the
 * Storage page shows in its status card.
 */
export const GET = withApi({ auth: "user", permission: "settings.storage" }, async () => {
  const config = await getStorageConfig();
  const connection = await testStorageConnection(config);

  return successResponse({
    provider: config.provider,
    configured: isStorageConfigured(config.provider, (field) => Boolean(config[field])),
    connection,
    details: {
      bucketName: config.bucketName,
      region: config.region,
      publicUrl: config.publicUrl,
      pathPrefix: config.pathPrefix,
      maxFileSizeMB: config.maxFileSizeMB,
      allowedMimeTypesCount: config.allowedMimeTypes.length,
    },
  });
});
