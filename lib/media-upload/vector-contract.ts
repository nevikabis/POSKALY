/**
 * SVG logos and icons (Posmic POS-056, ported in RC-4): what the vector upload takes and makes, in one place for the
 * server (`POST /api/upload/vector`, lib/media-upload/vector-upload.ts) and the settings' brand cards. Pure, no
 * imports: the browser reads it too.
 *
 * A logo or an icon may be an SVG. It goes through the server only, never straight to the bucket: the server
 * sanitizes it (lib/storage/svg-sanitizer.ts), draws a PNG from it in a process of its own
 * (lib/storage/svg-raster.ts) and keeps the PNG as the picture every record, receipt, email, PDF and app icon reads.
 * The sanitized SVG is kept beside it and served by this app alone (`GET /api/media/vectors/<folder>.svg`), for a
 * page's `<img>`.
 */

/** The largest SVG taken, and the largest sanitized SVG kept (Posmic's contract `SVG_UPLOAD_MAX_BYTES`). */
export const SVG_UPLOAD_MAX_BYTES = 512 * 1024;

export const SVG_CONTENT_TYPE = "image/svg+xml";

/**
 * The PNG made from an SVG: `logo` keeps the drawing's shape within 1024 × 1024 (the logo and its dark one);
 * `square` centres it on a see-through 512 × 512 square (the favicon).
 */
export const VECTOR_SHAPES = ["logo", "square"] as const;
export type VectorShape = (typeof VECTOR_SHAPES)[number];

/** Who may upload an SVG: the people who set the logo and the icon (Settings → Appearance). */
export const VECTOR_UPLOAD_PERMISSION = "settings.general";

/**
 * Whether a chosen file is an SVG: by the type the browser gives it, else by its name (some systems give `.svg` no
 * type, which a multipart body then carries as a generic binary). Only where to send it: the sanitizer is the check.
 */
export function isSvgFile(file: { name?: string; type?: string }): boolean {
  const [essence = ""] = (file.type ?? "").split(";");
  const type = essence.trim().toLowerCase();
  const untyped = type === "" || type === "application/octet-stream";
  return type === SVG_CONTENT_TYPE || (untyped && /\.svg$/i.test(file.name ?? ""));
}
