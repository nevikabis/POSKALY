import { createHash } from "node:crypto";
import { and, eq, lt } from "drizzle-orm";
import { NextRequest } from "next/server";
import { ApiError, ValidationError } from "@/lib/api/errors";
import { db } from "@/lib/pg/client";
import { idempotencyRecords } from "@/lib/pg/schema/identity";

/**
 * Replay protection for writes a client may send twice, in the
 * `idempotency_records` table.
 *
 * Why: completing a sale writes the sale and moves stock in one request. When
 * its answer is lost on the way back, the till's retry would make a second
 * sale. With an `Idempotency-Key` header (a UUID the client keeps until it has
 * an answer), the retry gets the first answer.
 *
 * The rules, per `(scope, key)`:
 * - The first request inserts the record `in_progress` and runs. The unique
 *   index is what makes a second, concurrent request lose that insert.
 * - The same key with another route, another record (the route's params: the
 *   `[id]` of a void, a reversal) or another body is refused, 422
 *   IDEMPOTENCY_KEY_REUSED, whatever state the first is in.
 * - While the first still runs, a repeat is refused, 409 REQUEST_IN_PROGRESS
 *   (with Retry-After): the client waits and asks again.
 * - Once it answered, a repeat gets that answer, byte for byte.
 * - A request that failed frees its key: a refusal wrote nothing, so the same
 *   key may be sent again (with the form corrected, say). The route itself
 *   must keep a write that failed after its side effect from happening twice
 *   (stamp the record with the key and answer the retry with it).
 * - A request still `in_progress` after `STALE_AFTER_MS` died with its
 *   process; the next repeat takes the key over and runs.
 * - A key answers for a day (`RECORD_LIFETIME_MS`); after that it is free
 *   again, as when MongoDB's TTL index removed the record. The daily clean-up
 *   (lib/cron/housekeeping.ts) deletes the old rows; a claim that meets one
 *   first deletes it itself.
 */

export const IDEMPOTENCY_KEY_HEADER = "idempotency-key";

/**
 * Longer than any request may run, so a request still running is never taken
 * over — only one that died.
 */
const STALE_AFTER_MS = 10 * 60_000;

/** How long a key answers retries: the model's TTL was a day. */
export const RECORD_LIFETIME_MS = 24 * 60 * 60_000;

/** models/idempotency-record.model.ts `IDEMPOTENCY_STATUS`. */
const IN_PROGRESS = "in_progress";
const DONE = "done";

const IN_PROGRESS_RETRY_SECONDS = 2;

const KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,200}$/;

export interface IdempotencyOptions {
  /** Names the route the key belongs to (`sales.create`): a key reused elsewhere is refused. */
  routeId: string;
  /**
   * Whether a request without the header runs as usual (the default) or is
   * refused with 400: a route whose every caller must send a key says so.
   */
  required?: boolean;
}

export interface StoredResponse {
  status: number;
  body: string;
  headers: Record<string, string>;
}

function keyReused(): ApiError {
  return new ApiError(
    "This Idempotency-Key was already used for a different request. Send a new key.",
    422,
    "IDEMPOTENCY_KEY_REUSED",
  );
}

function inProgress(): ApiError {
  const error = new ApiError(
    "This request is still being processed. Try again in a moment.",
    409,
    "REQUEST_IN_PROGRESS",
  );
  error.headers = { "Retry-After": String(IN_PROGRESS_RETRY_SECONDS) };
  return error;
}

type Claim =
  | { kind: "run"; id: string; lockedAt: Date }
  | { kind: "replay"; response: StoredResponse };

