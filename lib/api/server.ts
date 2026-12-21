import "server-only";

import { cache } from "react";
import { headers } from "next/headers";
import { ApiClientError } from "@/lib/api/client";
import type { Answer } from "@/lib/api/native";

/**
 * BT port wave 8: posmic's server-side reader (lib/api/server.ts), as a stand-in. A ported page reads its own
 * shop's API as the person whose page it is: the request's cookies are forwarded to the same origin.
 */

export interface ReadOptions {
  query?: Record<string, unknown>;
}

async function originAndCookie(): Promise<{ origin: string; cookie: string }> {
  const incoming = await headers();
  const host = incoming.get("x-forwarded-host") ?? incoming.get("host") ?? "localhost:3000";
  const proto = incoming.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return { origin: `${proto}://${host}`, cookie: incoming.get("cookie") ?? "" };
}

function urlOf(origin: string, path: string, params?: { path?: Record<string, unknown>; query?: Record<string, unknown> }): URL {
  const filled = path.replace(/\{([^}]+)\}/g, (_, key: string) => encodeURIComponent(String(params?.path?.[key] ?? "")));
  const url = new URL(`${origin}${filled}`);
  for (const [key, value] of Object.entries(params?.query ?? {})) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) for (const item of value) url.searchParams.append(key, String(item));
    else url.searchParams.set(key, String(value));
  }
  return url;
}

export interface ServerApi {
  GET: (path: string, options?: { params?: { path?: Record<string, unknown>; query?: Record<string, unknown> } }) => Promise<Answer>;
}

export const serverApi = cache(async (): Promise<ServerApi> => {
  const { origin, cookie } = await originAndCookie();
  return {
    async GET(path, options) {
      const response = await fetch(urlOf(origin, path, options?.params), { method: "GET", headers: { cookie }, cache: "no-store" });
      const json = await response.json().catch(() => null);
      if (!response.ok || json?.success === false) return { error: json ?? { message: response.statusText }, response };
      return { data: json, response };
    },
  };
});

export interface ServerLegacy {
  get<T>(path: string, options?: ReadOptions): Promise<T>;
}

export const serverLegacy = cache(async (): Promise<ServerLegacy> => {
  const { origin, cookie } = await originAndCookie();
  return {
    async get<T>(path: string, options: ReadOptions = {}): Promise<T> {
      const response = await fetch(urlOf(origin, path, { query: options.query }), { method: "GET", headers: { cookie }, cache: "no-store" });
      const json = (await response.json().catch(() => null)) as { success?: boolean; data?: T; message?: string; code?: string } | null;
      if (!response.ok || json?.success === false) throw new ApiClientError(json?.message ?? response.statusText, { status: response.status, code: json?.code });
      return json?.data as T;
    },
  };
});
