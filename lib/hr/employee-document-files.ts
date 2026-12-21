import "server-only";

import { SIGNATURES } from "@/lib/expenses/expense-receipt-files";
import { ValidationError } from "@/lib/api/errors";
import {
  EMPLOYEE_DOCUMENT_KEY_PREFIX,
  EMPLOYEE_DOCUMENT_LINK_SECONDS,
  EMPLOYEE_DOCUMENT_MAX_SIZE_MB,
  isEmployeeDocumentKey,
  isEmployeeDocumentMimeType,
} from "@/lib/hr/employee-document-rules";
import { getStorageService, type PrivateDownload } from "@/lib/storage";

/**
 * The bytes of HR documents (P7), in private storage only: checked against
 * the type they claim (the expense receipt's signatures), stored under
 * `private/employee-documents/`, handed out through a short-lived link.
 */

export interface DocumentFile {
  bytes: Buffer;
  name: string;
  contentType: string;
}

/** The file's type, once its bytes match it; refused otherwise. */
export function checkDocumentFile(file: DocumentFile): string {
  const contentType = file.contentType.toLowerCase().split(";")[0]!.trim();
  if (!isEmployeeDocumentMimeType(contentType)) throw new ValidationError({ file: ["Use a PDF, PNG, JPG or WebP file"] });
  if (file.bytes.length === 0) throw new ValidationError({ file: ["The file is empty"] });
  if (file.bytes.length > EMPLOYEE_DOCUMENT_MAX_SIZE_MB * 1024 * 1024) {
    throw new ValidationError({ file: [`That file is larger than ${EMPLOYEE_DOCUMENT_MAX_SIZE_MB} MB`] });
  }
  if (!SIGNATURES[contentType]?.(file.bytes)) throw new ValidationError({ file: ["The file is not the kind of file its name says"] });
  return contentType;
}

/** Stores the file privately; returns its key. */
export async function storeDocumentFile(file: DocumentFile, contentType: string): Promise<string> {
  const storage = await getStorageService();
  const stored = await storage.uploadPrivateFile(file.bytes, {
    fileName: file.name,
    contentType,
    fileSize: file.bytes.length,
    customPath: EMPLOYEE_DOCUMENT_KEY_PREFIX,
    metadata: { purpose: "employee-document" },
  });
  if (!isEmployeeDocumentKey(stored.key)) {
    await storage.deletePrivateFile(stored.key).catch(() => null);
    throw new Error(`The storage kept the document at an unexpected key: ${stored.key}`);
  }
  return stored.key;
}

/** Removes a stored file; a failure is logged, never thrown (the row is the record). */
export async function deleteDocumentFile(key: string): Promise<void> {
  const storage = await getStorageService();
  await storage.deletePrivateFile(key).catch((error: unknown) => console.error("HR document: the file was not deleted", key, error));
}

/** A five-minute link (or the bytes, for a provider that streams). */
export async function documentDownload(key: string, fileName: string): Promise<PrivateDownload> {
  const storage = await getStorageService();
  return storage.getPrivateDownload(key, { disposition: "inline", filename: fileName, expiresInSeconds: EMPLOYEE_DOCUMENT_LINK_SECONDS });
}
