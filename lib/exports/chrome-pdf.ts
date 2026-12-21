import "server-only";

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";

/**
 * HTML to PDF in headless Chrome, over the DevTools protocol (CDP).
 *
 * Why Chrome and not a PDF library: a report prints account and customer
 * names in 18 languages, and only a browser shapes Bangla, Hindi and Arabic
 * text and lays out right-to-left pages correctly. The page is printed by
 * the same engine the screens are drawn by.
 *
 * No dependency: Chrome is started with `--remote-debugging-pipe` and
 * spoken to over its stdio pipes (fd 3 in, fd 4 out, messages ended by a
 * NUL), the way Playwright drives it. One short-lived browser per file, in
 * a throw-away profile; at most two at once (`MAX_BROWSERS`), each killed
 * after `timeoutMs`.
 *
 * Chrome is found through `CHROME_PATH`, else the usual install paths. A
 * server without one gets `PdfUnavailableError` (the route answers 503 and
 * the CSV still works): the Docker image and the install docs add Chromium.
 */

export class PdfUnavailableError extends Error {
  constructor(message = "PDF export needs Chrome or Chromium on the server (set CHROME_PATH)") {
    super(message);
    this.name = "PdfUnavailableError";
  }
}

const MAX_BROWSERS = 2;
let running = 0;
const waiting: Array<() => void> = [];

async function acquire(): Promise<() => void> {
  if (running >= MAX_BROWSERS) await new Promise<void>((resolve) => waiting.push(resolve));
  running += 1;
  return () => {
    running -= 1;
    waiting.shift()?.();
  };
}

function candidates(): string[] {
  const env = process.env;
  const list: string[] = [];
  if (env.CHROME_PATH) list.push(env.CHROME_PATH);
  if (process.platform === "win32") {
    for (const root of [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA]) {
      if (!root) continue;
      list.push(path.join(root, "Google", "Chrome", "Application", "chrome.exe"));
      list.push(path.join(root, "Chromium", "Application", "chrome.exe"));
    }
    for (const root of [env["PROGRAMFILES(X86)"], env.PROGRAMFILES]) {
      if (root) list.push(path.join(root, "Microsoft", "Edge", "Application", "msedge.exe"));
    }
  } else if (process.platform === "darwin") {
    list.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    );
  } else {
    list.push(
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/snap/bin/chromium",
      "/usr/bin/microsoft-edge",
    );
  }
  return list;
}

/** The browser this server prints with, or null. */
export function findChrome(): string | null {
  return candidates().find((candidate) => existsSync(candidate)) ?? null;
}

export interface PrintOptions {
  landscape?: boolean;
  /** A line at the bottom of every page, beside "page / pages". */
  footerText?: string;
  direction?: "ltr" | "rtl";
  timeoutMs?: number;
}

interface CdpMessage {
  id?: number;
  method?: string;
  sessionId?: string;
  result?: Record<string, unknown>;
  error?: { message: string };
}

class Pipe {
  private nextId = 1;
  private buffer = "";
  private pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  private closed: Error | null = null;

  constructor(
    private readonly input: Writable,
    output: Readable,
  ) {
    output.setEncoding("utf8");
    output.on("data", (chunk: string) => this.read(chunk));
    output.on("close", () => this.fail(new Error("Chrome closed the DevTools pipe")));
    output.on("error", (error) => this.fail(error));
  }

  private read(chunk: string) {
    this.buffer += chunk;
    let end = this.buffer.indexOf("\0");
    while (end !== -1) {
      const raw = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      end = this.buffer.indexOf("\0");
      let message: CdpMessage;
      try {
        message = JSON.parse(raw) as CdpMessage;
      } catch {
        continue;
      }
      if (message.id === undefined) continue;
      const waiter = this.pending.get(message.id);
      if (!waiter) continue;
      this.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(`CDP: ${message.error.message}`));
      else waiter.resolve(message.result ?? {});
    }
  }

  fail(error: Error) {
    if (this.closed) return;
    this.closed = error;
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.input.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }
}

const footerTemplate = (text: string, direction: "ltr" | "rtl") =>
  `<div dir="${direction}" style="width:100%;font-size:7.5px;color:#7b8794;padding:0 14mm;display:flex;justify-content:space-between;font-family:system-ui,'Segoe UI','Noto Sans','Noto Sans Bengali','Nirmala UI',sans-serif;">` +
  `<span>${text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)}</span>` +
  `<span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`;

/**
 * Prints a self-contained HTML page (report-html.ts) to a PDF. Throws
 * `PdfUnavailableError` without a browser; any other failure (a crash, the
 * timeout) is an ordinary error.
 */
export async function printHtmlToPdf(html: string, options: PrintOptions = {}): Promise<Buffer> {
  const executable = findChrome();
  if (!executable) throw new PdfUnavailableError();
  const release = await acquire();
  const profile = await mkdtemp(path.join(tmpdir(), "report-pdf-"));
  let child: ChildProcess | null = null;
  let timer: NodeJS.Timeout | null = null;
  try {
    const args = [
      "--headless=new",
      "--remote-debugging-pipe",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-default-apps",
      "--disable-sync",
      "--mute-audio",
      "--hide-scrollbars",
      // Root (a container) cannot use Chrome's sandbox.
      ...(typeof process.getuid === "function" && process.getuid() === 0 ? ["--no-sandbox"] : []),
      "about:blank",
    ];
    // The browser is the server's, not a file of the app: nothing for the build to trace.
    child = spawn(/*turbopackIgnore: true*/ executable, args, { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true });
    const pipe = new Pipe(child.stdio[3] as Writable, child.stdio[4] as Readable);
    child.on("error", (error) => pipe.fail(error));
    child.on("exit", () => pipe.fail(new Error("Chrome exited before the PDF was printed")));
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("PDF rendering timed out")), options.timeoutMs ?? 30_000);
    });

    const work = (async () => {
      const { targetId } = (await pipe.send("Target.createTarget", { url: "about:blank" })) as { targetId: string };
      const { sessionId } = (await pipe.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
      await pipe.send("Page.enable", {}, sessionId);
      const { frameTree } = (await pipe.send("Page.getFrameTree", {}, sessionId)) as { frameTree: { frame: { id: string } } };
      await pipe.send("Page.setDocumentContent", { frameId: frameTree.frame.id, html }, sessionId);
      // The fonts the page names must be loaded before it is printed.
      await pipe.send("Runtime.evaluate", { expression: "document.fonts.ready.then(() => true)", awaitPromise: true }, sessionId);
      const { data } = (await pipe.send(
        "Page.printToPDF",
        {
          landscape: Boolean(options.landscape),
          printBackground: true,
          preferCSSPageSize: true,
          displayHeaderFooter: true,
          headerTemplate: "<span></span>",
          footerTemplate: footerTemplate(options.footerText ?? "", options.direction ?? "ltr"),
        },
        sessionId,
      )) as { data: string };
      await pipe.send("Browser.close").catch(() => undefined);
      return Buffer.from(data, "base64");
    })();
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
    if (child && child.exitCode === null) child.kill();
    release();
    // Chrome may hold the profile a moment after exiting (Windows).
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  }
}
