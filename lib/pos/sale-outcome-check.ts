/**
 * Gift Cards R1 (G1): the till's decisions when a sale's POST gave no answer
 * and the sale cannot be queued (an online-only tender such as a gift card or
 * points, a gift card line, or no room in the outbox). The server may have
 * committed it, so the till asks GET /api/pos/sales/by-request/[key] instead
 * of guessing. Pure, so the rules are tested without a till
 * (tests/pos-sale-outcome-check.test.ts).
 *
 * - The sale is there: the till finishes it like any answered sale.
 * - The server says the key is unknown: the sale was NOT taken. Believed only
 *   once `SALE_SETTLE_MS` have passed since the POST was sent, so a POST the
 *   server is still working on is not reported as "not taken" too early.
 * - No usable answer within `SALE_CHECK_BUDGET_MS`: the till cannot tell, says
 *   so, and keeps the cart and the request key (a resubmit then replays the
 *   sale if it did commit, and lib/sales/create-sale.ts refuses one paid
 *   differently).
 */

/** How long the till waits for the POST itself (components/pos/pos-terminal.tsx). */
export const SALE_REQUEST_TIMEOUT_MS = 30_000;

/** The wait before each check after the first, which is immediate (backoff, about 30 s in all). */
export const SALE_CHECK_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000] as const;

/** How long the till keeps asking a server it cannot reach. */
export const SALE_CHECK_BUDGET_MS = 30_000;

/** "Not found" is the truth only this long after the POST was sent: the request timeout plus a margin for a sale still being written. */
export const SALE_SETTLE_MS = SALE_REQUEST_TIMEOUT_MS + 15_000;

/** One answer from the check endpoint, as the till reads it. */
export type SaleCheckAnswer<T> =
  | { kind: "found"; sale: T }
  /** The server holds no sale with this key. */
  | { kind: "missing" }
  /** No answer, or one that says nothing (5xx, 429, a proxy's page): ask again. */
  | { kind: "unreachable" }
  /** An answer asking again will not change (signed out, no access): stop. */
  | { kind: "refused" };

export type SaleCheckStep<T> =
  | { kind: "found"; sale: T }
  | { kind: "not_taken" }
  | { kind: "unknown" }
  | { kind: "wait"; ms: number };

/**
 * Reads the check endpoint's reply. Only a well-formed `{ success: true,
 * data: { found: false } }` means "not found": a bare 404 may come from the
 * router or a proxy and says nothing about the sale.
 */
export function readSaleCheckResponse<T>(status: number | null, json: unknown): SaleCheckAnswer<T> {
  if (status === null) return { kind: "unreachable" };
  const body = json && typeof json === "object" ? (json as { success?: unknown; data?: unknown }) : null;
  if (status >= 200 && status < 300 && body?.success === true && body.data && typeof body.data === "object") {
    const data = body.data as { found?: unknown };
    if (data.found === true) return { kind: "found", sale: body.data as T };
    if (data.found === false) return { kind: "missing" };
    return { kind: "unreachable" };
  }
  if (status === 401 || status === 403) return { kind: "refused" };
  return { kind: "unreachable" };
}

/**
 * What the till does after one check. `attempt` counts the checks made so
 * far (1 after the first), `sentAt` is when the POST went out and `startedAt`
 * when this round of checks began (a "Check again" starts a new round).
 */
export function nextSaleCheckStep<T>(params: {
  answer: SaleCheckAnswer<T>;
  attempt: number;
  sentAt: number;
  startedAt: number;
  now: number;
}): SaleCheckStep<T> {
  const { answer, attempt, sentAt, startedAt, now } = params;
  if (answer.kind === "found") return { kind: "found", sale: answer.sale };
  if (answer.kind === "refused") return { kind: "unknown" };
  const delay = SALE_CHECK_DELAYS_MS[Math.min(Math.max(attempt, 1), SALE_CHECK_DELAYS_MS.length) - 1]!;
  if (answer.kind === "missing") {
    const settleAt = sentAt + SALE_SETTLE_MS;
    if (now >= settleAt) return { kind: "not_taken" };
    // Asked again until the POST cannot still be running, however the round's budget stands.
    return { kind: "wait", ms: Math.min(delay, settleAt - now) };
  }
  if (now - startedAt + delay > SALE_CHECK_BUDGET_MS) return { kind: "unknown" };
  return { kind: "wait", ms: delay };
}

/**
 * Runs one round of checks: `check` asks the server once, `sleep` waits.
 * Resolves with the round's outcome (never "wait").
 */
export async function runSaleCheck<T>(params: {
  check: () => Promise<SaleCheckAnswer<T>>;
  sentAt: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<Exclude<SaleCheckStep<T>, { kind: "wait" }>> {
  const now = params.now ?? Date.now;
  const sleep = params.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const startedAt = now();
  for (let attempt = 1; ; attempt += 1) {
    const answer = await params.check().catch((): SaleCheckAnswer<T> => ({ kind: "unreachable" }));
    const step = nextSaleCheckStep({ answer, attempt, sentAt: params.sentAt, startedAt, now: now() });
    if (step.kind !== "wait") return step;
    await sleep(step.ms);
  }
}
