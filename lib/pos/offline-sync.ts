import {
  listAllQueued,
  readQueued,
  removeQueued,
  updateQueued,
  type OutboxEntry,
  type OutboxKind,
} from "@/lib/pos/offline-db";

/**
 * Draining the offline outbox (main-app's lib/pos/offline-sync.ts, extended
 * to every kind of D-E13).
 *
 * Replay is safe because every entry carries its own idempotency key, which
 * each route treats as such: a sale's `clientRequestId`, a session's open
 * key, a cash event's and a close's `requestId`, a customer's
 * `clientRequestId`. Re-sending a write the server already committed returns
 * that result rather than a second one, so the only real question is what to
 * do when the server says no.
 *
 * That question has a hard constraint: by the time a queued sale is replayed
 * the goods have left the shop and the money is in the drawer. Nothing here
 * may silently drop an entry, and nothing may retry forever one the server
 * will never accept. So refusals are split in two — retry what is transient,
 * raise what is not — and a raised entry stays until a human deals with it.
 *
 * One drain per register, oldest first, so a session opened offline is
 * replayed before the sales taken in it and before its close.
 */

export type SyncOutcome =
  /** The write exists on the server. Safe to forget locally. */
  | { kind: "committed"; number?: string }
  /**
   * Transient: offline again, server error, rate limited. Try later. `halt`
   * means the next write would meet the same answer — the network is gone,
   * or the server asked for time — so the drain stops. A 5xx does not halt:
   * it can be one write's problem, and stopping there would let one entry
   * hold up the rest, which is exactly what a 403 used to do.
   */
  | { kind: "retry"; reason: string; halt?: "offline" | "throttled" }
  /** The session is no longer valid. Stop draining; retrying cannot help. */
  | { kind: "unauthenticated" }
  /** The server refused on the merits. A human has to decide. */
  | { kind: "needs_review"; reason: string };

/**
 * What a replay response means, as a pure decision. Every invariant of the
 * memory holds: a 2xx without `success: true` is a retry (never "committed",
 * never dropped); only a 401 is the session (a 403 is a verdict on THIS
 * write and goes to review); 429 and 5xx are the server asking for time; any
 * other 4xx is a refusal that goes to review and is never dropped.
 */
export function classifySyncResponse(
  status: number,
  body: { success?: boolean; message?: string; data?: { number?: string } } | null,
): SyncOutcome {
  if (status >= 200 && status < 300 && body?.success) {
    return { kind: "committed", number: body.data?.number };
  }
  if (status === 401) return { kind: "unauthenticated" };
  if (status === 429) return { kind: "retry", reason: body?.message || `Server returned ${status}`, halt: "throttled" };
  if (status >= 500) return { kind: "retry", reason: body?.message || `Server returned ${status}` };
  if (status >= 400) return { kind: "needs_review", reason: body?.message || `Server rejected the request (${status})` };
  // A 2xx that is not an answer: a proxy page, a half-written body. Try again.
  return { kind: "retry", reason: `Unexpected response (${status})` };
}

/** Where each kind replays to. */
export function outboxRoute(entry: OutboxEntry): { url: string; body: Record<string, unknown> } {
  switch (entry.kind) {
    case "sale":
      return { url: "/api/pos/sales", body: entry.payload };
    case "session_open":
      return { url: "/api/pos/registers/session", body: entry.payload };
    case "session_event":
      return { url: `/api/pos/registers/session/${encodeURIComponent(entry.sessionRef)}/cash`, body: entry.payload };
    case "session_close":
      return { url: `/api/pos/registers/session/${encodeURIComponent(entry.sessionRef)}/close`, body: entry.payload };
    case "clock_event":
      // HRM P11: a time clock event, replayed with `offline: true`; the server takes it unconfirmed.
      return { url: "/api/hr/clock", body: entry.payload };
    case "customer_create":
      return { url: "/api/customers/counter", body: entry.payload };
  }
}

export interface SyncSummary {
  committed: number;
  pending: number;
  needsReview: number;
  /** Set when the drain stopped early because the session expired. */
  stoppedUnauthenticated?: boolean;
  /** Set when the drain stopped early: the rest of the queue is untouched and pending. */
  halted?: "offline" | "throttled";
  /** Server numbers of what committed, by client key (the review list and the receipts). */
  numbers: Record<string, string>;
}

