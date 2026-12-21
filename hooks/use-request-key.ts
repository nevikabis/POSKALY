"use client";

import { useMemo, useRef } from "react";
import { ApiClientError, isKeptRefusal } from "@/lib/api/client";

/**
 * The Idempotency-Key of one write a form may have to send again
 * (lib/api/idempotency.ts). The form sends the same key until the server has
 * answered it — a success, or a refusal it keeps for that key
 * (`isKeptRefusal`) — so Save pressed again after a dropped line is answered
 * with the first write instead of making a second one. A key that changed on
 * every try applied a stock adjustment twice when its first answer was lost.
 *
 * The key is made on first use, not on render, so the server render and the
 * client agree.
 */
export function useRequestKey(prefix: string) {
  const key = useRef<string | null>(null);
  return useMemo(
    () => ({
      /** The key for this try: the last try's, until that one was answered. */
      current: () => (key.current ??= `${prefix}-${crypto.randomUUID()}`),
      /** After a try: no error was a success; an error frees the key only when the server keeps that refusal. */
      settle: (error?: unknown) => {
        if (error === undefined || isKeptRefusal(error)) key.current = null;
      },
      /** The form was started again (its edits discarded): the next save is a new write. */
      reset: () => {
        key.current = null;
      },
    }),
    [prefix],
  );
}

/**
 * The key was answered for another body: the form changed after a try whose
 * answer was lost, and that try may have saved. The person should look before
 * saving again.
 */
export function mayHaveSaved(error: unknown): boolean {
  return error instanceof ApiClientError && error.code === "IDEMPOTENCY_KEY_REUSED";
}
