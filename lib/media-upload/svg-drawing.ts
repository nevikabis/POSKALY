import "server-only";

import { ApiError } from "@/lib/api/errors";
import { renderSvgPng, SvgNotDrawableError, type RasterBox, type SvgRaster } from "@/lib/storage/svg-raster";
import { sanitizeSvg, SvgRefusedError, type SanitizedSvg } from "@/lib/storage/svg-sanitizer";
import { SVG_UPLOAD_MAX_BYTES, type VectorShape } from "./vector-contract";

/**
 * SVG logos and icons (Posmic POS-056, ported in RC-4): an uploaded SVG made safe and drawn, the step every SVG that
 * reaches this app takes before anything is stored. The logo and the icon keep the sanitized SVG beside the PNG
 * (./vector-upload.ts); any other upload keeps the PNG only (./upload-file.ts). Neither ever stores the SVG as it was
 * sent, and neither draws one in the server's own process (lib/storage/svg-raster.ts).
 */

/** The PNG each shape makes (./vector-contract.ts says what each is for). */
export const VECTOR_RASTER_BOXES: Readonly<Record<VectorShape, RasterBox>> = {
  logo: { width: 1024, height: 1024, fit: "inside" },
  square: { width: 512, height: 512, fit: "contain" },
};

/** 422: an SVG this upload does not take. `svg` names the sanitizer's rule (or `not_drawable`, the renderer's). */
export function vectorNotAccepted(message: string, reason: "type" | "size" | "content", svg: string): ApiError {
  const error = new ApiError(message, 422, "FILE_NOT_ACCEPTED");
  error.details = { reason, svg, maxBytes: SVG_UPLOAD_MAX_BYTES };
  return error;
}

/** The uploaded name with its extension made `.png`: `brand.svg` → `brand.png`. */
export function pngFileName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? "";
  const stem = base.replace(/\.[^.]*$/, "").trim();
  return `${stem || "logo"}.png`;
}

/**
 * Sanitizes an SVG and draws its PNG in `turn.owner`'s turn; throws 422 FILE_NOT_ACCEPTED for a file that is not
 * taken or cannot be drawn, 429 when the owner has pictures waiting already, 503 when the server's line is full, and
 * 400 when `turn.signal` (the request's) is aborted.
 */
export async function drawSvgUpload(
  svg: Buffer,
  shape: VectorShape,
  turn: { owner: string; signal?: AbortSignal },
): Promise<{ sanitized: SanitizedSvg; png: SvgRaster }> {
  let sanitized: SanitizedSvg;
  try {
    sanitized = sanitizeSvg(svg);
  } catch (error) {
    if (error instanceof SvgRefusedError) {
      throw vectorNotAccepted(error.message, error.reason === "too_large" || error.reason === "empty" ? "size" : "content", error.reason);
    }
    throw error;
  }
  try {
    return { sanitized, png: await renderSvgPng(sanitized.svg, VECTOR_RASTER_BOXES[shape], turn) };
  } catch (error) {
    if (error instanceof SvgNotDrawableError) throw vectorNotAccepted(error.message, "content", "not_drawable");
    throw error;
  }
}