async function claim(request: {
  scope: string;
  key: string;
  routeId: string;
  requestHash: string;
}): Promise<Claim> {
  // Twice at most: the record can expire, or be released by the request that
  // held it, between a refused insert and the read of what refused it.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const lockedAt = new Date();
    // The unique (scope, key) index refuses the second request's insert.
    const [created] = await db
      .insert(idempotencyRecords)
      .values({ ...request, status: IN_PROGRESS, lockedAt })
      .onConflictDoNothing({ target: [idempotencyRecords.scope, idempotencyRecords.key] })
      .returning({ _id: idempotencyRecords._id });
    if (created) return { kind: "run", id: created._id, lockedAt };

    const [existing] = await db
      .select()
      .from(idempotencyRecords)
      .where(and(eq(idempotencyRecords.scope, request.scope), eq(idempotencyRecords.key, request.key)))
      .limit(1);
    if (!existing) continue;
    // Past its day the key is free again: MongoDB's TTL index removed such a
    // record within a minute, the daily clean-up only once a day.
    const expiredBefore = new Date(Date.now() - RECORD_LIFETIME_MS);
    if (existing.createdAt < expiredBefore) {
      await db
        .delete(idempotencyRecords)
        .where(and(eq(idempotencyRecords._id, existing._id), lt(idempotencyRecords.createdAt, expiredBefore)));
      continue;
    }
    if (existing.routeId !== request.routeId || existing.requestHash !== request.requestHash) {
      throw keyReused();
    }
    if (existing.status === DONE) {
      return {
        kind: "replay",
        response: {
          status: existing.responseStatus ?? 200,
          body: existing.responseBody ?? "",
          headers: existing.responseHeaders ?? {},
        },
      };
    }
    if (Date.now() - existing.lockedAt.getTime() < STALE_AFTER_MS) {
      throw inProgress();
    }
    // Its request died: take the key over, unless another repeat just did.
    const takenAt = new Date();
    const [taken] = await db
      .update(idempotencyRecords)
      .set({ lockedAt: takenAt })
      .where(
        and(
          eq(idempotencyRecords._id, existing._id),
          eq(idempotencyRecords.status, IN_PROGRESS),
          eq(idempotencyRecords.lockedAt, existing.lockedAt),
        ),
      )
      .returning({ _id: idempotencyRecords._id });
    if (!taken) throw inProgress();
    return { kind: "run", id: existing._id, lockedAt: takenAt };
  }
  throw inProgress();
}

/**
 * The store itself: runs `execute` once per `(scope, key)` and remembers its
 * answer. Routes use it through `withApi({ idempotency })`; a service with
 * its own transport (a cron, a queue) may call it directly.
 */
export const idempotencyStore = {
  async run(
    request: { scope: string; key: string; routeId: string; requestHash: string },
    execute: () => Promise<StoredResponse>,
  ): Promise<StoredResponse> {
    const claimed = await claim(request);
    if (claimed.kind === "replay") return claimed.response;

    // Only this request's own claim is touched below: one taken over after it
    // was given up for dead is no longer this request's to settle.
    const mine = and(
      eq(idempotencyRecords._id, claimed.id),
      eq(idempotencyRecords.lockedAt, claimed.lockedAt),
    );

    let response: StoredResponse;
    try {
      response = await execute();
    } catch (error) {
      await db
        .delete(idempotencyRecords)
        .where(and(mine, eq(idempotencyRecords.status, IN_PROGRESS)))
        .catch((cleanupError) =>
          console.error("[api] Failed to release an idempotency key:", cleanupError),
        );
      throw error;
    }

    // The work is done; failing to remember its answer must not turn it into
    // an error. A retry then waits out the stale window and runs again, and
    // the route answers it with what the first run made.
    await db
      .update(idempotencyRecords)
      .set({
        status: DONE,
        responseStatus: response.status,
        responseBody: response.body,
        responseHeaders: response.headers,
      })
      .where(mine)
      .catch((saveError) =>
        console.error("[api] Failed to keep an idempotent answer:", saveError),
      );
    return response;
  },
};

