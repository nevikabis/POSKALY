/**
 * Where a text message stands (`sms_deliveries.status`). `sent` means the
 * provider accepted the message; `delivered`, `undelivered` and a callback's
 * `failed` are the carrier's later verdict, posted back to the
 * delivery-receipt webhook. No imports, so the table's CHECK list
 * (lib/pg/schema/identity.ts) and the delivery log can both read it.
 */
export const SMS_DELIVERY_STATUSES = [
  "queued",
  "sending",
  "retrying",
  "sent",
  "delivered",
  "undelivered",
  "failed",
] as const;

export type SmsDeliveryStatus = (typeof SMS_DELIVERY_STATUSES)[number];
