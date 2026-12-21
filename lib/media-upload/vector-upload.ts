import "server-only";

import { eq } from "drizzle-orm";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/pg/client";
import { mediaVectors } from "@/lib/pg/schema";
import { validateUpload, type StorageConfig, type StorageService } from "@/lib/storage";
import { folderOfPicture, isVectorFolder, vectorUrl } from "@/lib/storage/vector-url";
import { drawSvgUpload, pngFileName } from "./svg-drawing";
import type { VectorShape } from "./vector-contract";

/**
 * SVG logos and icons (Posmic POS-056, ported in RC-4): a logo or an icon uploaded as an SVG.
 *
 * This is the one way an SVG is kept as a vector, and it goes through the server (`POST /api/upload/vector`):
 *
 *   storeVectorUpload  the SVG is sanitized and a PNG is drawn from the result in a process of its own, within a time
 *                      and a memory limit, in the uploader's turn (./svg-drawing.ts). The PNG is the upload: stored in
 *                      the bucket like any picture (`image/png`), so the setting that holds its address, the receipt,
 *                      the email, the PDF and the app icon all read a PNG and none needs to know an SVG was ever
 *                      there. The sanitized SVG is kept beside it in `media_vectors`, under the PNG key's random
 *                      folder.
 *   readVectorImage    the sanitized SVG, for `GET /api/media/vectors/<folder>.svg`, which serves it as an image
 *                      that runs and loads nothing (lib/storage/svg-image-headers.ts).
 *
 * Posmic keeps the vector in its private bucket under its files service's row; this app has no files table and its
 * private bucket is optional (without one, private keys share the public bucket), so the vector is kept in the
 * database instead, as Posmic keeps its platform brand's. Nothing the bucket serves is ever an SVG.
 *
 * The PNG is stored first, then its row: a failure in between leaves a PNG with no vector, which reads as a picture
 * like any other, never a vector without its PNG.
 */

export interface StoredVector {
  /** The PNG's public address: what a setting holds, and what every reader that cannot draw a vector shows. */
  url: string;
  key: string;
  /** The sanitized SVG's address on this app, for a page's `<img>`. */
  vectorUrl: string;
  mimeType: "image/png";
  filename: string;
  size: number;
  width: number;
  height: number;
  /** What the sanitizer took out, each kind once. */
  removed: string[];
}

/** Sanitizes an SVG, draws its PNG and keeps both; see the module comment. */
export async function storeVectorUpload(
  input: { fileName: string; svg: Buffer; shape: VectorShape },
  dependencies: { config: StorageConfig; storage: StorageService; uploadedBy: string; signal?: AbortSignal },
): Promise<StoredVector> {
  const { sanitized, png } = await drawSvgUpload(input.svg, input.shape, {
    owner: dependencies.uploadedBy,
    ...(dependencies.signal ? { signal: dependencies.signal } : {}),
  });

  const validation = validateUpload(dependencies.config, png.body.length, "image/png");
  if (!validation.valid) throw new ApiError(validation.error ?? "Upload is not valid", 422, "FILE_NOT_ACCEPTED");

  const filename = pngFileName(input.fileName);
  const stored = await dependencies.storage.uploadFile(png.body, {
    fileName: filename,
    contentType: "image/png",
    fileSize: png.body.length,
    metadata: { uploadedBy: dependencies.uploadedBy, originalName: input.fileName },
  });
  // The stored key's own random folder (lib/storage/key.ts): the vector's address and its tie to the PNG.
  const folder = folderOfPicture(stored.key);
  if (!folder) throw new Error(`vector upload: the stored key "${stored.key}" has no random folder`);

  await getDb().insert(mediaVectors).values({ folder, pngKey: stored.key, svg: sanitized.svg, uploadedBy: dependencies.uploadedBy });

  return {
    url: stored.url,
    key: stored.key,
    vectorUrl: vectorUrl({ folder }),
    mimeType: "image/png",
    filename,
    size: png.body.length,
    width: png.width,
    height: png.height,
    removed: sanitized.removed,
  };
}

/** The sanitized SVG an address's folder names, or null for one that names none. Anyone may ask, as anyone may load the PNG. */
export async function readVectorImage(folder: string): Promise<{ svg: string; createdAt: Date } | null> {
  if (!isVectorFolder(folder)) return null;
  const [row] = await getDb()
    .select({ svg: mediaVectors.svg, createdAt: mediaVectors.createdAt })
    .from(mediaVectors)
    .where(eq(mediaVectors.folder, folder))
    .limit(1);
  return row ?? null;
}
