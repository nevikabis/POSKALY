import "server-only";
import { ApiClientError } from "@/lib/api/client";
import { refusalOfBody } from "@/lib/api/refusal";

/**
 * W1.7 (D-210): what the catalogue pages' loaders (lib/catalog/catalog-page-data.ts,
 * lib/products/product-page-data.ts) share when they read the API from the server.
 */

/** A record id as Posify writes them (24 hex); anything else in a URL is no record of the business. */
const RECORD_ID = /^[0-9a-f]{24}$/i;

/**
 * Whether a URL's `[id]` can name a record. The copied routes answer 404 for anything else too; the
 * loader never sends it, so an id such as `..` cannot reach another route through the path.
 */
export function isRecordId(id: string): boolean {
  return RECORD_ID.test(id);
}

/** A native read's `data`, or its refusal as Posify's `ApiClientError` (the browser's `native()`, for the server). */
export async function nativeData<T>(call: Promise<{ data?: { data: T }; error?: unknown; response: Response }>): Promise<T> {
  const { data, error, response } = await call;
  if (response.ok && data) return data.data;
  throw refusalOfBody(error, response);
}

/** Null for a 404 (Posify's loaders caught `NotFoundError`); any other refusal is thrown on. */
export function unlessNotFound(error: unknown): null {
  if (error instanceof ApiClientError && error.status === 404) return null;
  throw error;
}
