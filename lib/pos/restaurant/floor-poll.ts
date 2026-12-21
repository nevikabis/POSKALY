/**
 * D6 (docs/port-v1.1/PLAN.md), ui-spec S5: how the Tables screen keeps up with the other tills. Posmic hears a stream;
 * this app asks the branch's change counter every `intervalMs` and reads the floor again only when it moved, so an answer
 * of "unchanged" redraws nothing. Polling stops while the tab is hidden and asks at once when it is shown again; two
 * failed polls in a row say the screen is not live, and the next good one says it is again. Pure timing logic: the reads
 * are passed in, so it runs without a browser or a server.
 *
 * A poll that hangs is cut off after `timeoutMs` (the read gets an `AbortSignal`, and the poller stops waiting for it
 * either way) and counts as a failed poll. A server that answers 429 or 5xx is asked less often (8, 16, then 30 s, or what
 * it says in `retryAfter`) until one poll works. A 401 or 403 ends the polling: the person is signed out, and asking again
 * would only repeat it.
 */

/** How often the counter is asked. */
export const FLOOR_POLL_MS = 4000;
/** Failed polls in a row after which the screen says "Not live" (about 8 s). */
export const NOT_LIVE_AFTER = 2;
/** How long one read may take before it counts as failed. */
export const POLL_TIMEOUT_MS = 8000;
/** The wait after the 1st, 2nd, 3rd... failed poll of a server that is struggling (429, 5xx); the last holds. */
export const BACKOFF_MS = [8000, 16_000, 30_000] as const;
/** The longest a server's `retryAfter` is believed. */
export const MAX_RETRY_AFTER_MS = 120_000;

/** A read that took longer than its time. */
export class PollTimeoutError extends Error {
  constructor() {
    super("The read took too long");
    this.name = "PollTimeoutError";
  }
}

/** The status an error carries (an `ApiClientError`, read structurally so this file stays free of the client). */
const statusOf = (error: unknown): number | null => (typeof error === "object" && error !== null && typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : null);

/** The person is signed out, or may no longer read the floor: asking again is pointless. */
export function isSignedOutError(error: unknown): boolean {
  const status = statusOf(error);
  return status === 401 || status === 403;
}

/** How long to wait after a failed poll: the usual rhythm, or longer for a server that is struggling; `streak` counts those in a row. */
export function waitAfterFailure(error: unknown, streak: number, intervalMs = FLOOR_POLL_MS): number {
  const status = statusOf(error);
  if (status === null || (status !== 429 && status < 500)) return intervalMs;
  const step = BACKOFF_MS[Math.min(Math.max(streak, 1), BACKOFF_MS.length) - 1]!;
  const said = (error as { retryAfter?: unknown }).retryAfter;
  const asked = typeof said === "number" && Number.isFinite(said) && said > 0 ? Math.min(said * 1000, MAX_RETRY_AFTER_MS) : 0;
  return Math.max(step, asked);
}

/** rst-t1: the time each try of a first read gets, and the waits between tries (a cold server or a slow line). */
export const READ_RETRY_TIMEOUTS_MS = [8000, 15_000, 25_000] as const;
export const READ_RETRY_WAITS_MS = [1000, 3000] as const;

/** A failure worth another try: a read that ran past its time, no answer at all, or a server that is struggling (429, 5xx). */
export function isRetryableRead(error: unknown): boolean {
  if (error instanceof PollTimeoutError) return true;
  if (typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError") return false;
  const status = statusOf(error);
  return status === null || status === 0 || status === 408 || status === 429 || status >= 500;
}

/**
 * rst-t1: a read tried again with backoff before it counts as failed: each try with a longer time, a short wait between them.
 * `isCurrent` false (the screen left, a newer read began) ends it with the last error. A refusal (4xx) is not tried again.
 */
export async function readWithRetry<T>(
  run: (signal: AbortSignal) => Promise<T>,
  options: { timeouts?: readonly number[]; waits?: readonly number[]; isCurrent?: () => boolean } = {},
): Promise<T> {
  const timeouts = options.timeouts ?? READ_RETRY_TIMEOUTS_MS;
  const waits = options.waits ?? READ_RETRY_WAITS_MS;
  let lastError: unknown = new PollTimeoutError();
  for (let attempt = 0; attempt < timeouts.length; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, waits[Math.min(attempt - 1, waits.length - 1)] ?? 0));
      if (options.isCurrent && !options.isCurrent()) throw lastError;
    }
    try {
      return await withTimeout(run, timeouts[attempt]);
    } catch (error) {
      lastError = error;
      if (!isRetryableRead(error) || attempt === timeouts.length - 1) throw error;
    }
  }
  throw lastError;
}

