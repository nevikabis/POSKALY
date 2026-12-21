import type { ConsentChannel, ConsentState } from "@/lib/marketing/marketing-values";

/**
 * The shapes and limits of a customer's own page and their feedback (CRM 2
 * P45–P47), shared by the server (lib/customers/portal.ts, feedback.ts) and
 * the screens. Client-safe and runtime-free.
 */

export const FEEDBACK_COMMENT_MAX = 500;
/** A rating at or below this tells the branch's managers and makes a follow-up task (P47). */
export const LOW_RATING = 2;

/** What the feedback page shows for a link. */
export type FeedbackPage =
  | { valid: false }
  | {
      valid: true;
      saleNumber: string;
      soldAt: string;
      /** False while the business has switched the asking off: no new answer is taken. */
      open: boolean;
      given: { rating: number; comment: string | null } | null;
      optedOut: boolean;
    };

/** One answer, as the staff see it. */
export interface FeedbackRow {
  id: string;
  saleId: string;
  saleNumber: string;
  rating: number;
  comment: string | null;
  at: string;
  locationName: string | null;
  cashierName: string | null;
  handledAt: string | null;
  handledByName: string | null;
}

/** A customer's answers at the viewer's branches and how they add up (the Feedback card). */
export interface CustomerFeedbackSummary {
  count: number;
  average: number | null;
  low: number;
  rows: FeedbackRow[];
}

/** One sale on the customer's own page. */
export interface PortalSale {
  id: string;
  number: string;
  soldAt: string;
  total: number;
  due: number;
  currency: string;
  status: string;
}

/** Everything the customer's own page shows. */
export interface PortalView {
  valid: true;
  /** When this link stops working. */
  expiresAt: string;
  customer: { name: string; language: string | null };
  currency: string;
  loyalty: { balance: number; value: number; tier: string | null; expiresAt: string | null } | null;
  due: { amount: number; sales: PortalSale[] };
  storeCredit: { balance: number; lots: Array<{ remaining: number; currency: string; expiresAt: string | null }> };
  receipts: PortalSale[];
  consent: Record<ConsentChannel, { state: ConsentState; hasAddress: boolean }>;
  languages: string[];
}

export type PortalAnswer = { valid: false } | PortalView;
