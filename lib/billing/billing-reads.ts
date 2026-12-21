import type { Answer as NativeAnswer } from "@/lib/api/native";
import type { Read } from "./billing-view";

/** BT port wave 8: posmic's `readOf` (lib/billing/billing-reads.ts): a call's answer as the page shows it. */
export type Answer<T> = NativeAnswer<{ data: T }>;

export function readOf<T>(answer: NativeAnswer<{ data: T }>): Read<T> {
  if (answer.response.ok && answer.data) return { ok: true, data: (answer.data as { data: T }).data };
  const body = (answer.error ?? {}) as { message?: string; code?: string };
  return { ok: false, status: answer.response.status, code: body.code ?? null, message: body.message ?? answer.response.statusText };
}
