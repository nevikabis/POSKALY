import { apiClient } from "@/lib/api/client";

/**
 * CG3 W4-T7: the browser's calls to the till-extra routes (`packages/contracts/src/routes/till-extra.ts`). The generated
 * client types them once `openapi:build` has run (a join step); until then this one call shape keeps the screens
 * compiling and keeps `ApiClientError` and `describeApiError` working as they do for every other call.
 */
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export async function tillExtraCall<T>(method: Method, path: string, body?: unknown, query?: Record<string, string | undefined>): Promise<T> {
  const search = query
    ? Object.entries(query)
        .filter((entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== "")
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
        .join("&")
    : "";
  const call = apiClient.request as unknown as (method: Method, path: string, body?: unknown) => Promise<{ data: T }>;
  return (await call(method, search ? `${path}?${search}` : path, body)).data;
}