/**
 * Reads the body once: its sha256, so the same key with another body is
 * refused, and a new request over the same bytes for the handler.
 *
 * Hashing a clone and handing the handler the request it was taken from does
 * not hold. On Node's fetch a clone that is garbage-collected cancels the body
 * of the request it came from; a collection during the claim (a database round
 * trip) left the handler a body it could not read, a 400 "Invalid JSON in
 * request body" that the key then kept and replayed to every retry with that
 * key (a purchase, a stock move, a money document). The copy shares no stream.
 */
async function readBodyOnce(
  request: NextRequest,
  params: Readonly<Record<string, unknown>>,
): Promise<{ hash: string; request: NextRequest }> {
  const bytes = request.body ? new Uint8Array(await request.arrayBuffer()) : null;
  const hash = createHash("sha256").update(bytes ?? new Uint8Array(0));
  // The record the route acts on is in its params, not its body: without them
  // a void of expense A and one of expense B with the same reason hashed alike,
  // and the key kept for A answered B with A's result (RV-REL-E; main-app's
  // pipeline hashed the params too). A route without params keeps the body's
  // hash alone.
  const entries = Object.entries(params).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (entries.length > 0) hash.update("\u0000").update(JSON.stringify(entries));
  return {
    hash: hash.digest("hex"),
    request: new NextRequest(request.url, { method: request.method, headers: request.headers, body: bytes }),
  };
}

/** The headers a replay carries: the answer's content type and cache policy. */
const REPLAYED_HEADERS = ["content-type", "cache-control", "location"];

async function storeResponse(response: Response): Promise<StoredResponse> {
  const headers: Record<string, string> = {};
  for (const name of REPLAYED_HEADERS) {
    const value = response.headers.get(name);
    if (value) headers[name] = value;
  }
  return { status: response.status, body: await response.text(), headers };
}

/**
 * `withApi`'s idempotency step. Without an `Idempotency-Key` header the
 * handler runs as usual (unless `required`); with one, the answer is kept
 * under the signed-in user's scope and a retry gets it back. An answer that
 * failed (status 500 and up) is not kept: the key is released for a retry.
 * With a key, `execute` gets the request to read: a copy of the body this step
 * read to hash it. `params` are the route's awaited params: part of what the
 * key stands for.
 */
export async function runIdempotent(
  request: NextRequest,
  userId: string,
  options: IdempotencyOptions,
  execute: (request: NextRequest) => Promise<Response>,
  params: Readonly<Record<string, unknown>> = {},
): Promise<Response> {
  const key = request.headers.get(IDEMPOTENCY_KEY_HEADER)?.trim() ?? "";
  if (!key) {
    if (options.required) {
      throw new ValidationError({ [IDEMPOTENCY_KEY_HEADER]: ["An Idempotency-Key header is required"] });
    }
    return execute(request);
  }
  if (!KEY_PATTERN.test(key)) {
    throw new ValidationError({
      [IDEMPOTENCY_KEY_HEADER]: ["Idempotency-Key must be 8-200 characters of letters, digits, `-`, `_`, `.` or `:`"],
    });
  }

  const body = await readBodyOnce(request, params);
  const stored = await idempotencyStore.run(
    {
      scope: `user:${userId}`,
      key,
      routeId: options.routeId,
      requestHash: body.hash,
    },
    async () => {
      const response = await execute(body.request);
      if (response.status >= 500) {
        // Not an answer worth replaying: release the key by failing the claim.
        throw new ReplayRefused(await storeResponse(response));
      }
      return storeResponse(response);
    },
  ).catch((error) => {
    if (error instanceof ReplayRefused) return error.response;
    throw error;
  });

  return new Response(stored.body, {
    status: stored.status,
    headers: { ...stored.headers, "idempotency-replayed": "true" },
  });
}

/** Carries a failed answer out of the store's `execute` without keeping it. */
class ReplayRefused extends Error {
  constructor(readonly response: StoredResponse) {
    super("idempotency: answer not kept");
  }
}
