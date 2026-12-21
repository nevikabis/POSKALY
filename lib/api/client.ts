/**
 * Typed client-side wrapper around `fetch` for this app's API routes.
 *
 * Every route responds with the `ApiResponse` envelope from
 * `lib/api/response.ts` (`{ success, data, message }` on success,
 * `{ success: false, message | error, code?, errors? }` on failure).
 * This client unwraps the envelope and throws `ApiClientError` on any
 * HTTP or application-level failure, so call sites only handle the
 * happy path plus a single catch.
 */

import { ApiClientError } from "./api-client-error";

type QueryParams = Record<
  string,
  string | number | boolean | null | undefined
>;

// Hotel port T6 (B6): one class. lib/api/refusal.ts (the hotel calls, the generated client) throws lib/api/api-client-error.ts'
// class; a second class declared here failed every `instanceof` on those errors, so a toast showed "Validation failed: number"
// instead of the server's sentence.
export { ApiClientError };

/**
 * The sentence to show a person for a failed request.
 *
 * A `ValidationError` keeps its explanation in the field map and puts only the
 * field names in `message` — so toasting `message` showed a vendor
 * "Validation failed: preorder" when the server had actually said "ask an
 * admin to approve your account". Prefers the first field message, then the
 * message, then the caller's fallback.
 */
export function describeApiError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    // Hotel port T6 (B6): a conflict (409, "This guest is registered…") is told in its message.
    if (error.code === "CONFLICT" && error.message) return error.message;
    if (error.errors) {
      for (const messages of Object.values(error.errors)) {
        const first = Array.isArray(messages) ? messages[0] : undefined;
        if (typeof first === "string" && first.trim()) return first;
      }
    }
  }
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * The sentence for a write that did not go through, where the caller's own words say more than the browser's: a refusal
 * (any 4xx) in the server's words, as `describeApiError` reads them; no answer at all, or a server fault, in `unanswered`
 * ("Failed to fetch" tells a cashier nothing of where their items are).
 */
export function describeRefusal(error: unknown, unanswered: string): string {
  return error instanceof ApiClientError && error.status < 500 ? describeApiError(error, unanswered) : unanswered;
}

/**
 * The message of a request the server refused for coming too fast (429): the
 * wait, worded in the page's language (lib/api/rate-limit-message.ts). Null
 * for any other failure, which keeps the screen's own wording. A screen that
 * said "Something went wrong" for a refusal left the shopper retrying into it.
 */
export function refusalMessage(error: unknown): string | null {
  return error instanceof ApiClientError && error.status === 429 && error.message
    ? error.message
    : null;
}

/**
 * Whether the server answered a write with a refusal it keeps for that
 * Idempotency-Key (any 4xx but a 429 and "still in progress"): only then may
 * a form send its next try under a new key. No answer (the line dropped), a
 * 5xx, a 429 or a request still running may hide a write that went through,
 * so the retry keeps the key and is answered with that write, never a second.
 */
export function isKeptRefusal(error: unknown): boolean {
  if (!(error instanceof ApiClientError)) return false;
  if (error.status < 400 || error.status >= 500 || error.status === 429) return false;
  return error.code !== "REQUEST_IN_PROGRESS";
}

/** Serialize params, skipping undefined/null/empty-string values. */
function buildQueryString(params?: QueryParams): string {
  if (!params) return "";
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

interface RequestOptions {
  query?: QueryParams;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /**
   * Opt-in: how long the call waits for its whole answer before it gives up. The request is then aborted and the call
   * rejects with a `TimeoutError`, which is no `ApiClientError`: to a caller it is a request that got no answer (the
   * server may still have acted on it). Without it a call waits as long as the browser does, as every call did before.
   */
  timeoutMs?: number;
}

/**
 * The signal a request runs under: the caller's own, or, when the caller set a time limit, one that the caller's abort
 * and the limit both abort. `settle` ends the limit once the answer is in; `timedOut` is the limit's error once it hit.
 */
function requestSignal(options: RequestOptions): { signal: AbortSignal | undefined; settle: () => void; timedOut: () => DOMException | null } {
  const { signal, timeoutMs } = options;
  if (timeoutMs === undefined || !(timeoutMs > 0)) return { signal, settle: () => undefined, timedOut: () => null };
  const controller = new AbortController();
  let hit: DOMException | null = null;
  const forward = () => controller.abort(signal?.reason);
  if (signal?.aborted) forward();
  else signal?.addEventListener("abort", forward, { once: true });
  const timer = setTimeout(() => {
    hit = new DOMException("The request got no answer in time", "TimeoutError");
    controller.abort(hit);
  }, timeoutMs);
  return {
    signal: controller.signal,
    settle: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", forward);
    },
    timedOut: () => hit,
  };
}

interface ApiResult<T> {
  data: T;
  message?: string;
}

/** An answer's body as the routes send it (lib/api/response.ts); read loosely, since a proxy may answer in its place. */
interface ApiEnvelope {
  success?: boolean;
  data?: unknown;
  message?: string;
  error?: string;
  code?: string;
  errors?: Record<string, string[]>;
  details?: Record<string, unknown>;
  retryAfter?: number;
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  options: RequestOptions = {},
): Promise<ApiResult<T>> {
  const url = `${path}${buildQueryString(options.query)}`;
  const limit = requestSignal(options);
  const init: RequestInit = { method, signal: limit.signal };

  const headers: Record<string, string> = { ...options.headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  if (Object.keys(headers).length > 0) init.headers = headers;

  let response: Response;
  let json: ApiEnvelope | null;
  try {
    response = await fetch(url, init);
    if (response.status === 204) {
      return { data: undefined as T };
    }
    json = await response.json().catch(() => null);
    // The limit is for the whole answer: one cut off while its body was read is no answer, never an empty success.
    const late = limit.timedOut();
    if (late) throw late;
  } finally {
    limit.settle();
  }

  if (!response.ok || json?.success === false) {
    throw new ApiClientError(
      json?.message || json?.error || response.statusText || "Request failed",
      {
        status: response.status,
        code: json?.code,
        errors: json?.errors,
        details: json?.details,
        retryAfter: json?.retryAfter,
      },
    );
  }

  return { data: json?.data as T, message: json?.message };
}

export const apiClient = {
  /** Full envelope access when the caller needs the server message. */
  request,

  async get<T>(path: string, options?: RequestOptions): Promise<T> {
    return (await request<T>("GET", path, undefined, options)).data;
  },

  async post<T = unknown>(
    path: string,
    body?: unknown,
    options?: RequestOptions,
  ): Promise<T> {
    return (await request<T>("POST", path, body, options)).data;
  },

  async put<T = unknown>(
    path: string,
    body?: unknown,
    options?: RequestOptions,
  ): Promise<T> {
    return (await request<T>("PUT", path, body, options)).data;
  },

  async patch<T = unknown>(
    path: string,
    body?: unknown,
    options?: RequestOptions,
  ): Promise<T> {
    return (await request<T>("PATCH", path, body, options)).data;
  },

  async delete<T = unknown>(
    path: string,
    options?: RequestOptions,
  ): Promise<T> {
    return (await request<T>("DELETE", path, undefined, options)).data;
  },
};
