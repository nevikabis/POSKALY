import "server-only";

import { validateUpload } from "@/lib/storage";
import type { StorageConfig, StorageService } from "@/lib/storage";
import { isVectorImageType, mimeEssence } from "@/lib/storage/content-type";
import { drawSvgUpload, pngFileName } from "./svg-drawing";
import {
  convertImageToWebp,
  imageDimensions,
  shouldConvertToWebp,
  undecodableImageType,
} from "./webp";

type UploadedMediaKind = "image" | "video" | "audio" | "document" | null;

interface UploadCandidate {
  name: string;
  type: string;
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface UploadedMediaRecord {
  _id: string;
  url: string;
  key: string;
  type: UploadedMediaKind;
  mimeType: string;
  filename: string;
  size: number;
  width?: number;
  height?: number;
}

interface UploadMediaFileDependencies {
  config: StorageConfig;
  storage: StorageService;
  uploadedBy?: string;
  /** Server-generated deterministic destination for a durable upload attempt. */
  customPath?: string;
  createId?: () => string;
  /**
   * Skip the WebP re-encode and store the image exactly as uploaded. Required
   * when the file is handed to a third party that rejects WebP — the WhatsApp
   * Cloud API only accepts JPEG and PNG for image messages.
   */
  preserveOriginalFormat?: boolean;
  /**
   * The request's: an SVG still waiting for its turn to be drawn when the
   * request is gone is dropped (lib/storage/svg-render-queue.ts).
   */
  signal?: AbortSignal;
  /**
   * Mime types this ONE call may store even when the storage allowlist omits
   * them, because the caller has already validated the file against a stricter
   * rule of its own.
   *
   * The chat attachments route checks every upload against the channel
   * capability table before getting here. Telegram is the only channel that
   * accepts audio, and the global allowlist has no audio types at all, so a
   * voice note passed the capability check and was then rejected here — leaving
   * Telegram's audio support unreachable. Passing the capability's own type list
   * keeps that authority in one place instead of widening `/api/upload` for
   * every caller in the app.
   */
  additionalAllowedMimeTypes?: string[];
}

interface PreparedUpload {
  buffer: Buffer;
  fileName: string;
  contentType: string;
  fileSize: number;
  width?: number;
  height?: number;
}

const IMAGE_CONTENT_TYPE_BY_EXTENSION: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
  heic: "image/heic",
  heif: "image/heif",
  bmp: "image/bmp",
  tif: "image/tiff",
  tiff: "image/tiff",
  ico: "image/x-icon",
};

/**
 * The type the file is checked and stored as. Parameters are dropped, so every
 * check below reads the same string the bucket will serve.
 */
function resolvedContentType(fileName: string, contentType: string): string {
  const declared = mimeEssence(contentType);
  if (declared && declared !== "application/octet-stream") return declared;

  const extension = fileName.split(".").pop()?.toLowerCase() ?? "";
  return IMAGE_CONTENT_TYPE_BY_EXTENSION[extension] ?? "application/octet-stream";
}

function mediaKind(contentType: string): UploadedMediaKind {
  if (contentType.startsWith("image/")) return "image";
  if (contentType.startsWith("video/")) return "video";
  if (contentType.startsWith("audio/")) return "audio";
  if (contentType === "application/pdf") return "document";
  return null;
}

/**
 * Widens only the type allowlist, never the size limits — those still come from
 * the storage configuration.
 */
function uploadConfig(dependencies: UploadMediaFileDependencies): StorageConfig {
  const extra = dependencies.additionalAllowedMimeTypes?.filter(Boolean);
  if (!extra?.length) return dependencies.config;
  return {
    ...dependencies.config,
    allowedMimeTypes: [
      ...dependencies.config.allowedMimeTypes,
      ...extra,
    ],
  };
}

/**
 * The upload as it will be stored when nothing re-encodes it.
 *
 * convertImageToWebp did two jobs beyond compression that a stored original
 * still needs: it reported width/height, and by failing it kept bytes that
 * are not a real image out of storage. `probePixels` asks for both — the
 * caller turns it off where a failed probe would mean nothing: a format
 * libvips cannot read (BMP/ICO/HEIC, already identified by
 * undecodableImageType). A vector never comes here (drawnVector).
 */
