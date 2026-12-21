/**
 * Object keys for stored files.
 *
 * Every upload lands under the business's path prefix (Settings → Storage,
 * default `uploads/`) in a `<year>/<month>/<timestamp>-<random>/<name>`
 * folder, so two uploads of `logo.png` never collide and a listing by prefix
 * reads newest-first by folder name. One business, one prefix: there is no
 * per-owner scope here.
 */

import type { UploadOptions } from "./types";

/** `avatars/` or `products/2026/`: 1–8 folder segments, each a plain name. */
const SAFE_UPLOAD_DIRECTORY = /^(?:[a-zA-Z0-9_-]{1,64}\/){1,8}$/;

export function isSafeUploadDirectory(value: unknown): value is string {
  return typeof value === "string" && SAFE_UPLOAD_DIRECTORY.test(value);
}

/** `"  a//b/ "` → `"a/b/"`; dots and empty segments dropped; `""` when nothing is left. */
export function normalizePathPrefix(value: string | undefined | null): string {
  if (typeof value !== "string") return "";
  const segments = value
    .split("/")
    .map((segment) => segment.trim())
    .filter((segment) => segment && segment !== "." && segment !== "..");
  return segments.length ? `${segments.join("/")}/` : "";
}

function randomKeySegment(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function generateStorageKey(
  pathPrefix: string | undefined,
  options: UploadOptions,
): string {
  const prefix = pathPrefix || "";
  const timestamp = Date.now();
  const randomSuffix = randomKeySegment();

  // The browser's file name, reduced to characters every provider and every
  // URL accepts; a path typed into the name is cut to its last segment.
  const originalBaseName = options.fileName.split(/[\\/]/).pop() || "upload";
  const sanitizedName =
    originalBaseName
      .normalize("NFKC")
      .replace(/[^a-zA-Z0-9._-]/g, "_")
      .replace(/^\.+/, "") || "upload";
  const uploadDirectory = `${timestamp}-${randomSuffix}`;

  if (options.customPath) {
    // A folder keeps the unique sub-folder; an exact path is honoured as is
    // (a logo that must sit at a fixed key).
    if (options.customPath.endsWith("/")) {
      return `${prefix}${options.customPath}${uploadDirectory}/${sanitizedName}`;
    }
    return `${prefix}${options.customPath}`;
  }

  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");

  return `${prefix}${year}/${month}/${uploadDirectory}/${sanitizedName}`;
}
