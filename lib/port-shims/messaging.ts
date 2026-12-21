/**
 * BT port shim for posmic packages/core/src/messaging (notice-send.ts): its notice types alone. Posmic sends a templated
 * notice over WhatsApp, Telegram, push and SMS, with consent and per-branch templates; Posify has none of those, and a
 * module's own text to a customer leaves through its named sender (tests/notification-single-sender.test.ts). The port's
 * `sendNotice` had no caller and texted without the consent posmic checks, so it is not kept.
 */

export type NoticeEvent = string;
export type NoticeValues = Record<string, string | number | null | undefined>;