async function storeAsUploaded(
  buffer: Buffer,
  fileName: string,
  contentType: string,
  probePixels: boolean,
): Promise<PreparedUpload> {
  const stored: PreparedUpload = {
    buffer,
    fileName,
    contentType,
    fileSize: buffer.length,
  };
  if (!probePixels) return stored;

  const dimensions = await imageDimensions(buffer);
  if (!dimensions) throw new Error("Unable to read the uploaded image");
  return { ...stored, ...dimensions };
}

/**
 * An SVG as the PNG drawn from its sanitized self, in the uploader's turn
 * (one shared line for an upload with no uploader). The vector is not kept.
 */
async function drawnVector(
  buffer: Buffer,
  fileName: string,
  dependencies: UploadMediaFileDependencies,
): Promise<PreparedUpload> {
  const { png } = await drawSvgUpload(buffer, "logo", {
    owner: dependencies.uploadedBy ?? "uploads",
    ...(dependencies.signal ? { signal: dependencies.signal } : {}),
  });
  return {
    buffer: png.body,
    fileName: pngFileName(fileName),
    contentType: "image/png",
    fileSize: png.body.length,
    width: png.width,
    height: png.height,
  };
}

/** Refuses an upload validateUpload refuses; returns the cleaned type to store. */
function assertValidUpload(
  config: StorageConfig,
  fileSize: number,
  contentType: string,
): string {
  const validation = validateUpload(config, fileSize, contentType);
  if (!validation.valid || !validation.contentType) {
    throw new Error(validation.error || "Upload is not valid");
  }
  return validation.contentType;
}

export async function uploadMediaFile(
  file: UploadCandidate,
  dependencies: UploadMediaFileDependencies,
): Promise<UploadedMediaRecord> {
  const config = uploadConfig(dependencies);
  // Checked before anything reads it: a declared list such as
  // `image/png,image/svg+xml` is refused here rather than missing the vector
  // check below and being stored as the object's Content-Type.
  const originalContentType = assertValidUpload(
    config,
    file.size,
    resolvedContentType(file.name, file.type),
  );
  const type = mediaKind(originalContentType);

  const originalBuffer = Buffer.from(await file.arrayBuffer());
  // A BMP/ICO/HEIC reaching the encoder fails outright, so it is stored as
  // uploaded instead — see undecodableImageType. Corrupt bytes are a different
  // matter and must still be refused: whichever branch runs below, one of them
  // asks libvips to read the image and throws when it cannot.
  const undecodable = undecodableImageType(originalBuffer);
  // An SVG is never stored as it was sent (it can carry script, and the bucket
  // serves it from the store's own media host), whatever the caller asks, and
  // never drawn in this process: it is sanitized and drawn as a PNG within a
  // time and a memory limit (./svg-drawing.ts, RC-4). A logo or an icon keeps
  // its sanitized vector too, through its own route (./vector-upload.ts).
  const vector = type === "image" && isVectorImageType(originalContentType);
  const convertsToWebp =
    !vector &&
    type === "image" &&
    !dependencies.preserveOriginalFormat &&
    shouldConvertToWebp(originalContentType) &&
    !undecodable;
  const prepared: PreparedUpload = vector
    ? await drawnVector(originalBuffer, file.name, dependencies)
    : convertsToWebp
      ? await convertImageToWebp(originalBuffer, file.name)
      : await storeAsUploaded(
          originalBuffer,
          file.name,
          originalContentType,
          type === "image" && !undecodable,
        );

  const storedType = assertValidUpload(config, prepared.fileSize, prepared.contentType);

  const stored = await dependencies.storage.uploadFile(prepared.buffer, {
    fileName: prepared.fileName,
    contentType: storedType,
    fileSize: prepared.fileSize,
    customPath: dependencies.customPath,
    metadata: dependencies.uploadedBy
      ? {
          uploadedBy: dependencies.uploadedBy,
          originalName: file.name,
        }
      : undefined,
  });

  return {
    _id: dependencies.createId?.() ?? crypto.randomUUID(),
    url: stored.url,
    key: stored.key,
    type,
    mimeType: storedType,
    filename: prepared.fileName,
    size: prepared.fileSize,
    ...(prepared.width !== undefined && prepared.height !== undefined
      ? { width: prepared.width, height: prepared.height }
      : {}),
  };
}
