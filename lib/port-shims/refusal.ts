import { ApiClientError } from "@/lib/api/client";

/** BT port wave 5: posmic's client-side refusal (packages/ui/src/lib/api/refusal.ts), on Posify's ApiClientError. */
type EnvelopeFields = { message?: unknown; error?: unknown; code?: unknown; errors?: unknown; details?: unknown; retryAfter?: unknown; requestId?: unknown };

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
  });
}

export async function refusalFrom(response: Response): Promise<ApiClientError> {
  let body: unknown = null;
  try {
    body = await response.clone().json();
  } catch {
    body = null;
  }
  return refusalOfBody(body, response);
}
