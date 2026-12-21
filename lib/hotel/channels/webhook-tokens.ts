import { createHash, randomBytes } from "node:crypto";

/**
 * BT port wave 9: the two helpers of posmic's online-payments/payment-tokens.ts the channel manager uses for its webhook
 * path token (online payments are not ported). One shop: the token names no business.
 */

export function createPaymentToken(_kind: string, _tenantId?: number): string {
  return `w${randomBytes(24).toString("base64url")}`;
}

export function paymentTokenDigest(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
