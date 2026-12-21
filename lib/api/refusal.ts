import { ApiClientError } from "./api-client-error";

/**
 * W0.4 (D-187): a refused answer as Posify's `ApiClientError`, for the calls that read their answer
 * themselves (a file, a stream, a PDF being printed, the generated client's `error`) rather than through
 * `apiClient`: the envelope's `message`, `code`, `errors`, `details`, `retryAfter` and `requestId` when it
 * is one, else the status; `Retry-After` and `X-Request-Id` when the body has neither.
 *
 * A1 (D-196): moved here from apps/web/lib/api/refusal.ts (which re-exports it), so the admin console
 * reads its refusals as the web does. Its imports are relative: an app's own `@/lib/api/…` (the web's
 * re-exports) must never stand in for these files.
 */

type EnvelopeFields = { message?: unknown; error?: unknown; code?: unknown; errors?: unknown; details?: unknown; retryAfter?: unknown; requestId?: unknown };

/** A refusal from a body already read (the generated client's `error`), and its response's headers. */
export function refusalOfBody(body: unknown, response: Response): ApiClientError {
  const fields = (body && typeof body === "object" ? body : null) as EnvelopeFields | null;
  const header = response.headers.get("retry-after");
  const message =
    typeof fields?.message === "string" && fields.message
      ? fields.message
      : typeof fields?.error === "string" && fields.error
        ? fields.error
        : response.statusText || "Request failed";
  return new ApiClientError(message, {
    status: response.status,
    code: typeof fields?.code === "string" ? fields.code : undefined,
    errors: fields?.errors as Record<string, string[]> | undefined,
    details: fields?.details as Record<string, unknown> | undefined,
    retryAfter: typeof fields?.retryAfter === "number" ? fields.retryAfter : header !== null && header !== "" && Number.isFinite(Number(header)) ? Number(header) : undefined,
    requestId: typeof fields?.requestId === "string" ? fields.requestId : (response.headers.get("x-request-id") ?? undefined),
  });
}

/** A refusal from a response whose body has not been read. */
export async function refusalFrom(response: Response): Promise<ApiClientError> {
  let body: unknown = null;
  try {
    body = await response.clone().json();
  } catch {
    body = null;
  }
  return refusalOfBody(body, response);
}
