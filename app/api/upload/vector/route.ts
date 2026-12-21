import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/handler";
import { ApiError } from "@/lib/api/errors";
import { getStorageConfig, getStorageService } from "@/lib/storage";
import { readUploadForm, UploadTooLargeError } from "@/lib/media-upload/upload-policy";
import {
  isSvgFile,
  SVG_UPLOAD_MAX_BYTES,
  VECTOR_SHAPES,
  VECTOR_UPLOAD_PERMISSION,
  type VectorShape,
} from "@/lib/media-upload/vector-contract";
import { storeVectorUpload } from "@/lib/media-upload/vector-upload";

/** Multipart framing around the one file and its shape. */
const FORM_OVERHEAD_BYTES = 64 * 1024;

const isVectorShape = (value: unknown): value is VectorShape =>
  typeof value === "string" && (VECTOR_SHAPES as readonly string[]).includes(value);

function notAccepted(message: string, reason: "type" | "size", svg: string): ApiError {
  const error = new ApiError(message, 422, "FILE_NOT_ACCEPTED");
  error.details = { reason, svg, maxBytes: SVG_UPLOAD_MAX_BYTES };
  return error;
}

/**
 * POST /api/upload/vector — a logo or an icon as an SVG (Posmic POS-056, RC-4), multipart: `file` (the SVG, at most
 * 512 KB) and `shape` (`logo`: within 1024 × 1024; `square`: centred on a see-through 512 × 512).
 *
 * The SVG comes through the server only, never straight to the bucket: it is sanitized, a PNG is drawn from it in a
 * process of its own within a time and a memory limit, and the PNG is stored as the picture
 * (lib/media-upload/vector-upload.ts). Answers 201 with the PNG's `url` (what the setting holds) and the sanitized
 * SVG's `vectorUrl` (for a page's `<img>`). 422 FILE_NOT_ACCEPTED (`details.reason` `type`, `size` or `content`,
 * `details.svg` the rule) for a file that is not taken; 429 when this person's pictures are still being drawn, 503
 * when the server's line is full (`Retry-After`). Granted to whoever sets the logo and the icon.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: VECTOR_UPLOAD_PERMISSION,
    rateLimit: { action: "upload:vector", preset: "moderate" },
  },
  async ({ request, session }) => {
    let formData: FormData;
    try {
      formData = await readUploadForm(request, SVG_UPLOAD_MAX_BYTES + FORM_OVERHEAD_BYTES);
    } catch (error) {
      if (error instanceof UploadTooLargeError) {
        return NextResponse.json({ success: false, message: error.message }, { status: 413 });
      }
      throw error;
    }

    const file = formData.get("file");
    const shape = formData.get("shape");
    if (!(file instanceof File)) {
      return NextResponse.json({ success: false, message: "No file provided" }, { status: 400 });
    }
    if (!isVectorShape(shape)) {
      return NextResponse.json(
        { success: false, message: `shape must be one of ${VECTOR_SHAPES.join(", ")}` },
        { status: 400 },
      );
    }
    if (!isSvgFile(file)) {
      throw notAccepted("Send the SVG file itself. A PNG, JPEG or WebP picture goes through the picture upload.", "type", "not_svg");
    }
    if (file.size > SVG_UPLOAD_MAX_BYTES) {
      throw notAccepted(`An SVG may be at most ${SVG_UPLOAD_MAX_BYTES / 1024} KB. Simplify it or export it smaller.`, "size", "too_large");
    }

    // The bucket first: with none set up (503 STORAGE_NOT_CONFIGURED) nothing is drawn.
    const [config, storage] = await Promise.all([getStorageConfig(), getStorageService()]);
    const stored = await storeVectorUpload(
      { fileName: file.name, svg: Buffer.from(await file.arrayBuffer()), shape },
      { config, storage, uploadedBy: session.user.id, signal: request.signal },
    );

    return NextResponse.json({ success: true, data: stored }, { status: 201 });
  },
);
