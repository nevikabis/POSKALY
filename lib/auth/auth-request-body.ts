/**
 * The fields of a request to /api/auth, read the way Better Auth's router
 * (better-call `getBody`) reads them. It reads the request it is given: hand
 * it a copy (`BufferedAuthRequest.copy()`), never the request Better Auth
 * will get.
 *
 * The lockout and the password policy check the body before Better Auth sees
 * it, so they must see what Better Auth will see. Reading only JSON let a
 * form-encoded sign-in (which `/sign-in/email` and `/sign-up/email` accept)
 * walk past both: a locked account signed in, a wrong password went
 * uncounted, a weak password was accepted.
 *
 * Null when the body is not one Better Auth turns into fields — it then
 * refuses the request itself.
 */

import { readCappedBody } from "@/lib/api/read-capped-body";

const JSON_CONTENT_TYPE = /^application\/([a-z0-9.+-]*\+)?json/i;

export async function readAuthRequestBody(
  request: Request,
): Promise<Record<string, unknown> | null> {
  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  if (!request.body) return null;

  try {
    if (JSON_CONTENT_TYPE.test(contentType)) {
      // `Request.json()` decodes as UTF-8 and drops a leading BOM, as Better
      // Auth's own read does.
      const body: unknown = await request.json();
      return body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;
    }
    if (
      contentType.includes("application/x-www-form-urlencoded") ||
      contentType.includes("multipart/form-data")
    ) {
      const form = await request.formData();
      const fields: Record<string, unknown> = {};
      form.forEach((value, key) => {
        fields[key] = value;
      });
      return fields;
    }
  } catch {
    // Unreadable: Better Auth answers it with its own 400.
    return null;
  }
  return null;
}

/** The most a request to /api/auth carries: a sign-in, a reset, a code. */
export const AUTH_BODY_LIMIT_BYTES = 64 * 1024;

/** The body of a request to /api/auth, held in memory. */
export interface BufferedAuthRequest {
  /** A new request over the same bytes: one per reader, Better Auth included. */
  copy(): Request;
}

/**
 * Reads the body once, for everything the catch-all route does with it: the
 * policy and the lockout each read their own copy, and Better Auth gets one
 * nobody has touched.
 *
 * Reading a clone and handing on the request it came from does not hold. On
 * Node's fetch, when a clone is garbage-collected its finalizer cancels the
 * body of the request it was taken from, so a collection between our read and
 * Better Auth's left the request "unusable": Better Auth's own
 * `request.clone()` threw and the sign-in answered 500. It hit the first
 * sign-in after a start (Q1: 1 start in 5; with the database 85 ms away, every
 * start; M3 saw it once). Copies built from the bytes share no stream. A body
 * over AUTH_BODY_LIMIT_BYTES throws `BodyTooLargeError` before it fills memory.
 */
export async function bufferAuthRequest(request: Request): Promise<BufferedAuthRequest> {
  const bytes = request.body ? await readCappedBody(request, AUTH_BODY_LIMIT_BYTES) : null;
  return {
    copy: () =>
      new Request(request.url, {
        method: request.method,
        headers: request.headers,
        body: bytes ? new Uint8Array(bytes) : null,
      }),
  };
}
