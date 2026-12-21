/** A gift card's emails as the card page lists them (R10): the client-safe shapes of lib/gift-cards/gift-card-delivery.ts. */

/** The code when it was sold or issued, a manager's resend, or an expiry reminder (which carries no code). */
export type GiftCardDeliveryKind = "issued" | "resend" | "expiry_reminder" | "other";

/** The outbox's own statuses (models/email-delivery.model.ts). */
export type GiftCardDeliveryStatus = "queued" | "sending" | "retrying" | "sent" | "failed" | "cancelled";

export interface GiftCardDeliveryRow {
  id: string;
  kind: GiftCardDeliveryKind;
  to: string;
  status: GiftCardDeliveryStatus;
  /** When it was queued. */
  at: string;
  /** When the mail server accepted it. */
  sentAt: string | null;
  /** The mail server's (sanitized) refusal, on a failed or retrying email. */
  error: string | null;
  /** The address itself was refused. */
  hardBounce: boolean;
  attempts: number;
}

/** What `POST /api/gift-cards/:id/resend` answers: never the code or the PIN. */
export interface GiftCardResendAnswer {
  number: string;
  to: string;
  previousEmail: string | null;
  emailChanged: boolean;
  pinChanged: boolean;
  delivery: { jobId?: string; status: GiftCardDeliveryStatus | "unconfigured"; sentAt?: string; hardBounce?: boolean; error?: string };
}
