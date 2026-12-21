import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { mimeEssence } from "../storage/content-type";
import { publicLookup, publicUrlProblem, resolvePublicHost } from "./public-host";

/**
 * posify-cloud R3.7 (L9, D-129): one HTTP(S) request to a host a tenant
 * named (an SMS gateway, a bucket's public URL, a receipt logo), connected
 * where `publicLookup` checked: the name is resolved once and the socket goes
 * to those addresses, so no second DNS answer can take it inside the network.
 * TLS verifies the name, and Host carries it, as fetch would.
 *
 * Narrower than fetch on purpose: no redirect is followed (a 3xx comes back
 * as it is, or rejects with `redirect: "error"`), the whole exchange has a
 * deadline, and the body is read into memory up to `maxBytes`. The answer is
 * a WHATWG Response, so a caller written for fetch reads it the same way.
 * Node's fetch cannot take a lookup of its own, hence node:http.
 */

export interface PublicRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  /** From the lookup to the last byte; 15 s unless said. */
  timeoutMs?: number;
  /** A larger body is refused (`PublicResponseTooLargeError`); 10 MiB unless said. */
  maxBytes?: number;
  /** `manual` (the default) answers a 3xx as it is; `error` rejects it, like fetch's. */
  redirect?: "manual" | "error";
  /** Names the host in a refusal: "The SMS gateway address must be on the public internet." */
  what?: string;
}

/** The body was larger than the caller would read. */
export class PublicResponseTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`The answer is larger than ${maxBytes} bytes`);
    this.name = "PublicResponseTooLargeError";
  }
}

/** The exchange outlived its deadline (named as AbortSignal.timeout's error is, so a caller written for fetch tells it apart). */
export class PublicRequestTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`No answer within ${timeoutMs} ms`);
    this.name = "TimeoutError";
  }
}

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

function toResponse(status: number, headers: IncomingHttpHeaders, body: Buffer, method: string): Response {
  const out = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) out.append(name, item);
  }
  const empty = method === "HEAD" || NULL_BODY_STATUSES.has(status);
  return new Response(empty ? null : new Uint8Array(body), { status, headers: out });
}

export async function publicRequest(input: string | URL, init: PublicRequestInit = {}): Promise<Response> {
  const url = new URL(input);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new TypeError(`Only http and https addresses can be requested, not ${url.protocol}`);
  const what = init.what ?? "The address";
  // A literal is connected to as written (no lookup runs for it): checked here.
  if (isIP(url.hostname.replace(/^\[|\]$/g, ""))) await resolvePublicHost(url.hostname, what);
  const method = (init.method ?? "GET").toUpperCase();
  const timeoutMs = init.timeoutMs ?? 15_000;
  const maxBytes = init.maxBytes ?? 10 * 1024 * 1024;
  const headers: Record<string, string> = { ...init.headers };
  if (init.body !== undefined && !Object.keys(headers).some((name) => name.toLowerCase() === "content-length")) {
    headers["Content-Length"] = String(Buffer.byteLength(init.body));
  }
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const finish = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      outcome();
    };
    // `agent: false`: a connection of its own, made with this lookup, never a pooled socket another caller opened.
    const request = send(url, { method, headers, lookup: publicLookup(what), agent: false }, (response) => {
      const status = response.statusCode ?? 0;
      if (init.redirect === "error" && status >= 300 && status < 400) {
        request.destroy();
        finish(() => reject(new TypeError(`The address answered with a redirect (HTTP ${status}), which is not followed`)));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      response.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxBytes) {
          request.destroy();
          finish(() => reject(new PublicResponseTooLargeError(maxBytes)));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () =>
        finish(() => {
          try {
            resolve(toResponse(status, response.headers, Buffer.concat(chunks, total), method));
          } catch (error) {
            reject(error);
          }
        }),
      );
      response.on("error", (error) => finish(() => reject(error)));
    });
    const timer = setTimeout(() => {
      request.destroy();
      finish(() => reject(new PublicRequestTimeoutError(timeoutMs)));
    }, timeoutMs);
    request.on("error", (error) => finish(() => reject(error)));
    if (init.body !== undefined) request.write(init.body);
    request.end();
  });
}

/** Image types a page may carry inline; never SVG, a document that can hold script. */
const INLINE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/**
 * A public https image as a `data:` URL, read through {@link publicRequest},
 * or null when it is not one (not https, inside the network, not an image of
 * those types, too large, too slow). For a page a headless browser prints
 * (the receipt PDF): the browser then loads nothing from the network.
 */
export async function publicImageDataUrl(
  url: string,
  options: { what?: string; maxBytes?: number; timeoutMs?: number; protocols?: readonly string[] } = {},
): Promise<string | null> {
  if (!url || publicUrlProblem(url, { protocols: options.protocols ?? ["https:"] })) return null;
  try {
    const response = await publicRequest(url, {
      what: options.what,
      maxBytes: options.maxBytes ?? 512 * 1024,
      timeoutMs: options.timeoutMs ?? 5_000,
      headers: { Accept: [...INLINE_IMAGE_TYPES].join(", ") },
    });
    if (!response.ok) return null;
    const type = mimeEssence(response.headers.get("content-type") ?? "");
    if (!INLINE_IMAGE_TYPES.has(type)) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    return bytes.length > 0 ? `data:${type};base64,${bytes.toString("base64")}` : null;
  } catch {
    return null;
  }
}
