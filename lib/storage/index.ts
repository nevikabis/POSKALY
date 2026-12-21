/**
 * Object storage: one S3-compatible bucket (Cloudflare R2, AWS S3, MinIO or
 * DigitalOcean Spaces) chosen in Settings → Storage, with `.env` as the
 * fallback for the credentials. Every image the app stores — product photos,
 * the logo, a customer's avatar — goes through here; the media library lists
 * the bucket back. There is no local-disk provider: a self-hosted install
 * points at its own MinIO.
 */

import { getSettings } from "@/lib/settings/settings-store";
import { resolveStorageCredentials } from "@/lib/settings/credentials";
import {
  STORAGE_PROVIDER_LABELS,
  SUPPORTED_UPLOAD_MIME_TYPES,
  isSelectableStorageProvider,
  type StorageConfig,
  type StorageService,
} from "./types";
import { normalizePathPrefix } from "./key";
import { cleanContentType, mimeEssence } from "./content-type";
import { normalizePublicUrl, resolveStorageEndpoint } from "./endpoint";
import { S3CompatibleProvider } from "./providers/s3-compatible";
import { isStorageConfigured } from "./storage-readiness";
import { ServiceUnavailableError } from "@/lib/api/errors";

export * from "./types";

/** Image types every business must be able to upload, whatever the allow-list says. */
const ESSENTIAL_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"];

// The settings read behind every upload is memoised for a minute: the
// settings route clears it on save (`clearStorageConfigCache`).
const STORAGE_CONFIG_CACHE_TTL_MS = 60_000;
let storageConfigCache: { value: StorageConfig; expiresAt: number } | null = null;

export function clearStorageConfigCache() {
  storageConfigCache = null;
}

export async function getStorageConfig(): Promise<StorageConfig> {
  const now = Date.now();
  if (storageConfigCache && storageConfigCache.expiresAt > now) {
    return storageConfigCache.value;
  }

  const settings = await getSettings();
  const storage = settings.storage || {};

  let allowedMimeTypes: string[] =
    storage.allowedMimeTypes && storage.allowedMimeTypes.length > 0
      ? [...storage.allowedMimeTypes]
      : [...SUPPORTED_UPLOAD_MIME_TYPES];
  for (const type of ESSENTIAL_TYPES) {
    if (!allowedMimeTypes.includes(type)) allowedMimeTypes = [...allowedMimeTypes, type];
  }

  const provider = isSelectableStorageProvider(storage.provider)
    ? storage.provider
    : "cloudflare_r2";
  const creds = resolveStorageCredentials(storage, provider);

  const maxFileSizeMB = storage.maxFileSizeMB || 20;
  const config: StorageConfig = {
    provider,
    accountId: creds.accountId,
    endpoint: resolveStorageEndpoint({
      provider,
      accountId: creds.accountId,
      region: creds.region,
      endpoint: creds.endpoint,
    }),
    region: creds.region || "auto",
    bucketName: creds.bucketName,
    privateBucketName: creds.privateBucketName?.trim() || undefined,
    accessKeyId: creds.accessKeyId,
    secretAccessKey: creds.secretAccessKey,
    publicUrl: normalizePublicUrl(creds.publicUrl),
    maxFileSizeMB,
    maxImageSizeMB: storage.maxImageSizeMB || maxFileSizeMB,
    maxVideoSizeMB: storage.maxVideoSizeMB || 1024,
    allowedMimeTypes,
    pathPrefix: normalizePathPrefix(storage.pathPrefix) || "uploads/",
  };

  storageConfigCache = { value: config, expiresAt: now + STORAGE_CONFIG_CACHE_TTL_MS };
  return config;
}

export function createStorageService(config: StorageConfig): StorageService {
  return new S3CompatibleProvider(config);
}

/**
 * The bucket the business set up. Until Settings → Storage holds one, every
 * upload, the media library and expense receipts answer 503
 * STORAGE_NOT_CONFIGURED (the screens say where to set it up), not a 500
 * from the client builder (Q1: a fresh install's media picker failed so).
 */
export async function getStorageService(): Promise<StorageService> {
  const config = await getStorageConfig();
  if (!isStorageConfigured(config.provider, (field) => Boolean(config[field]))) {
    throw new ServiceUnavailableError(
      "File storage is not set up yet. Settings → Storage connects a bucket.",
      undefined,
      "STORAGE_NOT_CONFIGURED",
    );
  }
  return createStorageService(config);
}

function normalizeMimeType(contentType: string): string {
  if (!contentType) return "";
  const normalized = mimeEssence(contentType);
  return normalized === "image/jpg" ? "image/jpeg" : normalized;
}

function limitForContentType(
  config: StorageConfig,
  contentType: string,
): { maxMB: number; kind: "image" | "video" | "other" } {
  const ct = (contentType || "").toLowerCase();
  if (ct.startsWith("image/")) {
    return { maxMB: config.maxImageSizeMB ?? config.maxFileSizeMB, kind: "image" };
  }
  if (ct.startsWith("video/")) {
    return { maxMB: config.maxVideoSizeMB ?? config.maxFileSizeMB, kind: "video" };
  }
  return { maxMB: config.maxFileSizeMB, kind: "other" };
}

