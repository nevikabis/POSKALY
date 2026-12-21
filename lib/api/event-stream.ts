import type { ApiClientError } from "@/lib/api/client";

/**
 * BT port wave 8: posmic's live event stream (SSE over its event tail). Posify has no event tail
 * (lib/port-shims/events.ts drops every emit), so a screen keeps up by reading again: the stream opens at once and
 * asks for a fresh read (`onReset`) every few seconds while the page is visible. Events themselves never come.
 */

export interface LiveEvent {
  id?: string;
  type: string;
  channel?: string;
  data?: unknown;
  occurredAt?: string;
}

export interface EventStreamOptions {
  channels: readonly string[];
  onEvent: (event: LiveEvent) => void;
  onReset?: (reason: string) => void | Promise<void>;
  onRefused?: (error: { code: string; status?: number; cause?: ApiClientError }) => void;
  onOpen?: () => void;
  onDrop?: () => void;
  lastEventId?: string | null;
  signal?: AbortSignal;
  backoff?: (attempt: number) => number;
}

export interface EventStream {
  close(): void;
  lastEventId(): string | null;
  done: Promise<void>;
}

/** How often a screen reads again, ms. */
export const POLL_MS = 5000;

export function openEventStream(options: EventStreamOptions): EventStream {
  let finish: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let closed = false;
  const timer = setInterval(() => {
    if (closed) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    void options.onReset?.("poll");
  }, POLL_MS);
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    finish();
  };
  options.signal?.addEventListener("abort", close);
  queueMicrotask(() => {
    if (!closed) options.onOpen?.();
  });
  return { close, lastEventId: () => options.lastEventId ?? null, done };
}
