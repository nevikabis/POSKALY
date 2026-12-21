import { publicRequest } from "../net/public-request";
import { signProviderBody } from "./digital-rules";

/**
 * CG3 W3-T7 (G9.2; DG2 "Provider", F9 step 4): the one signed HTTPS call to a shop's provider. It goes through `publicRequest`
 * (the public internet only: a private, loopback or link-local address is refused after DNS), with a 15 second deadline, no
 * redirects and an answer read to at most 64 KB. The body is signed with the item's secret (`X-Posmic-Signature`, see
 * `signProviderBody`); an `Idempotency-Key` header carries the fulfilment id (plus `:revoke`) so a provider can ignore a retry
 * it already did. A 2xx is delivered; anything else, a timeout or a refused address is a failure the caller retries.
 */

export interface ProviderEndpoint {
  url: string;
  secret: string;
}

export interface ProviderAnswer {
  ok: boolean;
  /** "200", an error code or "Timeout". */
  response: string;
  body: string;
  durationMs: number;
  signature: string;
  /** The first 2,000 characters of the answer. */
}

const MAX_ANSWER_BYTES = 64 * 1024;

export async function callProvider(endpoint: ProviderEndpoint, body: string, idempotencyKey: string, now: Date = new Date()): Promise<ProviderAnswer> {
  const signature = signProviderBody(endpoint.secret, body, now);
  const started = Date.now();
  try {
    const response = await publicRequest(endpoint.url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-posmic-signature": signature, "idempotency-key": idempotencyKey, "user-agent": "Posmic-Fulfilment/1" },
      body,
      timeoutMs: 15_000,
      maxBytes: MAX_ANSWER_BYTES,
      redirect: "error",
      what: "The provider address",
    });
    const text = await response.text().catch(() => "");
    return { ok: response.status >= 200 && response.status < 300, response: String(response.status), body: text.slice(0, 2000), durationMs: Date.now() - started, signature };
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    return { ok: false, response: name === "TimeoutError" ? "Timeout" : name === "PublicResponseTooLargeError" ? "Too large" : "Unreachable", body: error instanceof Error ? error.message.slice(0, 300) : "", durationMs: Date.now() - started, signature };
  }
}

/** DG2 "Send test": the same call with `action: "test"`. */
export async function sendProviderTest(endpoint: ProviderEndpoint, now: Date): Promise<{ ok: boolean; response: string; durationMs: number }> {
  const answer = await callProvider(endpoint, JSON.stringify({ v: 1, action: "test" }), `test:${now.getTime()}`, now);
  return { ok: answer.ok, response: answer.response, durationMs: answer.durationMs };
}
