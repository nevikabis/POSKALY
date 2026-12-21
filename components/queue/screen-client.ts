"use client";

import { refusalOfBody } from "@/lib/port-shims/refusal";
import { formatMoneyOf } from "@/components/port/ui";

/**
 * CG3 W4-T8: the displays, queue, branch QR and portal screens' one way to the API. Answers are the envelope's `data`; a
 * refusal is thrown as the app's `ApiClientError` (`describeApiError` words it, its `code` names it). A paired screen (a
 * customer display or a queue board) sends its device token as `Authorization: Device <token>`; the staff's pages and the
 * customer's pages send nothing of their own (the session cookie, the business by the page's handle).
 */

export async function call<T>(path: string, init: { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown; token?: string | null } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.token) headers.authorization = `Device ${init.token}`;
  const response = await fetch(path, {
    method: init.method ?? "GET",
    headers,
    credentials: "same-origin",
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const body = (await response.json().catch(() => null)) as { data?: T } | null;
  if (!response.ok) throw refusalOfBody(body, response);
  return (body as { data: T }).data;
}

export function query(params: Record<string, string | number | boolean | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
  const text = search.toString();
  return text ? `?${text}` : "";
}

export function newKey(prefix = "ds"): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
}

export const num = (value: string | number | null | undefined): number => (value === null || value === undefined || value === "" ? 0 : Number(value));

/** E-C-4: money as the till and the receipt write it, in the business's currency; with none known, the figure alone, never another currency's. */
export function money(value: string | number | null | undefined, currency: string | null | undefined): string {
  return formatMoneyOf(num(value), currency);
}

/** A paired screen of this browser: one per business, either a customer display or a queue board. */
// BT port: no paired display devices in Posify (the board is a signed-in browser).

export function refusalCode(error: unknown): string | null {
  return error && typeof error === "object" && "code" in error && typeof (error as { code: unknown }).code === "string" ? (error as { code: string }).code : null;
}

/** The address of this business's page (`/{handle}/…`) as a full URL, for QR codes and "copy" buttons. */
export function pageUrl(_handle: string, path: string): string {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  return `${origin}${path}`;
}
