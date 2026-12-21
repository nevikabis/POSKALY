/**
 * The durable, client-safe vocabulary shared by the kiosk screen, the till
 * queue and the settings service.  Keep this file free of database and Next
 * imports: later waves may use these DTOs without accidentally exposing a
 * kiosk secret or a staff-only record.
 */

export const KIOSK_KINDS = ["order", "board"] as const;
export type KioskKind = (typeof KIOSK_KINDS)[number];

export const KIOSK_ORDER_STATUSES = [
  "placed",
  "paid",
  "ready",
  "handed_over",
  "cancelled",
  "expired",
] as const;
export type KioskOrderStatus = (typeof KIOSK_ORDER_STATUSES)[number];

export const KIOSK_HANDOVER_MODES = ["at_payment", "separate"] as const;
export type KioskHandoverMode = (typeof KIOSK_HANDOVER_MODES)[number];

/** API codes a kiosk client can act on without parsing an English message. */
export const KIOSK_ERROR_CODES = {
  ORDER_TAKEN: "KIOSK_ORDER_TAKEN",
  CLAIM_LOST: "KIOSK_CLAIM_LOST",
  ORDER_CUTOFF: "KIOSK_ORDER_CUTOFF",
  FULL_PAYMENT_REQUIRED: "KIOSK_FULL_PAYMENT_REQUIRED",
  ONLINE_REQUIRED: "KIOSK_ONLINE_REQUIRED",
  HANDOVER_REQUIRED: "KIOSK_HANDOVER_REQUIRED",
  REQUEST_MISMATCH: "KIOSK_REQUEST_MISMATCH",
  DEVICE_INVALID: "KIOSK_DEVICE_INVALID",
  INTAKE_DISABLED: "KIOSK_INTAKE_DISABLED",
} as const;
export type KioskErrorCode = (typeof KIOSK_ERROR_CODES)[keyof typeof KIOSK_ERROR_CODES];

/** A device token is never part of any DTO. It lives only in the httpOnly cookie in Wave 3. */
export interface KioskDeviceDto {
  id: string;
  kind: KioskKind;
  locationId: string;
  defaultLocale: string;
  enabled: boolean;
  /** Customer-safe branch label for the ticket; no staff or stock data. */
  branchName?: string;
}

/** The public, deliberately small summary a kiosk may receive for its own order. */
export interface KioskOrderSummaryDto {
  id: string;
  number: string;
  ticket: string;
  businessDate: string;
  status: KioskOrderStatus;
  estimatedTotal: number;
  currency: string;
  placedAt: string;
  expiresAt: string;
  payableUntil: string;
  handoverMode: KioskHandoverMode;
  lines: Array<{
    name: string;
    variantLabel: string | null;
    qty: number;
    unitPrice: number;
    lineTotal: number;
  }>;
}

export interface KioskQuoteLineInput {
  productId: string;
  variantId?: string;
  qty: number;
}

export interface KioskPlaceOrderInput {
  clientRequestId: string;
  lines: KioskQuoteLineInput[];
  customerName?: string;
}

/** Public catalogue data deliberately excludes stock counts, costs and IDs outside this kiosk's branch. */
export interface KioskCatalogDto {
  currency: string;
  categories: Array<{ id: string; name: string; image?: string; icon?: string }>;
  products: Array<{
    id: string;
    name: string;
    categoryId: string | null;
    image?: string;
    price: number;
    available: boolean;
    variants: Array<{ id: string; name: string; price: number; image?: string; available: boolean }>;
  }>;
}

export interface KioskQuoteDto {
  currency: string;
  total: number;
  lines: Array<{ productId: string; variantId: string | null; name: string; variantLabel: string | null; qty: number; unitPrice: number; lineTotal: number }>;
}

/** Fields a kiosk-linked POS checkout must bind to the actual operator and cart instance. */
export interface KioskClaimInput {
  kioskOrderId: string;
  kioskClaimToken: string;
  kioskCartSessionId: string;
}
