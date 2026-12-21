import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { ResolvedHttpSmsConfig } from "@/lib/settings/credentials";
import { isPrivateNetworkHost } from "@/lib/app-url";
import { SmsProviderError } from "@/lib/sms/providers/provider-error";

/**
 * G8: any SMS service with an HTTP API. posify is sold worldwide and most
 * countries have a local gateway that is cheaper, or the only one that
 * delivers; this lets a business plug its own in from Settings → SMS without
 * an adapter per provider.
 *
 * The URL is checked twice — when it is saved and before every send — to be
 * https and to point at the public internet: a settings field the server
 * fetches is otherwise a way to make it call addresses inside its own
 * network (the cloud metadata endpoint, a database's admin port).
 */

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_BODY_LENGTH = 1600;

export class HttpGatewayError extends SmsProviderError {
  constructor(params: ConstructorParameters<typeof SmsProviderError>[0]) {
    super(params);
    this.name = "HttpGatewayError";
  }
}

/** Gym & Club fixes (G27): `apiKey` fills `{{api_key}}`, the stored key, for a gateway that takes it in the body or the address. */
export type GatewayPlaceholders = { to: string; body: string; from?: string; apiKey?: string };

function placeholderValues(values: GatewayPlaceholders): Record<string, string> {
  return {
    to: values.to,
    to_digits: values.to.replace(/^\+/, ""),
    body: values.body,
    from: values.from ?? "",
    api_key: values.apiKey ?? "",
  };
}

const PLACEHOLDER = /\{\{\s*(to|to_digits|body|from|api_key)\s*\}\}/g;


/** A template with each placeholder replaced by `encode(value)`. */
export function fillTemplate(
  template: string,
  values: GatewayPlaceholders,
  encode: (value: string) => string,
): string {
  const filled = placeholderValues(values);
  return template.replace(PLACEHOLDER, (_, key: string) => encode(filled[key] ?? ""));
}

/** For a placeholder inside a JSON string: escaped, without the quotes. */
export function jsonStringContent(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

/**
 * Why a gateway URL may not be used, or null. Only the shape and the literal
 * host: `assertPublicGatewayHost` also resolves the name before each send.
 */
export function gatewayUrlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.replace(PLACEHOLDER, "x"));
  } catch {
    return "The gateway address is not a valid URL.";
  }
  if (url.protocol !== "https:") return "The gateway address must start with https://.";
  if (url.username || url.password) return "Put the gateway's key in the header field, not in the address.";
  if (isPrivateAddress(url.hostname)) return "The gateway address must be on the public internet.";
  return null;
}

/** Private, loopback, link-local or unspecified, for v4 and the common v6 forms. */
export function isPrivateAddress(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isPrivateNetworkHost(host)) return true;
  if (host === "0.0.0.0" || host === "::" || host.endsWith(".internal")) return true;
  if (isIP(host) === 4) {
    const [a, b] = host.split(".").map(Number);
    // 100.64/10 is carrier-grade NAT; 0/8 is "this network".
    return a === 0 || (a === 100 && b >= 64 && b <= 127);
  }
  if (isIP(host) === 6) {
    if (host.startsWith("::ffff:")) return isPrivateAddress(host.slice(7));
    return /^(fc|fd|fe8|fe9|fea|feb)/.test(host);
  }
  return false;
}

/** The name must not resolve to an address inside the network either. */
async function assertPublicGatewayHost(hostname: string): Promise<void> {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw permanentError("The gateway address must be on the public internet.");
    return;
  }
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    throw new HttpGatewayError({ message: `Could not find the gateway host ${host}.`, status: 0 });
  }
  if (addresses.length === 0 || addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw permanentError("The gateway address must be on the public internet.");
  }
}

function permanentError(message: string) {
  return new HttpGatewayError({ message, status: 400 });
}

function readPath(payload: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => {
    if (value && typeof value === "object") return (value as Record<string, unknown>)[key];
    return undefined;
  }, payload);
}

/** The request a text becomes: exposed so the settings page can show it and tests can read it. */
export function buildGatewayRequest(
  config: ResolvedHttpSmsConfig,
  message: { to: string; body: string },
): { url: string; init: RequestInit } {
  const values: GatewayPlaceholders = { to: message.to, body: message.body.slice(0, MAX_BODY_LENGTH), from: config.from, ...(config.authHeaderValue ? { apiKey: config.authHeaderValue } : {}) };
  const headers: Record<string, string> = { Accept: "application/json" };
  if (config.authHeaderName && config.authHeaderValue) headers[config.authHeaderName] = config.authHeaderValue;

  if (config.method === "GET") {
    return { url: fillTemplate(config.url, values, encodeURIComponent), init: { method: "GET", headers } };
  }
  const url = fillTemplate(config.url, values, encodeURIComponent);
  if (config.encoding === "form") {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    return { url, init: { method: "POST", headers, body: fillTemplate(config.bodyTemplate, values, encodeURIComponent) } };
  }
  headers["Content-Type"] = "application/json";
  return { url, init: { method: "POST", headers, body: fillTemplate(config.bodyTemplate, values, jsonStringContent) } };
}

/**
 * Send one text. Resolves once the gateway answered 2xx, with its message id
 * when `messageIdPath` finds one (or a made-up one, so the log has a row id).
 */
export async function sendHttpGatewayMessage(
  config: ResolvedHttpSmsConfig,
  message: { to: string; body: string },
): Promise<{ sid: string }> {
  const problem = gatewayUrlProblem(config.url);
  if (problem) throw permanentError(problem);
  const { url, init } = buildGatewayRequest(config, message);
  await assertPublicGatewayHost(new URL(url).hostname);

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      // A redirect could lead anywhere, the inside of the network included.
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new HttpGatewayError({
      message:
        error instanceof Error && error.name === "TimeoutError"
          ? "The SMS gateway did not answer in time."
          : `Could not reach the SMS gateway: ${error instanceof Error ? error.message : "network error"}`,
      status: 0,
    });
  }

  const text = await response.text().catch(() => "");
  if (!response.ok) {
    const retryAfter = Number(response.headers.get("retry-after"));
    throw new HttpGatewayError({
      message: `The SMS gateway refused the message (HTTP ${response.status})${text ? `: ${text.slice(0, 200)}` : ""}`,
      status: response.status,
      code: response.status,
      retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
    });
  }

  let id: unknown;
  if (config.messageIdPath) {
    try {
      id = readPath(JSON.parse(text), config.messageIdPath);
    } catch {
      id = undefined;
    }
  }
  return { sid: typeof id === "string" || typeof id === "number" ? String(id) : `http-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}` };
}
