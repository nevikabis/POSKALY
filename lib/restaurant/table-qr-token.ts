import { createHash, randomBytes } from "node:crypto";

/**
 * A table's QR code, the guest's key to its menu (`/t/{token}`). `q`, then base64url (no padding) of 20 random bytes:
 * 28 characters, short enough for a small printed code.
 *
 * Made here, in code, when the table is made or its code replaced: the database has no default for it. This app serves
 * one business, so the code names nothing but the table; its 160 random bits are what cannot be guessed, and replacing
 * it (rotation) stops the old one at once. It is not sealed with a platform secret: a printed code must outlive a
 * rotation of `BETTER_AUTH_SECRET`. Pure: the lookup is in table-qr.ts.
 */

export const TABLE_QR_TOKEN = /^q[A-Za-z0-9_-]{27}$/;

const BYTES = 20;

/** A new code for a table. */
export function createTableQrToken(): string {
  return `q${randomBytes(BYTES).toString("base64url")}`;
}

/** Whether a value is a code in its one canonical spelling. */
export function isTableQrToken(token: unknown): token is string {
  if (typeof token !== "string" || !TABLE_QR_TOKEN.test(token)) return false;
  const body = token.slice(1);
  const raw = Buffer.from(body, "base64url");
  // Node's decoder takes trailing bits it ignores: only the one spelling of these bytes is a code.
  return raw.length === BYTES && raw.toString("base64url") === body;
}

/** A code's digest: what a rate limit or a principal names instead of the code itself. */
export function tableQrDigest(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
