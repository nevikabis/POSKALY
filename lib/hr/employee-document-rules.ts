import { EMPLOYEE_DOCUMENTS_PREFIX } from "@/lib/storage/private-prefixes";
import type { EmployeeDocumentKind } from "@/lib/hr/hr-values";

/**
 * An HR file's documents (docs/HRM_PLAN.md P7): what one may be and where the
 * browser opens it. Client-safe: the Documents tab builds its picker and its
 * links from it.
 *
 * A contract, a copy of an ID, a certificate: kept in private storage under
 * their own prefix, never in the media library, opened only through the
 * file's own route, which looks the document up by whose file it is on.
 */

export const EMPLOYEE_DOCUMENT_KEY_PREFIX = EMPLOYEE_DOCUMENTS_PREFIX;

export const EMPLOYEE_DOCUMENT_MIME_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp"] as const;

export const EMPLOYEE_DOCUMENT_ACCEPT = EMPLOYEE_DOCUMENT_MIME_TYPES.join(",");

export const EMPLOYEE_DOCUMENT_MAX_SIZE_MB = 10;

/** Documents one file keeps at most. */
export const EMPLOYEE_DOCUMENT_LIMIT = 20;

/** Seconds a signed download link lives (P7: five minutes). */
export const EMPLOYEE_DOCUMENT_LINK_SECONDS = 300;

const SAFE_KEY_SEGMENT = /^[a-zA-Z0-9._-]+$/;

/** A private-storage key minted by the document upload: no "." or ".." segment can climb out of the prefix. */
export function isEmployeeDocumentKey(value: unknown): value is string {
  if (typeof value !== "string" || !value.startsWith(EMPLOYEE_DOCUMENT_KEY_PREFIX) || value.length > 512) return false;
  return value.split("/").every((segment) => SAFE_KEY_SEGMENT.test(segment) && segment !== "." && segment !== "..");
}

export function isEmployeeDocumentMimeType(value: unknown): boolean {
  return typeof value === "string" && (EMPLOYEE_DOCUMENT_MIME_TYPES as readonly string[]).includes(value.toLowerCase());
}

/** The list and upload route of an HR file's documents. */
export function employeeDocumentsUrl(employeeId: string): string {
  return `/api/hr/employees/${encodeURIComponent(employeeId)}/documents`;
}

/** One document: "Open" goes here, and the route checks who is asking before it hands the file over. */
export function employeeDocumentUrl(employeeId: string, documentId: string): string {
  return `${employeeDocumentsUrl(employeeId)}/${encodeURIComponent(documentId)}`;
}

/** What the Documents tab shows of each document. */
export interface EmployeeDocumentView {
  id: string;
  kind: EmployeeDocumentKind;
  title: string;
  fileName: string;
  contentType: string;
  size: number;
  expiresOn: string | null;
  uploadedBy: string | null;
  createdAt: string;
}
