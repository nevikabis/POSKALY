import "server-only";

import { ValidationError } from "@/lib/api/errors";
import { assertFormContentType } from "@/lib/api/form-body";
import { MAX_UPLOAD_SIZE_MB, type StorageConfig } from "@/lib/storage/types";

/**
 * How much one upload request may carry. Every uploader is a signed-in
 * staff account with an upload permission (`lib/storage/media-access.ts`),
 * so the limits are the business's own (Settings → Storage), capped by what
 * the server will hold in memory.
 */

const MB = 1024 * 1024;

/** Files per request; the uploader component sends batches of this size. */
export const MAX_FILES_PER_UPLOAD = 20;

/** Multipart framing around the files themselves. */
const MULTIPART_OVERHEAD_BYTES = MB;

export function maxFilesPerUpload(): number {
  return MAX_FILES_PER_UPLOAD;
}

/** The largest request body the upload route reads, in bytes. */
export function uploadBodyLimit(config: StorageConfig): number {
  const largestMB = Math.max(
    ...[config.maxFileSizeMB, config.maxImageSizeMB, config.maxVideoSizeMB].filter(
      (value): value is number => Number.isFinite(value),
    ),
  );
  return (
    Math.min(Number.isFinite(largestMB) ? largestMB : 0, MAX_UPLOAD_SIZE_MB) * MB +
    MULTIPART_OVERHEAD_BYTES
  );
}

export class UploadTooLargeError extends Error {
  constructor(limitBytes: number) {
    super(`This upload is larger than ${Math.floor(limitBytes / MB)} MB`);
    this.name = "UploadTooLargeError";
  }
}

/**
 * Parse the multipart body without reading more than `maxBytes` of it: the
 * declared length is checked first, then the stream is counted as it is
 * read, so an oversized upload is refused before it fills memory.
 */
export async function readUploadForm(request: Request, maxBytes: number): Promise<FormData> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new UploadTooLargeError(maxBytes);
  }
  assertFormContentType(request);
  if (!request.body) return request.formData();

  let received = 0;
  let tooLarge = false;
  const counted = request.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        if (received > maxBytes) {
          tooLarge = true;
          controller.error(new UploadTooLargeError(maxBytes));
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );

  try {
    return await new Response(counted, {
      headers: { "content-type": request.headers.get("content-type") ?? "" },
    }).formData();
  } catch (error) {
    if (tooLarge) throw new UploadTooLargeError(maxBytes);
    // Not a form after all (a truncated or malformed multipart body).
    if (error instanceof TypeError) throw new ValidationError("The uploaded form could not be read");
    throw error;
  }
}
