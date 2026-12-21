/**
 * BT port wave 2: posmic's `apiFetch` (tenant path, device token, impersonation and runtime signals). Posify has one
 * shop and a cookie session, so it is the browser's fetch with the session's cookie.
 */
export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return fetch(input, { credentials: "same-origin", ...init });
}
