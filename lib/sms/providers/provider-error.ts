/**
 * A provider's refusal, in the shape the outbox reads whatever the provider:
 * whether trying again can ever help, the provider's own code, and how long
 * it asked us to wait. `TwilioApiError` and `HttpGatewayError` are both one.
 */
export class SmsProviderError extends Error {
  /** HTTP status, or 0 when the request never got an answer. */
  readonly status: number;
  /** The provider's own error code, when it sent one. */
  readonly code?: number | string;
  readonly retryAfterSeconds?: number;

  constructor(params: { message: string; status: number; code?: number | string; retryAfterSeconds?: number }) {
    super(params.message);
    this.name = "SmsProviderError";
    this.status = params.status;
    this.code = params.code;
    this.retryAfterSeconds = params.retryAfterSeconds;
  }

  /**
   * Whether sending the same request again can never succeed. Throttling and
   * outages recover by waiting; a bad number or a rejected credential do not.
   */
  get permanent(): boolean {
    if (this.status === 0 || this.status === 429 || this.status >= 500) return false;
    return this.status >= 400;
  }
}
