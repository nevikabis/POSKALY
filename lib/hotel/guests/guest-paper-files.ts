import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { HOTEL_GUEST_DOCUMENT_MAX_BYTES, HOTEL_GUEST_DOCUMENT_TYPES, type HotelGuestDocumentType } from "@/lib/pg/schema";
import { ApiError, NotFoundError, ServiceUnavailableError, ValidationError } from "@/lib/api/errors";
import { SIGNATURES } from "@/lib/expenses/expense-receipt-files";
import { getStorageService, type StorageService } from "@/lib/storage";
import { fetchStoredFile, readCappedBody } from "@/lib/storage/fetch-stored-file";
import { GUEST_DOCUMENTS_PREFIX } from "@/lib/storage/private-prefixes";

/**
 * D-871 (POS-167; posmic packages/core/src/hotel/guests/guest-paper-files.ts): the bytes of guests' papers. They leave this
 * process sealed only: AES-256-GCM with a key of the file's own, which the caller keeps in the paper's row and nowhere else.
 * Where a shop has no private bucket its private files share the public one, so an object's address must open nothing; and a
 * paper whose key is blanked is gone at once, even when the bucket does not delete its object. The seal is bound to the paper's id.
 *
 * Posify's storage has no `writeFile`/`readFile`: a paper is stored with `uploadPrivateFile` at an exact key (a `customPath`
 * without a trailing slash is kept as is) and read back through `getPrivateDownload` (a short signed link fetched here without
 * following a redirect, or the streamed bytes).
 *
 * A storage failure is a plain 503 and a log line without the object's key.
 */

export interface PaperFile {
  contentType: HotelGuestDocumentType;
  bytes: Buffer;
}

/** Where a sealed paper lies and what opens it. */
export interface StoredPaper {
  storageKey: string;
  contentKey: string;
}

const WRONG_TYPE = "Choose a PDF, JPG or PNG file";
const isPaperType = (type: string): type is HotelGuestDocumentType => (HOTEL_GUEST_DOCUMENT_TYPES as readonly string[]).includes(type);

/** The file from a `data:<type>;base64,<bytes>` address, or a 400 saying what is wrong. */
export function readPaperFile(data: string): PaperFile {
  const match = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]*)$/i.exec(data.trim());
  if (!match) throw new ValidationError({ data: [WRONG_TYPE] });
  const declared = match[1]!.toLowerCase() === "image/jpg" ? "image/jpeg" : match[1]!.toLowerCase();
  if (!isPaperType(declared)) throw new ValidationError({ data: [WRONG_TYPE] });
  const bytes = Buffer.from(match[2]!, "base64");
  if (bytes.length === 0) throw new ValidationError({ data: ["The file is empty"] });
  if (bytes.length > HOTEL_GUEST_DOCUMENT_MAX_BYTES) throw new ValidationError({ data: ["Choose a file of 10 MB or less"] });
  if (!SIGNATURES[declared]?.(bytes)) throw new ValidationError({ data: ["This file is not the PDF, JPG or PNG it says it is"] });
  return { contentType: declared, bytes };
}

const CIPHER = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** The sealed file: the initialisation vector, the tag, then the ciphertext. */
const SEALED_MAX_BYTES = HOTEL_GUEST_DOCUMENT_MAX_BYTES + IV_BYTES + TAG_BYTES;

function seal(bytes: Buffer, key: Buffer, documentId: string): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(CIPHER, key, iv, { authTagLength: TAG_BYTES }).setAAD(Buffer.from(documentId));
  const body = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

function unseal(sealed: Buffer, key: Buffer, documentId: string): Buffer {
  const decipher = createDecipheriv(CIPHER, key, sealed.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES }).setAAD(Buffer.from(documentId));
  decipher.setAuthTag(sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([decipher.update(sealed.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
}

const nameOf = (error: unknown): string => (error instanceof Error ? error.name : "unknown error");

/** Runs on the shop's storage; what it refuses in words of its own stays, the rest is a plain 503. */
async function onStorage<T>(doing: string, work: (storage: StorageService) => Promise<T>): Promise<T> {
  try {
    return await work(await getStorageService());
  } catch (error) {
    if (error instanceof ApiError) throw error;
    console.error(`[hotel] a guest's paper was not ${doing}: ${nameOf(error)}`);
    throw new ServiceUnavailableError("The file storage did not answer. Try again in a moment.");
  }
}

/** Seals the file and stores it at an address nobody can guess. */
export async function storePaper(documentId: string, file: PaperFile): Promise<StoredPaper> {
  const key = randomBytes(32);
  const storageKey = `${GUEST_DOCUMENTS_PREFIX}${randomBytes(32).toString("hex")}/${documentId}`;
  const sealed = seal(file.bytes, key, documentId);
  const stored = await onStorage("stored", (storage) =>
    storage.uploadPrivateFile(sealed, { fileName: documentId, contentType: "application/octet-stream", fileSize: sealed.length, customPath: storageKey, metadata: { purpose: "hotel-guest-document" } }),
  );
  if (stored.key !== storageKey) {
    await deletePaperObjects([stored.key]);
    throw new ServiceUnavailableError("The file storage kept the document somewhere else. Try again in a moment.");
  }
  return { storageKey, contentKey: key.toString("base64") };
}

/** The sealed bytes as the storage hands them: a signed link fetched here, or a stream. */
async function readSealed(storage: StorageService, storageKey: string): Promise<Buffer> {
  const download = await storage.getPrivateDownload(storageKey, { expiresInSeconds: 60, disposition: "attachment" });
  if (download.kind === "stream") return readCappedBody({ headers: new Headers(download.size ? { "content-length": String(download.size) } : {}), body: download.body as ReadableStream<Uint8Array<ArrayBuffer>> }, SEALED_MAX_BYTES);
  const response = await fetchStoredFile(download.url);
  if (response.status === 404) throw new NotFoundError("Document");
  if (!response.ok) throw new Error(`storage answered ${response.status}`);
  return readCappedBody(response, SEALED_MAX_BYTES);
}

/** The file's own bytes. */
export async function readPaper(documentId: string, stored: StoredPaper): Promise<Buffer> {
  const sealed = await onStorage("read", (storage) => readSealed(storage, stored.storageKey));
  try {
    return unseal(sealed, Buffer.from(stored.contentKey, "base64"), documentId);
  } catch (error) {
    // Not the bytes that were sealed for this paper: another object at its address, or a damaged one.
    console.error(`[hotel] a guest's paper did not open: ${nameOf(error)}`);
    throw new NotFoundError("Document");
  }
}

/** Deletes objects whose keys no row holds any more. A failure is logged only: without its content key the object is unreadable. */
export async function deletePaperObjects(storageKeys: readonly string[]): Promise<void> {
  for (const storageKey of storageKeys) {
    try {
      await (await getStorageService()).deletePrivateFile(storageKey);
    } catch (error) {
      console.error(`[hotel] a removed paper's object was not deleted: ${nameOf(error)}`);
    }
  }
}
