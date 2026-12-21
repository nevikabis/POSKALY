/**
 * Keys under these prefixes are private: uploaded with `uploadPrivateFile`,
 * read through short-lived signed URLs, never listed by the media library
 * and never deletable through the media routes. Expense receipts and other
 * documents that are not public images land here (G2 adds the first; a
 * session adding another kind appends its prefix).
 */
export const PRIVATE_UPLOAD_PREFIX = "private/";

/** HRM P7: an HR file's documents (contracts, ID copies), never the media library's. */
export const EMPLOYEE_DOCUMENTS_PREFIX = `${PRIVATE_UPLOAD_PREFIX}employee-documents/`;

/** D-871 (POS-167, hotel port T4): a hotel guest's papers, sealed before they are stored. */
export const GUEST_DOCUMENTS_PREFIX = `${PRIVATE_UPLOAD_PREFIX}guest-documents/`;

export const PRIVATE_STORAGE_PREFIXES: readonly string[] = [PRIVATE_UPLOAD_PREFIX, EMPLOYEE_DOCUMENTS_PREFIX, GUEST_DOCUMENTS_PREFIX];

/**
 * Whether a key names a file the media library may show or delete: under
 * the business's path prefix, not private, and a plain path with no empty,
 * `.` or `..` segments.
 */
export function isPublicMediaKey(key: string, pathPrefix: string): boolean {
  if (!key || key.length > 1024 || !pathPrefix) return false;
  if (!key.startsWith(pathPrefix) || key.includes("\\")) return false;
  if (PRIVATE_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
    return false;
  }
  return key
    .split("/")
    .every((segment) => segment !== "" && segment !== "." && segment !== "..");
}
