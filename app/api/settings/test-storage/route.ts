import { NextResponse } from "next/server";
import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import {
  testStorageConnection,
  SELECTABLE_STORAGE_PROVIDERS,
  isSelectableStorageProvider,
  type StorageConfig,
} from "@/lib/storage";
import { normalizePublicUrl } from "@/lib/storage/endpoint";
import { STORAGE_CREDENTIAL_BLOCKS } from "@/lib/settings/credentials";
import { savedStorageCredentials } from "@/lib/settings/connection-tests";

const TestStorageSchema = z.record(z.string(), z.unknown());

/**
 * POST /api/settings/test-storage — reach the bucket with what the form
 * holds. A typed value wins over the saved one, a blank field falls back to
 * what is saved (secrets never come back to the browser, so the form sends
 * them blank unless retyped), and the public URL is proven by a real upload.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "settings.storage",
    demo: "block-mutations",
    rateLimit: { action: "settings:test-storage", preset: "strict" },
  },
  async ({ request }) => {
    try {
      const body = TestStorageSchema.parse(await request.json());

      const provider = body.provider;
      if (!isSelectableStorageProvider(provider)) {
        return NextResponse.json(
          {
            success: false,
            message: `Select a storage provider first (one of: ${SELECTABLE_STORAGE_PROVIDERS.join(", ")})`,
          },
          { status: 400 },
        );
      }

      const saved = await savedStorageCredentials(provider);

      const posted = body[STORAGE_CREDENTIAL_BLOCKS[provider] ?? "r2"];
      const typed: Record<string, unknown> =
        posted && typeof posted === "object" && !Array.isArray(posted)
          ? (posted as Record<string, unknown>)
          : {};

      const typedOrSaved = (value: unknown, fallback?: string) => {
        const typedValue = typeof value === "string" ? value.trim() : "";
        return typedValue || fallback;
      };
      const accountId = typedOrSaved(typed.accountId, saved.accountId);
      const endpoint = typedOrSaved(typed.endpoint, saved.endpoint);
      const region = typedOrSaved(typed.region, saved.region);
      const bucketName = typedOrSaved(typed.bucketName, saved.bucketName);
      const privateBucketName = typedOrSaved(typed.privateBucketName, saved.privateBucketName);
      const publicUrl = typedOrSaved(typed.publicUrl, saved.publicUrl);
      const accessKeyId = typedOrSaved(typed.accessKeyId, saved.accessKeyId);
      const secretAccessKey = typedOrSaved(typed.secretAccessKey, saved.secretAccessKey);

      if (!bucketName || !accessKeyId || !secretAccessKey) {
        return NextResponse.json(
          { success: false, message: "Bucket name, access key ID, and secret access key are required" },
          { status: 400 },
        );
      }
      if (provider === "cloudflare_r2" && !accountId) {
        return NextResponse.json(
          { success: false, message: "Account ID is required for Cloudflare R2" },
          { status: 400 },
        );
      }
      if (provider === "minio" && !endpoint) {
        return NextResponse.json(
          { success: false, message: "Endpoint URL is required for MinIO" },
          { status: 400 },
        );
      }

      const config: StorageConfig = {
        provider,
        accountId,
        endpoint,
        region: region || "auto",
        bucketName,
        privateBucketName,
        accessKeyId,
        secretAccessKey,
        publicUrl: normalizePublicUrl(publicUrl),
        maxFileSizeMB: 10,
        allowedMimeTypes: [],
      };

      const result = await testStorageConnection(config, true);
      return NextResponse.json({ success: result.success, message: result.message });
    } catch (error) {
      console.error("Storage test error:", error);
      return NextResponse.json(
        {
          success: false,
          message:
            error instanceof Error && error.message
              ? error.message
              : "Failed to test storage connection",
        },
        { status: 500 },
      );
    }
  },
);
