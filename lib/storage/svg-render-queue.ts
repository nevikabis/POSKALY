import { ApiError, RateLimitError, ServiceUnavailableError } from "@/lib/api/errors";

/**
 * Who gets to draw an SVG, and when (POS-056 security re-review). A render is a process of up to half a gigabyte that
 * can run for seconds, and uploads share the server with everything else, so the work is rationed:
 *
 *   - {@link RenderQueueLimits.concurrency} renders at a time, in all;
 *   - one in flight per owner (a business; the platform's brand is an owner of its own): a business that sends a
 *     dozen files at once draws them one after another and leaves the other place to everyone else;
 *   - a bounded line of waiting renders, and a bounded share of it for one owner, so a flood fills its own share and
 *     is told so (429) while a normal upload from anyone else still gets in; when the whole line is full a render is
 *     refused (503) instead of waiting for minutes;
 *   - the next render to start is the first in line whose owner is not already drawing, so one owner's waiting
 *     renders never hold up another's;
 *   - a render whose request is gone (`signal`) leaves the line, or is stopped when it has already started.
 *
 * Pure scheduling: it runs whatever work it is given and knows nothing of SVG.
 */

export interface RenderQueueLimits {
  /** Renders that may run at once. */
  concurrency: number;
  /** Renders that may wait for a place, in all. */
  waiting: number;
  /** Renders of one owner that may wait (its running one is not counted). */
  waitingPerOwner: number;
  /** Seconds a refused caller is told to wait. */
  retryAfterSeconds: number;
}

interface Waiter {
  owner: string;
  begin: () => void;
}

/** The request that asked for a render is gone: nothing reads its answer, so no refusal is worth a log line. */
export function renderCancelled(): ApiError {
  return new ApiError("The upload was cancelled before its picture was drawn.", 400);
}

export class RenderQueue {
  private readonly running = new Set<string>();
  private readonly waiting: Waiter[] = [];

  constructor(private readonly limits: RenderQueueLimits) {}

  /** Runs `work` when it is `owner`'s turn; refuses with 429 (the owner has its share waiting) or 503 (the line is full). */
  run<T>(owner: string, work: (signal: AbortSignal | undefined) => Promise<T>, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) return reject(renderCancelled());
      const begin = () => {
        signal?.removeEventListener("abort", onAbort);
        this.running.add(owner);
        let started: Promise<T>;
        try {
          started = work(signal);
        } catch (error) {
          started = Promise.reject(error);
        }
        started.then(resolve, reject).finally(() => {
          this.running.delete(owner);
          this.dispatch();
        });
      };
      const waiter: Waiter = { owner, begin };
      const onAbort = () => {
        const at = this.waiting.indexOf(waiter);
        if (at >= 0) this.waiting.splice(at, 1);
        reject(renderCancelled());
      };
      if (this.running.size < this.limits.concurrency && !this.running.has(owner)) return begin();
      if (this.waiting.filter((each) => each.owner === owner).length >= this.limits.waitingPerOwner) {
        return reject(new RateLimitError("Your pictures are still being drawn. Wait a few seconds, then upload this one again.", this.limits.retryAfterSeconds));
      }
      if (this.waiting.length >= this.limits.waiting) {
        return reject(new ServiceUnavailableError("The server is busy drawing other pictures. Try again in a few seconds.", this.limits.retryAfterSeconds));
      }
      this.waiting.push(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /** Renders running now, and waiting now (for tests and for a health look). */
  get load(): { running: number; waiting: number } {
    return { running: this.running.size, waiting: this.waiting.length };
  }

  /** Starts the first waiting renders whose owners are not drawing, while there are places. */
  private dispatch(): void {
    while (this.running.size < this.limits.concurrency) {
      const at = this.waiting.findIndex((each) => !this.running.has(each.owner));
      if (at < 0) return;
      const [next] = this.waiting.splice(at, 1);
      next!.begin();
    }
  }
}