/**
 * Whether a file of this size and type may be stored: one media type, within
 * the limit for its kind, and of an allowed type. A family entry (`image/*`)
 * or any allowed type of the same family admits a sibling type, so an
 * allow-list naming `image/png` does not refuse a camera's HEIC or RAW.
 *
 * The type must be a single `type/subtype` (parameters are dropped): a list
 * like `image/png,image/svg+xml` would pass on its family and then be stored
 * as the object's Content-Type, which a browser reads by its last entry. A
 * valid result carries `contentType`, the cleaned type every path stores.
 */
export function validateUpload(
  config: StorageConfig,
  fileSize: number,
  contentType: string,
): { valid: boolean; error?: string; contentType?: string } {
  const cleaned = cleanContentType(contentType);
  if (!cleaned) {
    return {
      valid: false,
      error: `File type "${contentType}" is not a single media type (expected something like image/png)`,
    };
  }

  const { maxMB, kind } = limitForContentType(config, cleaned);
  const maxBytes = maxMB * 1024 * 1024;
  if (fileSize > maxBytes) {
    const sizeMB = (fileSize / 1024 / 1024).toFixed(1);
    const label = kind === "other" ? "File" : kind.charAt(0).toUpperCase() + kind.slice(1);
    return { valid: false, error: `${label} too large (${sizeMB}MB > ${maxMB}MB limit)` };
  }

  if (config.allowedMimeTypes.length === 0) return { valid: true, contentType: cleaned };

  const normalizedContentType = normalizeMimeType(cleaned);
  const normalizedAllowed = config.allowedMimeTypes.map(normalizeMimeType);
  if (normalizedAllowed.includes(normalizedContentType)) {
    return { valid: true, contentType: cleaned };
  }

  const family = normalizedContentType.split("/")[0];
  if (normalizedAllowed.includes(`${family}/*`)) return { valid: true, contentType: cleaned };
  if (
    (family === "image" || family === "video") &&
    normalizedAllowed.some((type) => type.startsWith(`${family}/`))
  ) {
    return { valid: true, contentType: cleaned };
  }

  return {
    valid: false,
    error: `File type "${contentType}" is not allowed. Allowed types: ${config.allowedMimeTypes.join(", ")}`,
  };
}

function publicAccessHint(config: StorageConfig): string {
  const bucket = config.bucketName || "your bucket";
  switch (config.provider) {
    case "cloudflare_r2":
      return (
        "Enable the r2.dev subdomain (or attach a custom domain) under " +
        `Cloudflare Dashboard → R2 → ${bucket} → Settings → Public access.`
      );
    case "digitalocean":
      return (
        "Set the Spaces file listing to public, or add a CDN endpoint, under " +
        `DigitalOcean → Spaces → ${bucket} → Settings.`
      );
    case "minio":
      return (
        `Give ${bucket} a public download policy (mc anonymous set download ` +
        `myminio/${bucket}), then put the browser-reachable base URL in Public URL.`
      );
    default:
      return (
        `Allow public reads on ${bucket} (bucket policy or CloudFront ` +
        "distribution), then set that URL as the Public URL."
      );
  }
}

/**
 * Reach the bucket with these credentials and, when asked, prove that a
 * stored file is readable by a browser: an upload that works while every
 * image then 404s is the most common storage mistake, and the test is
 * where it should be caught.
 */
export async function testStorageConnection(
  config: StorageConfig,
  testPublicUrl = false,
): Promise<{ success: boolean; message: string }> {
  try {
    const service = createStorageService(config);
    const apiResult = await service.testConnection();
    if (!apiResult.success || !testPublicUrl) return apiResult;

    try {
      const uploaded = await service.uploadFile(Buffer.from("_"), {
        fileName: `_pub_test_${Date.now()}.txt`,
        contentType: "text/plain",
        fileSize: 1,
      });

      let publicOk = false;
      try {
        const res = await fetch(uploaded.url, { method: "HEAD" });
        publicOk = res.ok;
      } catch {
        publicOk = false;
      }

      await service.deleteFile(uploaded.key).catch(() => null);

      if (!publicOk) {
        return {
          success: false,
          message: config.publicUrl
            ? "API credentials are correct, but the public URL is not " +
              `accessible. ${publicAccessHint(config)}`
            : "API credentials are correct, but no Public URL is set, so " +
              "stored files are not readable by browsers and every image " +
              `would break. ${publicAccessHint(config)}`,
        };
      }

      return {
        success: true,
        message: `${STORAGE_PROVIDER_LABELS[config.provider]} connected and public URL verified`,
      };
    } catch (pubError) {
      return {
        success: false,
        message: `API connected but public URL test failed: ${
          pubError instanceof Error ? pubError.message : String(pubError)
        }`,
      };
    }
  } catch (error) {
    return {
      success: false,
      message:
        error instanceof Error && error.message
          ? error.message
          : "Failed to initialize storage service",
    };
  }
}
