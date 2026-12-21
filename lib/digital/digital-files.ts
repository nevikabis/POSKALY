import { ValidationError } from "../api/errors";
import { getStorageService } from "../storage";
import { PRIVATE_UPLOAD_PREFIX } from "../storage/private-prefixes";

/**
 * CG3 W3-T7 (G9.1; DG2 "File", DG6): the private file a digital product delivers. It is stored under
 * `private/digital-files/` (never in the media library, never public) and opened only through a delivery's signed link: a short
 * TTL on the storage's own signed URL, the link's own limit and expiry decided by the fulfilment row (`download.ts`).
 */

export const DIGITAL_FILE_PREFIX = `${PRIVATE_UPLOAD_PREFIX}digital-files/`;
export const DIGITAL_FILE_MAX_MB = 25;
/** The storage's signed URL lives this long: enough to start the download, short enough that a copy of it is useless later. */
export const SIGNED_URL_SECONDS = 120;

export const isDigitalFileKey = (key: string): boolean => key.startsWith(DIGITAL_FILE_PREFIX) && !key.includes("..") && !key.includes("\\");

export interface StoredDigitalFile {
  key: string;
  name: string;
  contentType: string;
  size: number;
}

/** Stores the shop's file for a product; DG2 keeps what this returns. Any type is allowed: it is only ever sent as a download. */
export async function storeDigitalFile(file: { bytes: Buffer; name: string; contentType: string }): Promise<StoredDigitalFile> {
  if (file.bytes.length === 0) throw new ValidationError({ file: ["The file is empty"] });
  if (file.bytes.length > DIGITAL_FILE_MAX_MB * 1024 * 1024) throw new ValidationError({ file: [`That file is larger than ${DIGITAL_FILE_MAX_MB} MB`] });
  const contentType = (file.contentType || "application/octet-stream").toLowerCase().split(";")[0]!.trim();
  const name = file.name.replace(/[\\/\0]/g, "_").slice(0, 200) || "download";
  const storage = await getStorageService();
  const stored = await storage.uploadPrivateFile(file.bytes, { fileName: name, contentType, fileSize: file.bytes.length, customPath: DIGITAL_FILE_PREFIX, metadata: { purpose: "digital-file" } });
  if (!isDigitalFileKey(stored.key)) throw new Error(`The storage kept the file at an unexpected key: ${stored.key}`);
  return { key: stored.key, name, contentType, size: file.bytes.length };
}

/** A short-lived URL for one download. A storage that streams instead of redirecting cannot sign: the caller answers 409. */
export async function signedDownloadUrl(key: string, fileName: string): Promise<string | null> {
  if (!isDigitalFileKey(key)) return null;
  const storage = await getStorageService();
  const download = await storage.getPrivateDownload(key, { disposition: "attachment", filename: fileName, expiresInSeconds: SIGNED_URL_SECONDS });
  return download.kind === "redirect" ? download.url : null;
}

export async function deleteDigitalFile(key: string): Promise<void> {
  if (!isDigitalFileKey(key)) return;
  const storage = await getStorageService();
  await storage.deletePrivateFile(key);
}
