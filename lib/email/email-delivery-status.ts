/**
 * Where an outgoing email stands (`email_deliveries.status`). No imports, so
 * the table's CHECK list (lib/pg/schema/identity.ts) and the outbox code can
 * both read it.
 */
export type EmailDeliveryStatus =
  | "queued"
  | "sending"
  | "retrying"
  | "sent"
  | "failed"
  /**
   * An admin stopped it before it went out (Settings → Email, "Cancel them"
   * on emails the retry job never reached). Never sent, never retried.
   */
  | "cancelled";