async function replay(entry: OutboxEntry): Promise<SyncOutcome> {
  const { url, body } = outboxRoute(entry);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await response.json().catch(() => null);
    return classifySyncResponse(response.status, json);
  } catch (error) {
    // A thrown fetch is the network, not a verdict on the write.
    return { kind: "retry", reason: error instanceof Error ? error.message : "Network unavailable", halt: "offline" };
  }
}

/** The order of kinds that share one timestamp: an open before its sales, a close after. */
const KIND_ORDER: Record<OutboxKind, number> = { session_open: 0, customer_create: 1, sale: 2, session_event: 3, session_close: 4, clock_event: 5 };

/**
 * A drawer's open or close that is not in yet (waiting for a retry, under
 * review, or held) holds every later write of its register (RV-REL-A #1,
 * RV-REL-B H1/M2): sales sent past an open that got a 5xx or a refusal land in
 * no drawer (the server finds no session by their key), and that drawer's
 * close then books their takings again as "cash over"; the next drawer's open
 * sent past a held close finds this drawer still open on the server, so its
 * sales and its own close land nowhere.
 */
function holdsLaterWrites(entry: OutboxEntry): boolean {
  return entry.kind === "session_open" || entry.kind === "session_close";
}

/**
 * Replay every queued write, register by register, oldest first within a
 * register. Sequential on purpose: these are stock-moving writes against the
 * same few products, and a shift's backlog fired at once turns "two units
 * short" into a pile of partial failures.
 */
export async function syncOutbox(): Promise<SyncSummary> {
  const queued = await listAllQueued();
  const summary: SyncSummary = { committed: 0, pending: 0, needsReview: 0, numbers: {} };
  const byScope = new Map<string, OutboxEntry[]>();
  for (const entry of queued) {
    const list = byScope.get(entry.scope) ?? [];
    list.push(entry);
    byScope.set(entry.scope, list);
  }

  for (const entries of byScope.values()) {
    entries.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
    // Whether a write queued before this one is still on the device (under review, or not sent).
    let unresolvedBefore = false;
    for (const [index, entry] of entries.entries()) {
      if (entry.status === "needs_review") {
        summary.needsReview += 1;
        unresolvedBefore = true;
        if (holdsLaterWrites(entry)) {
          tallyRest(entries, index, summary);
          break;
        }
        continue;
      }
      // A drawer closed offline is counted against the sales rung up before it: it waits
      // until every earlier write of this register is in, or its Z would miss them (Q1),
      // and whatever came after it (the next drawer) waits for it.
      if (entry.kind === "session_close" && unresolvedBefore) {
        summary.pending += 1;
        tallyRest(entries, index, summary);
        break;
      }
      const outcome = await replay(entry);
      if (outcome.kind === "committed") {
        await removeQueued(entry.clientRequestId);
        summary.committed += 1;
        if (outcome.number) summary.numbers[entry.clientRequestId] = outcome.number;
        continue;
      }
      if (outcome.kind === "unauthenticated") {
        summary.pending += 1;
        tallyRest(entries, index, summary);
        summary.stoppedUnauthenticated = true;
        return summary;
      }
      if (outcome.kind === "needs_review") {
        await updateQueued({ ...entry, status: "needs_review", attempts: entry.attempts + 1, lastError: outcome.reason } as OutboxEntry);
        summary.needsReview += 1;
        unresolvedBefore = true;
        // A drawer that could not open or close: what came after it waits for the review.
        if (holdsLaterWrites(entry)) {
          tallyRest(entries, index, summary);
          break;
        }
        continue;
      }
      await updateQueued({ ...entry, status: "pending", attempts: entry.attempts + 1, lastError: outcome.reason } as OutboxEntry);
      summary.pending += 1;
      unresolvedBefore = true;
      if (outcome.halt) {
        tallyRest(entries, index, summary);
        summary.halted = outcome.halt;
        return summary;
      }
      if (holdsLaterWrites(entry)) {
        tallyRest(entries, index, summary);
        break;
      }
    }
  }
  return summary;
}

/** Tallies the entries after `index` as they stand, when the drain stops. */
function tallyRest(entries: OutboxEntry[], index: number, summary: SyncSummary) {
  for (const later of entries.slice(index + 1)) {
    if (later.status === "needs_review") summary.needsReview += 1;
    else summary.pending += 1;
  }
}

/**
 * Put a reviewed entry back in line to be sent, after the cause has been
 * fixed. The attempt count and the last refusal are kept.
 */
export async function requeue(clientRequestId: string): Promise<boolean> {
  const entry = await readQueued(clientRequestId);
  if (!entry) return false;
  await updateQueued({ ...entry, status: "pending" } as OutboxEntry);
  return true;
}