/** Runs a read with an abort signal and stops waiting for it after `ms`: a read that never answers still ends. */
export function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>, ms = POLL_TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(new PollTimeoutError());
    }, ms);
    run(controller.signal).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export interface FloorPollerOptions {
  /** The branch's counter as it stands, and whether it moved past `since` (the route answers true without one). */
  readCounter: (since: number | null, signal: AbortSignal) => Promise<{ seq: number; changed: boolean }>;
  /** Reads the floor again; answers the counter value it read before the data (so nothing that lands in between is missed), or null when a newer read took its place. */
  reload: (signal: AbortSignal) => Promise<number | null>;
  /** Told when the screen goes live or not live; called only on a change. */
  onLive: (live: boolean) => void;
  /** Told once when the person is signed out (401, 403): the polling has ended. */
  onSignedOut?: () => void;
  /** The counter the floor was last read at (the first read's), if any. */
  seq?: number | null;
  intervalMs?: number;
  timeoutMs?: number;
}

export interface FloorPoller {
  /** Starts the rhythm: the first poll is one interval from now. */
  start: () => void;
  /** Stops the timer; a poll in flight finishes. Call it when the tab is hidden. */
  pause: () => void;
  /** Polls at once and carries on at the rhythm; a poll that has run past its time is let go and a fresh one starts. Call it when the tab is shown again. */
  resume: () => void;
  /** Ends it for good. */
  stop: () => void;
  /** The counter value the floor stands at. */
  seq: () => number | null;
  /** The floor was read outside the rhythm (a write, a retry): note its counter value. */
  noteSeq: (seq: number) => void;
}

export function createFloorPoller(options: FloorPollerOptions): FloorPoller {
  const interval = options.intervalMs ?? FLOOR_POLL_MS;
  const timeout = options.timeoutMs ?? POLL_TIMEOUT_MS;
  let seq = options.seq ?? null;
  let live = true;
  let failures = 0;
  let struggling = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let ended = false;
  let signedOut = false;
  let polling = false;
  let startedAt = 0;
  // Each poll has a number; one that was let go (it ran past its time) finds a newer one in its place and touches nothing.
  let generation = 0;

  const clear = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const schedule = (wait: number) => {
    clear();
    if (running && !ended && !signedOut) timer = setTimeout(() => void poll(), wait);
  };
  const setLive = (next: boolean) => {
    if (next === live) return;
    live = next;
    options.onLive(next);
  };
  const raise = (next: number) => {
    seq = seq === null ? next : Math.max(seq, next);
  };

  async function poll(): Promise<void> {
    if (ended || signedOut) return;
    // One poll at a time, unless the one in flight has run past its time (a hidden tab's timers can come late): then it is let go.
    if (polling && Date.now() - startedAt < timeout) return;
    const mine = ++generation;
    polling = true;
    startedAt = Date.now();
    let wait = interval;
    try {
      const counter = await withTimeout((signal) => options.readCounter(seq, signal), timeout);
      if (mine !== generation) return;
      if (counter.changed) {
        const read = await withTimeout((signal) => options.reload(signal), timeout);
        if (mine !== generation) return;
        if (read !== null) raise(read);
      }
      failures = 0;
      struggling = 0;
      setLive(true);
    } catch (error) {
      if (mine !== generation) return;
      if (isSignedOutError(error)) {
        signedOut = true;
        clear();
        setLive(false);
        options.onSignedOut?.();
        return;
      }
      failures += 1;
      const status = statusOf(error);
      struggling = status !== null && (status === 429 || status >= 500) ? struggling + 1 : 0;
      wait = waitAfterFailure(error, struggling, interval);
      if (failures >= NOT_LIVE_AFTER) setLive(false);
    } finally {
      if (mine === generation) {
        polling = false;
        schedule(wait);
      }
    }
  }

  return {
    start() {
      running = true;
      schedule(interval);
    },
    pause() {
      running = false;
      clear();
    },
    resume() {
      running = true;
      clear();
      void poll();
    },
    stop() {
      ended = true;
      running = false;
      clear();
    },
    seq: () => seq,
    noteSeq(next) {
      raise(next);
      failures = 0;
      struggling = 0;
      if (!signedOut) setLive(true);
    },
  };
}
