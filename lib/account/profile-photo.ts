import "server-only";

import sharp from "sharp";
import { ValidationError } from "@/lib/api/errors";
import { getStorageConfig, getStorageService } from "@/lib/storage";
import { normalizePathPrefix } from "@/lib/storage/key";
import { isPublicMediaKey } from "@/lib/storage/private-prefixes";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { users } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";

/**
 * The signed-in person's own profile photo. It is shown in the header and the
 * account menu, so it is stored in PUBLIC storage under `avatars/` — always
 * re-encoded here as a 256×256 WebP, so what is served is never the uploaded
 * bytes (no SVG, no metadata, no oversized camera photo).
 */

export const PROFILE_PHOTO_MAX_SIZE_MB = 5;
const PROFILE_PHOTO_SIZE_PX = 256;
const PROFILE_PHOTO_FOLDER = "avatars/";
const PROFILE_PHOTO_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export interface ProfilePhotoChange {
  before: string | null;
  after: string | null;
}

/** The key is ours to delete only when it is a profile photo under this business's prefix. */
async function isProfilePhotoKey(key: string): Promise<boolean> {
  const config = await getStorageConfig();
  return key.startsWith(`${normalizePathPrefix(config.pathPrefix)}${PROFILE_PHOTO_FOLDER}`);
}

/**
 * Writes the account's photo fields and answers what they held before, in
 * one transaction: what `findByIdAndUpdate` (without `new`) answered.
 */
async function swapPhoto(
  userId: string,
  next: { image: string | null; imageKey: string | null },
): Promise<{ image?: string; imageKey?: string } | null> {
  return withTransaction("profile.photo", async (tx) => {
    const [previous] = await tx
      .select({ image: users.image, imageKey: users.imageKey })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!previous) return null;
    await tx.update(users).set(next).where(eq(users.id, userId));
    return { image: previous.image ?? undefined, imageKey: previous.imageKey ?? undefined };
  });
}

async function deleteOldPhoto(key: string | undefined): Promise<void> {
  if (!key || !(await isProfilePhotoKey(key))) return;
  try {
    const storage = await getStorageService();
    await storage.deleteFile(key);
  } catch (error) {
    // The new photo is already saved; a file left behind is not worth failing for.
    console.error("Could not delete the old profile photo:", error);
  }
}

export async function setOwnProfilePhoto(
  userId: string,
  file: { bytes: Buffer; contentType: string },
): Promise<ProfilePhotoChange> {
  const contentType = file.contentType.toLowerCase().split(";")[0]!.trim();
  if (!PROFILE_PHOTO_TYPES.has(contentType)) throw new ValidationError("Use a PNG, JPG, WebP or GIF image");
  if (file.bytes.length === 0) throw new ValidationError("The file is empty");
  if (file.bytes.length > PROFILE_PHOTO_MAX_SIZE_MB * 1024 * 1024) {
    throw new ValidationError(`That image is larger than ${PROFILE_PHOTO_MAX_SIZE_MB} MB`);
  }

  let webp: Buffer;
  try {
    webp = await sharp(file.bytes, { failOn: "error" })
      .rotate()
      .resize(PROFILE_PHOTO_SIZE_PX, PROFILE_PHOTO_SIZE_PX, { fit: "cover", position: "attention" })
      .webp({ quality: 85 })
      .toBuffer();
  } catch {
    throw new ValidationError("That file could not be read as an image");
  }

  const storage = await getStorageService();
  const stored = await storage.uploadFile(webp, {
    fileName: "photo.webp",
    contentType: "image/webp",
    fileSize: webp.length,
    customPath: PROFILE_PHOTO_FOLDER,
    metadata: { purpose: "profile-photo", userId },
  });

  const previous = await swapPhoto(userId, { image: stored.url, imageKey: stored.key });

  await deleteOldPhoto(previous?.imageKey);
  return { before: previous?.image ?? null, after: stored.url };
}

const PROFILE_PHOTO_TYPE_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

/**
 * A media-library image's bytes, for a photo chosen with "Select existing".
 * Only a public library key is taken, and it is read from the store's own
 * storage, so the server never fetches an address the caller made up. The
 * result goes through `setOwnProfilePhoto` like an upload: re-encoded into
 * `avatars/`, never pointing the account at the library file itself.
 */
export async function readLibraryImage(key: string): Promise<{ bytes: Buffer; contentType: string }> {
  const config = await getStorageConfig();
  if (!isPublicMediaKey(key, config.pathPrefix || "")) {
    throw new ValidationError("Choose an image from the media library");
  }
  const contentType = PROFILE_PHOTO_TYPE_BY_EXTENSION[key.split(".").pop()?.toLowerCase() ?? ""];
  if (!contentType) throw new ValidationError("Use a PNG, JPG, WebP or GIF image");

  const maxBytes = PROFILE_PHOTO_MAX_SIZE_MB * 1024 * 1024;
  const tooLarge = () => new ValidationError(`That image is larger than ${PROFILE_PHOTO_MAX_SIZE_MB} MB`);
  const storage = await getStorageService();
  let response: Response;
  try {
    response = await fetch(await storage.getDownloadUrl(key, 300), {
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
  } catch {
    throw new ValidationError("That image could not be read from storage");
  }
  if (!response.ok || !response.body) throw new ValidationError("That image could not be read from storage");
  if (Number(response.headers.get("content-length")) > maxBytes) throw tooLarge();

  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  return { bytes: Buffer.concat(chunks), contentType };
}

export async function removeOwnProfilePhoto(userId: string): Promise<ProfilePhotoChange> {
  const previous = await swapPhoto(userId, { image: null, imageKey: null });

  await deleteOldPhoto(previous?.imageKey);
  return { before: previous?.image ?? null, after: null };
}
