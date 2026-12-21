import type { POSCartItem } from "@/lib/pos/pos-types";

/**
 * rst-t1: a table's unsent round kept in this browser (localStorage, one entry per register and tab), so a reload or a
 * crash does not lose items tapped but not yet sent or kept. Reopening the table brings them back; sending, keeping,
 * discarding or paying empties it. An entry older than 12 hours is dropped. Client only; storage errors are ignored.
 */
const PREFIX = "posify.tabRound.";
const MAX_AGE_MS = 12 * 60 * 60 * 1000;

interface StoredRound {
  savedAt: number;
  items: POSCartItem[];
}

function keyOf(registerId: string | null, tabId: string): string {
  return `${PREFIX}${registerId ?? "-"}.${tabId}`;
}

export function readRound(registerId: string | null, tabId: string, now: number = Date.now()): POSCartItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(keyOf(registerId, tabId));
    if (!raw) return [];
    const stored = JSON.parse(raw) as StoredRound;
    if (!Array.isArray(stored?.items) || !(now - Number(stored.savedAt) < MAX_AGE_MS)) {
      window.localStorage.removeItem(keyOf(registerId, tabId));
      return [];
    }
    return stored.items;
  } catch {
    return [];
  }
}

export function writeRound(registerId: string | null, tabId: string, items: readonly POSCartItem[]): void {
  if (typeof window === "undefined") return;
  try {
    if (items.length === 0) window.localStorage.removeItem(keyOf(registerId, tabId));
    else window.localStorage.setItem(keyOf(registerId, tabId), JSON.stringify({ savedAt: Date.now(), items: [...items] } satisfies StoredRound));
  } catch {
    // Storage full or blocked: the round still lives in memory.
  }
}
