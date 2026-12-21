import "server-only";

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { RenderQueue, renderCancelled } from "./svg-render-queue";

/**
 * SVG logos and icons (the owner's request of 2026-11-29): the PNG made from a sanitized SVG (./svg-sanitizer.ts), at
 * upload. It is the picture every place that cannot draw a vector uses: a thermal receipt and its ESC/POS raster, an
 * email, a PDF, a web app manifest's icon, a favicon's fallback, the Android app.
 *
 * Drawn by sharp's librsvg at the size asked for, not enlarged from the file's own size: a 16 px icon comes out sharp
 * at 512. The file's own size only says its shape. A file the renderer cannot draw (no size at all, a zero side, more
 * pixels than {@link SVG_RENDER_MAX_PIXELS} even at the lowest resolution) is refused: nothing is kept without its PNG.
 *
 * Only ever given the sanitizer's output: the renderer reads no file from disk and fetches nothing, and the sanitizer
 * has already taken out every address that leaves the file.
 *
 * Drawn in a process of its own, with a wall-clock limit and a memory limit (POS-056 review). The sanitizer bounds
 * what a file may ask for, but librsvg's cost is not a thing a count of elements predicts exactly, and one render holds
 * a thread of the libuv pool that the whole server's file and database work shares: a render that runs long or grows
 * large must be stoppable without taking the API with it. Only a process can be: a worker thread's `resourceLimits`
 * bound the V8 heap, not the native memory librsvg and cairo allocate, and a thread cannot be stopped while it sits
 * inside a native call. A render that is stopped, or that dies, is "not drawable": the same refusal as a file the
 * renderer rejects.
 *
 * Who draws and when is ./svg-render-queue.ts's: a few at a time, one per business, a short line, a request that has
 * gone away dropped. So every render names its owner.
 */

/** The box a PNG is made for: `inside` keeps the drawing's shape within it, `contain` centres it on a see-through box of exactly that size. */
export interface RasterBox {
  width: number;
  height: number;
  fit: "inside" | "contain";
}

export interface SvgRaster {
  body: Buffer;
  width: number;
  height: number;
}

/** The most pixels a render may have: a guard for a file whose own size is past what any resolution brings into the box. */
export const SVG_RENDER_MAX_PIXELS = 16_000_000;
/** How long a render may take before its process is killed. A logo of the size the sanitizer takes draws in well under a second. */
export const SVG_RENDER_TIMEOUT_MS = 5_000;
/**
 * The resident memory a render's process may reach before it stops itself. Measured at the logo box: a plain logo
 * peaks near 100 MB (node and sharp), and the heaviest filter the sanitizer takes (32 blurs in a chain over the whole
 * canvas) about 220 MB. The crafted files this guards against ask for gigabytes and pass 512 MB within a second.
 */
export const SVG_RENDER_MEMORY_LIMIT_BYTES = 512 * 1024 * 1024;
/** How many renders run at once: each is a process of up to the memory limit, and uploads are rare. */
export const SVG_RENDER_CONCURRENCY = 2;
/** How many renders may wait for a place before the next is refused (503): a wait of more than a few renders is a wait nobody should sit through. */
export const SVG_RENDER_QUEUE_LIMIT = 8;
/** How many renders of one owner may wait: a flood from one business fills its own share of the line, not the line. */
export const SVG_RENDER_WAITING_PER_OWNER = 2;

/** Whose render this is, and the request that asked for it. */
export interface RenderTurn {
  /**
   * The business (its id), or a name for the platform's own images: one render of an owner runs at a time. This app
   * (RC-4) is one business, so its owner is the staff account that uploads: one person's flood fills that person's
   * share, and a colleague's upload still gets in.
   */
  owner: string;
  /** Aborted when the request is gone: a render still waiting is dropped, one running is stopped. */
  signal?: AbortSignal;
}

export interface SvgRenderLimits {
  timeoutMs: number;
  memoryLimitBytes: number;
}

/** librsvg's resolution of an SVG's own units, and the range sharp takes. */
const BASE_DENSITY = 72;
const MIN_DENSITY = 1;
const MAX_DENSITY = 100_000;
/** How often the render process looks at its own memory. librsvg grows by a few MB at a time; this is well inside one second of the fastest growth seen. */
const MEMORY_CHECK_MS = 20;
/** The JavaScript heap of the render process: it holds the SVG (at most half a megabyte) and a PNG, nothing else. */
const CHILD_HEAP_MB = 128;

/** A sanitized SVG the renderer could not draw. */
export class SvgNotDrawableError extends Error {
  constructor(cause?: unknown) {
    super("This SVG could not be drawn. Export it again from your drawing tool as a plain SVG with a size or a viewBox.", { cause });
    this.name = "SvgNotDrawableError";
  }
}

/**
 * The render process's program, as plain JavaScript run with `node -e`: it needs no TypeScript loader and no file
 * beside the bundle, so it runs the same from source, under a test runner and from the API's single bundled file.
 * argv: the path of sharp, the memory limit; the job arrives as one message and the answer leaves as one.
 */
