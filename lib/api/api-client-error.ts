/**
 * A refused API call, as Posify's `apiClient` throws it: the status, the envelope's `code`, the field
 * `errors`, `details`, the wait (`retryAfter`) and the request's id.
 *
 * A1 (D-196): moved here, verbatim, from apps/web/lib/api/client.ts (Posify's, which re-exports it, so
 * every `import { ApiClientError } from "@/lib/api/client"` is unchanged), so that the web app and the
 * admin console throw one class and the error policy they share (./error-policy.ts) reads one.
 */
export class ApiClientError extends Error {
  status: number;
  code?: string;
  /** Field-level validation errors, when the server provides them. */
  errors?: Record<string, string[]>;
  /**
   * Structured payload attached to the error, from `ApiError.details`.
   *
   * Not every failure reduces to a sentence: a boost booking that loses a race
   * answers with the exact days that were taken, and the calendar repaints
   * those cells. Dropping this here would leave the UI with nothing to repaint
   * from but a string.
   */
  details?: Record<string, unknown>;
  retryAfter?: number;
  /** posify-cloud: the request's id in the API's logs (the envelope's `requestId`), to quote. */
  requestId?: string;

  constructor(
    message: string,
    options: {
      status: number;
      code?: string;
      errors?: Record<string, string[]>;
      details?: Record<string, unknown>;
      retryAfter?: number;
      requestId?: string;
    },
  ) {
    super(message);
    this.name = "ApiClientError";
    this.status = options.status;
    this.code = options.code;
    this.errors = options.errors;
    this.details = options.details;
    this.retryAfter = options.retryAfter;
    this.requestId = options.requestId;
  }
}
