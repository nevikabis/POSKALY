import { ApiClientError } from "./api-client-error";

/**
 * What a failed read means for the person looking at it (the error state, `EmptyState failure`):
 * - `offline`: no answer came (the line dropped, the server was off): what was thrown is not an `ApiClientError`.
 * - `server`: the server answered 500 or more with no message of its own. An answer the API wrote through its envelope carries a
 *   `code` (its INTERNAL_ERROR sentence is already plain); one without a code is the status line of a proxy or a crashed route
 *   ("Internal Server Error", "Bad Gateway"), which is not for staff.
 * - `message`: anything else; the server's message, if it has one, is shown as it is.
 */
export type FailureKind = "offline" | "server" | "message";

export function failureKindOf(error: unknown): FailureKind {
  if (!(error instanceof ApiClientError)) return "offline";
  return error.status >= 500 && !error.code ? "server" : "message";
}
