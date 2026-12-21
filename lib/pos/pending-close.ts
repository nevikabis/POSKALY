/**
 * Drawers this device closed offline whose close the server has not taken yet.
 *
 * Until the close is in, the server still reports that drawer open. The till
 * must not show it open again (the cashier counted it and walked away) nor ask
 * the server to open the next one online, which would hand the same drawer back
 * and put the next shift's sales in it. Kept per register in localStorage, next
 * to the till's cached drawer; a drawer opened offline after it is unaffected
 * (its open waits in the outbox behind the close).
 *
 * A mark lives as long as its queued close: the server saying "no drawer open"
 * proves nothing, since right after reconnecting the drawer itself may not have
 * been sent yet.
 */

export interface PendingClose {
  sessionId: string | null;
  sessionKey: string | null;
  /** The queued close's outbox key: the mark goes once that entry has. */
  closeRequestId: string;
}

const keyOf = (registerId: string) => `pos:register-session:closing:${registerId}`;

export function readPendingCloses(registerId: string): PendingClose[] {
  try {
    const raw = window.localStorage.getItem(keyOf(registerId));
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? (parsed as PendingClose[]) : [];
  } catch {
    return [];
  }
}

function writePendingCloses(registerId: string, closes: PendingClose[]) {
  try {
    if (closes.length > 0) window.localStorage.setItem(keyOf(registerId), JSON.stringify(closes));
    else window.localStorage.removeItem(keyOf(registerId));
  } catch {
    // Storage blocked: the server's view is all there is.
  }
}

export function addPendingClose(registerId: string, close: PendingClose) {
  if ((!close.sessionId && !close.sessionKey) || !close.closeRequestId) return;
  writePendingCloses(registerId, [...readPendingCloses(registerId), close]);
}

/** Forgets the marks whose close is no longer queued (sent, or discarded from review). */
export async function prunePendingCloses(registerId: string, stillQueued: (closeRequestId: string) => Promise<boolean>): Promise<PendingClose[]> {
  const closes = readPendingCloses(registerId);
  if (closes.length === 0) return closes;
  const kept: PendingClose[] = [];
  for (const close of closes) {
    if (close.closeRequestId && (await stillQueued(close.closeRequestId).catch(() => true))) kept.push(close);
  }
  if (kept.length !== closes.length) writePendingCloses(registerId, kept);
  return kept;
}

/** Whether the server's open drawer is one this device closed offline. */
export function isPendingClose(view: { _id: string; openRequestId: string; status: string } | null, closes: PendingClose[]): boolean {
  if (!view || view.status !== "open") return false;
  return closes.some((close) => (close.sessionId !== null && close.sessionId === view._id) || (close.sessionKey !== null && close.sessionKey === view.openRequestId));
}
