import { POS_OFFLINE_HOURS } from "@/lib/settings/sections/pos";

/**
 * How long a register may keep selling after the server last authenticated
 * it (main-app's lib/pos/offline-session.ts).
 *
 * The service worker keeps the `/pos` document (public/sw.js), so the
 * terminal opens with no connection — which is the point, and which also
 * means a tablet that walks out of the shop still shows a working till. This
 * is the bound on that. It is NOT a security boundary: the stamp lives in
 * localStorage. The real protection is server-side — an offline sale can
 * only ever be committed by replaying it against a live session, and a
 * revoked one answers 401. What this adds is a till that stops LOOKING
 * usable. Settings → POS "Offline hours" sets the window (1–72 h, default 12).
 */
export const DEFAULT_OFFLINE_SESSION_HOURS = POS_OFFLINE_HOURS.default;
export const MIN_OFFLINE_SESSION_HOURS = POS_OFFLINE_HOURS.min;
export const MAX_OFFLINE_SESSION_HOURS = POS_OFFLINE_HOURS.max;

const OFFLINE_SESSION_WINDOW_MS = DEFAULT_OFFLINE_SESSION_HOURS * 60 * 60 * 1000;

/** The window in milliseconds for a stored hours setting; out of bounds reads as the default, never "never" or "forever". */
export function offlineSessionWindowMs(hours: unknown): number {
  const value = typeof hours === "number" ? hours : Number.NaN;
  if (!Number.isInteger(value) || value < MIN_OFFLINE_SESSION_HOURS || value > MAX_OFFLINE_SESSION_HOURS) {
    return OFFLINE_SESSION_WINDOW_MS;
  }
  return value * 60 * 60 * 1000;
}

const STAMP_KEY_PREFIX = "pos:last-authenticated";

function hasStorage(): boolean {
  return typeof window !== "undefined" && Boolean(window.localStorage);
}

function stampKey(scope: string): string {
  return `${STAMP_KEY_PREFIX}:${scope}`;
}

/**
 * Record that the server has just authenticated this register. Called on a
 * successful authenticated API response, never merely on the page rendering:
 * the service worker serves the cached document exactly as online, so "the
 * terminal loaded" proves nothing about the session. A 200 does.
 */
export function markPOSAuthenticated(scope: string): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.setItem(stampKey(scope), String(Date.now()));
  } catch {
    // Storage full or blocked: the register falls back to "never authenticated here", which locks — the safe direction.
  }
}

export interface POSOfflineSessionState {
  /** Whether the register may still be used without a connection. */
  allowed: boolean;
  /** Milliseconds left in the window, 0 once it has closed. */
  remainingMs: number;
  /** When the server last authenticated this register, if ever. */
  lastAuthenticatedAt: Date | null;
}

export function readPOSOfflineSession(scope: string, windowMs: number = OFFLINE_SESSION_WINDOW_MS): POSOfflineSessionState {
  if (!hasStorage()) return { allowed: false, remainingMs: 0, lastAuthenticatedAt: null };
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(stampKey(scope));
  } catch {
    return { allowed: false, remainingMs: 0, lastAuthenticatedAt: null };
  }
  const stamp = Number.parseInt(raw || "", 10);
  if (!Number.isFinite(stamp) || stamp <= 0) return { allowed: false, remainingMs: 0, lastAuthenticatedAt: null };
  const elapsed = Date.now() - stamp;
  // A stamp in the future means the device clock moved backwards — treat it
  // as current rather than as expired: locking a working till over a clock
  // adjustment is the worse failure.
  const remainingMs = Math.max(0, windowMs - Math.max(0, elapsed));
  return { allowed: remainingMs > 0, remainingMs, lastAuthenticatedAt: new Date(stamp) };
}

export { OFFLINE_SESSION_WINDOW_MS };
