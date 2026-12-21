import { refusalFrom } from "./refusal";

/**
 * A file from the API, saved by the browser (W0.4, D-187), and a PDF through D-116.
 *
 * K-1 (D-235): moved here from apps/web/lib/api/download.ts, so that the kit's list Export menu and
 * statement buttons (useReportDownload) follow D-116 as the web's `downloadFromApi` does, with one
 * implementation of it. Its imports are relative: an app's own `@/lib/api/…` must never stand in for
 * these files (apps/web/lib/api/download.ts is the web's typed front over this one).
 *
 * A `format=pdf` answers 202 at once with `data.pdf` (its render) while a worker prints it; `waitForPdf`
 * reads the render (`GET /api/v1/pdfs/:id`) every `Retry-After` until it is `ready`, then the file is
 * fetched from its `fileUrl` (`/api/v1/pdfs/:id/file`). `failed`, or a render not printed in time, is a
 * `PdfRenderError` with the worker's reason; a refused call is Posify's `ApiClientError` (`refusalFrom`).
 *
 * The calls go through `options.fetch`, else the page's `fetch` at the moment of the call: in the web that
 * is its seam (`installApiFetch` puts `apiFetch` under `window.fetch`), which names the business.
 */

/** What of a render (`PdfRender`, the contracts' `pdfs.get`) the download reads. */
export interface PdfRenderLike {
  id: string;
  status: "queued" | "running" | "ready" | "failed";
  filename: string;
  error: string | null;
  fileUrl: string | null;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface FileDownloadOptions {
  /** The name to save it under when the answer names none. */
  filename?: string;
  signal?: AbortSignal;
  /** How long to wait for a PDF to be printed before giving up (ms); 2 minutes. */
  pdfTimeoutMs?: number;
  /** Seam for tests: how a wait is made. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Seam for tests: how a file reaches the person. */
  save?: (file: Blob, filename: string) => void;
  /** How the API is called: the page's `fetch` by default (the web's seam). */
  fetch?: FetchLike;
}

export interface DownloadedFile<R extends PdfRenderLike = PdfRenderLike> {
  filename: string;
  size: number;
  type: string;
  /** The render, when the file was a PDF the worker printed. */
  pdf?: R;
}

/** A PDF the worker could not print (its reason), or did not print in time. */
export class PdfRenderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PdfRenderError";
  }
}

const DEFAULT_PDF_TIMEOUT_MS = 120_000;

/** The page's fetch, read at the call (the web installs its seam once the page has loaded). */
const pageFetch: FetchLike = (input, init) => globalThis.fetch(input, init);

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });
}

/** The file name in a `Content-Disposition` (`filename*=` first, RFC 5987), or null. */
export function filenameOf(disposition: string | null | undefined): string | null {
  if (!disposition) return null;
  const extended = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(disposition)?.[1];
  if (extended) {
    try {
      return decodeURIComponent(extended.trim().replace(/^"|"$/g, ""));
    } catch {
      // fall through to the plain name
    }
  }
  const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(disposition);
  const name = (plain?.[2] ?? plain?.[1])?.trim();
  return name ? name.replace(/[\\/]/g, "_") : null;
}

/** Hands a file to the browser as a download (an object URL on a link that is clicked, then let go). */
export function saveFile(file: Blob, filename: string): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Let the click start the download before the URL goes.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Reads a render until it is printed (`ready`), as D-116 asks: every `Retry-After`, a second and a half at least. */
export async function waitForPdf<R extends PdfRenderLike>(
  first: R,
  options: Pick<FileDownloadOptions, "signal" | "pdfTimeoutMs" | "sleep" | "fetch"> & { retryAfterSeconds?: number } = {},
): Promise<R> {
  const sleep = options.sleep ?? wait;
  const call = options.fetch ?? pageFetch;
  const deadline = Date.now() + (options.pdfTimeoutMs ?? DEFAULT_PDF_TIMEOUT_MS);
  let render = first;
  let delay = Math.max(1, options.retryAfterSeconds ?? 2) * 1000;
  for (;;) {
    if (render.status === "ready") return render;
    if (render.status === "failed") throw new PdfRenderError(render.error ?? "The PDF could not be printed.");
    if (Date.now() >= deadline) throw new PdfRenderError("The PDF is taking too long to print. Try again in a minute.");
    await sleep(delay, options.signal);
    const response = await call(`/api/v1/pdfs/${encodeURIComponent(render.id)}`, { signal: options.signal, headers: { accept: "application/json" } });
    if (!response.ok) throw await refusalFrom(response);
    render = ((await response.json()) as { data: { pdf: R } }).data.pdf;
    const next = Number(response.headers.get("retry-after"));
    delay = Math.max(1500, Number.isFinite(next) && next > 0 ? next * 1000 : 1500);
  }
}

async function fetchFile(call: FetchLike, path: string, signal: AbortSignal | undefined): Promise<Response> {
  const response = await call(path, { signal, headers: { accept: "*/*" }, cache: "no-store" });
  if (!response.ok) throw await refusalFrom(response);
  return response;
}

/**
 * Fetches a file from the API and saves it: an export's `?format=csv` at once, a `?format=pdf` through
 * D-116 (the 202's render read until printed, then its file). Never saves the 202's JSON.
 */
export async function downloadFile<R extends PdfRenderLike = PdfRenderLike>(path: string, options: FileDownloadOptions = {}): Promise<DownloadedFile<R>> {
  const save = options.save ?? saveFile;
  const call = options.fetch ?? pageFetch;
  let response = await fetchFile(call, path, options.signal);
  let pdf: R | undefined;
  if (response.status === 202) {
    const accepted = (await response.json()) as { data?: { pdf?: R } };
    if (!accepted.data?.pdf) throw new Error("The API accepted the file without saying where it will be.");
    const retryAfter = Number(response.headers.get("retry-after"));
    pdf = await waitForPdf(accepted.data.pdf, { ...options, fetch: call, retryAfterSeconds: Number.isFinite(retryAfter) ? retryAfter : undefined });
    response = await fetchFile(call, pdf.fileUrl ?? `/api/v1/pdfs/${encodeURIComponent(pdf.id)}/file`, options.signal);
  }
  const file = await response.blob();
  const filename = filenameOf(response.headers.get("content-disposition")) ?? pdf?.filename ?? options.filename ?? "download";
  save(file, filename);
  return { filename, size: file.size, type: file.type, ...(pdf ? { pdf } : {}) };
}