const CHILD_PROGRAM = `
const sharp = require(process.argv[1]);
const memoryLimit = Number(process.argv[2]);
sharp.cache(false);
sharp.concurrency(1);
// Ended by a signal, never by process.exit(): exit waits for the native call that is still running, which is the
// very thing that is too large (measured: 10 s after the limit was passed, against 0.2 s for the signal).
const stop = () => process.kill(process.pid, "SIGKILL");
setInterval(() => {
  if (process.memoryUsage.rss() > memoryLimit) process.send({ ok: false, message: "the render went past its memory limit" }, stop);
}, ${MEMORY_CHECK_MS});
const finish = (answer) => process.send(answer, stop);
process.once("message", async (job) => {
  try {
    const input = Buffer.from(job.svg);
    // The header only: nothing is drawn yet, so its size needs no ceiling here.
    const metadata = await sharp(input, { limitInputPixels: false }).metadata();
    if (metadata.format !== "svg" || !metadata.width || !metadata.height) throw new Error("not a sized SVG");
    // The resolution at which the drawing itself comes out at the box's size.
    const scale = Math.min(job.box.width / metadata.width, job.box.height / metadata.height);
    const density = Math.min(job.maxDensity, Math.max(job.minDensity, job.baseDensity * scale));
    const { data, info } = await sharp(input, { density, limitInputPixels: job.maxPixels, failOn: "error" })
      .resize(job.box.width, job.box.height, { fit: job.box.fit, background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png({ compressionLevel: 9, adaptiveFiltering: true })
      .toBuffer({ resolveWithObject: true });
    finish({ ok: true, body: data, width: info.width, height: info.height });
  } catch (error) {
    finish({ ok: false, message: error instanceof Error ? error.message : String(error) });
  }
});
`;

interface ChildAnswer {
  ok: boolean;
  body?: Uint8Array;
  width?: number;
  height?: number;
  message?: string;
}

/** Where sharp is, from this module: the child cannot resolve a package by name, it runs from no file. */
// RC-4: resolved from the app's own folder, not from this module. Next.js bundles server code, so this
// module's own address is a chunk under `.next/`; the working directory is the app (`next start`, `next dev`, the
// image's /app and vitest alike), as next.config.ts's cache handler already assumes.
const sharpPath = () => createRequire(path.join(process.cwd(), "package.json")).resolve("sharp");

function drawInChild(svg: Buffer, box: RasterBox, limits: SvgRenderLimits, signal: AbortSignal | undefined): Promise<SvgRaster> {
  return new Promise<SvgRaster>((resolve, reject) => {
    if (signal?.aborted) return reject(renderCancelled());
    const child = spawn(process.execPath, [`--max-old-space-size=${CHILD_HEAP_MB}`, "-e", CHILD_PROGRAM, sharpPath(), String(limits.memoryLimitBytes)], {
      // Nothing of the server's environment (its database address, its keys) reaches code that parses a stranger's file.
      // (RC-4: Next's types require NODE_ENV in an environment; it is the one thing passed, and holds no secret.)
      env: { NODE_ENV: "production" },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      serialization: "advanced",
      windowsHide: true,
    });
    let settled = false;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      signal?.removeEventListener("abort", onAbort);
      child.kill();
      finish();
    };
    const onAbort = () => settle(() => reject(renderCancelled()));
    signal?.addEventListener("abort", onAbort, { once: true });
    const deadline = setTimeout(() => settle(() => reject(new SvgNotDrawableError(new Error(`the render took longer than ${limits.timeoutMs} ms`)))), limits.timeoutMs);
    child.once("error", (error) => settle(() => reject(error)));
    // The process ends itself by a signal once its answer is sent, so its end is only news when no answer came (a crash).
    // The channel closes after what was sent has been read, so the answer is always seen first.
    child.once("disconnect", () => settle(() => reject(new SvgNotDrawableError(new Error("the render ended without a picture")))));
    child.once("message", (answer: ChildAnswer) =>
      settle(() => {
        if (answer.ok && answer.body && answer.width && answer.height) resolve({ body: Buffer.from(answer.body), width: answer.width, height: answer.height });
        else reject(new SvgNotDrawableError(new Error(answer.message ?? "the render gave no picture")));
      }),
    );
    child.send({ svg, box, baseDensity: BASE_DENSITY, minDensity: MIN_DENSITY, maxDensity: MAX_DENSITY, maxPixels: SVG_RENDER_MAX_PIXELS });
  });
}

const queue = new RenderQueue({
  concurrency: SVG_RENDER_CONCURRENCY,
  waiting: SVG_RENDER_QUEUE_LIMIT,
  waitingPerOwner: SVG_RENDER_WAITING_PER_OWNER,
  // The longest a render that has started can take, so by then the owner's place is free.
  retryAfterSeconds: Math.ceil(SVG_RENDER_TIMEOUT_MS / 1000),
});

/**
 * The SVG as a PNG fitting `box`, drawn within `limits`, when it is `turn.owner`'s turn; throws
 * {@link SvgNotDrawableError} when it cannot be drawn, takes too long or grows too large, a 429 when the owner already
 * has its share waiting, a 503 when the line is full, and a 400 when the request is gone.
 */
export function renderSvgPngWithin(svg: string | Buffer, box: RasterBox, limits: SvgRenderLimits, turn: RenderTurn): Promise<SvgRaster> {
  const input = typeof svg === "string" ? Buffer.from(svg, "utf8") : svg;
  return queue.run(turn.owner, (signal) => drawInChild(input, box, limits, signal), turn.signal);
}

/** The SVG as a PNG fitting `box`; see {@link renderSvgPngWithin}. */
export function renderSvgPng(svg: string | Buffer, box: RasterBox, turn: RenderTurn): Promise<SvgRaster> {
  return renderSvgPngWithin(svg, box, { timeoutMs: SVG_RENDER_TIMEOUT_MS, memoryLimitBytes: SVG_RENDER_MEMORY_LIMIT_BYTES }, turn);
}
