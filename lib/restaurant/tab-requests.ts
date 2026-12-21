import "server-only";

import { eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { rstTabRequests, type RstTabRequestKind } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import { ConflictError, ValidationError } from "@/lib/api/errors";

/**
 * The replay store of tab writes (W7.T3, decisions F3, needs-server round-send-key): a till that
 * retries a tab write after a lost answer, or replays it from its outbox, sends the same
 * `clientRequestId`, and the server answers the first answer with 200 and does nothing twice (a send
 * replayed prints no ticket again). The first answer is written in the write's own transaction, so a
 * write and its key commit together or not at all; a row is never updated. Opening a tab keeps its
 * own key on its draft (`open:<key>`); paying one replays by its sale's key.
 *
 * A key names one write: the same key for another kind of write or another tab is refused (409).
 */

export type TabRequestKind = RstTabRequestKind;

const KEY = /^[A-Za-z0-9_-]{8,64}$/;

/** The write's key, if it carries one; a malformed one is refused. */
export function tabRequestKeyOf(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  const key = typeof value === "string" ? value.trim() : "";
  if (!KEY.test(key)) throw new ValidationError({ clientRequestId: ["The request key is malformed"] });
  return key;
}

/** The instants of a tab, its lines and its tickets, which the stored JSON keeps as text. */
const INSTANTS = new Set(["openedAt", "updatedAt", "firedAt", "preparingAt", "readyAt", "servedAt"]);

function revive(value: unknown, key?: string): unknown {
  if (Array.isArray(value)) return value.map((item) => revive(item));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, revive(inner, name)]));
  if (key && INSTANTS.has(key) && typeof value === "string") return new Date(value);
  return value;
}

/**
 * The first answer to this key, or null when it is new; refused when the key named another write. A stored answer is
 * given only to who may write to the tab now: `authorise` (the tab's branch, the writer's register, the tab's owner)
 * runs before it, so a known key never reads another branch's or another till's tab.
 */
export async function replayTabRequest<T>(key: string | null, kind: TabRequestKind, tabId: string, authorise: () => Promise<unknown>): Promise<T | null> {
  if (!key) return null;
  const [row] = await db.select().from(rstTabRequests).where(eq(rstTabRequests.clientRequestId, key)).limit(1);
  if (!row) return null;
  await authorise();
  if (row.kind !== kind || row.draftId !== tabId) throw new ConflictError("This request key was used for another tab write", { kind: row.kind, tabId: row.draftId });
  return revive(row.response) as T;
}

/** Keeps the write's first answer under its key, inside the write's transaction. */
export async function recordTabRequest(
  tx: Tx,
  key: string | null,
  entry: { kind: TabRequestKind; tabId: string; registerId: string | null; answer: unknown; status?: number },
): Promise<void> {
  if (!key) return;
  await tx.insert(rstTabRequests).values({
    clientRequestId: key,
    kind: entry.kind,
    draftId: entry.tabId,
    registerId: entry.registerId,
    status: entry.status ?? 200,
    response: JSON.parse(JSON.stringify(entry.answer)) as Record<string, unknown>,
  });
}

/**
 * Runs a tab write once per key: a key already answered gives its first answer; the same key sent
 * twice at once is answered by whichever committed first (the loser of the claim replays it). Either answer is given
 * only once `authorise` lets the writer at the tab (`replayTabRequest`).
 */
export async function onceByKey<T>(key: string | null, kind: TabRequestKind, tabId: string, authorise: () => Promise<unknown>, write: () => Promise<T>): Promise<T> {
  const first = await replayTabRequest<T>(key, kind, tabId, authorise);
  if (first !== null) return first;
  try {
    return await write();
  } catch (error) {
    // The same key raced in: its twin committed first (the key clashed, or the tab moved on under it), so its answer is this one too.
    if (key) {
      const again = await replayTabRequest<T>(key, kind, tabId, authorise).catch(() => null);
      if (again !== null) return again;
    }
    throw error;
  }
}
