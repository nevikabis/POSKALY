import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * D-871 (POS-167; posmic packages/core/src/hotel/guests/guest-paper-links.ts): the link that opens one paper of a guest: the
 * paper and the second it dies, signed with the app's secret for one person. It names no stored object and opens nothing by
 * itself: the route that serves it needs that person there, still holding `hotel.guest_ids`. (Posify has one shop: the tenant is
 * always 1, kept so the signed text is posmic's.)
 */

export const GUEST_PAPER_LINK_SECONDS = 120;

/** Whom a link is for: the person and the business they are in. */
export interface GuestPaperLinkHolder {
  tenantId: number;
  userId: string;
}

function sign(documentId: string, expires: number, holder: GuestPaperLinkHolder): string {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is not set");
  return createHmac("sha256", secret).update(`hotel-guest-document:${documentId}.${expires}.${holder.tenantId}.${holder.userId}`).digest("base64url");
}

export function guestPaperToken(documentId: string, holder: GuestPaperLinkHolder, now = new Date()): { token: string; expiresAt: Date } {
  const expires = Math.floor(now.getTime() / 1000) + GUEST_PAPER_LINK_SECONDS;
  return { token: `${documentId}.${expires}.${sign(documentId, expires, holder)}`, expiresAt: new Date(expires * 1000) };
}

/** The paper a token opens for this person now; null for any other token. */
export function readGuestPaperToken(token: string, holder: GuestPaperLinkHolder, now = new Date()): string | null {
  const match = /^([0-9a-f]{24})\.(\d{10})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return null;
  const expires = Number(match[2]);
  const given = Buffer.from(match[3]!);
  const right = Buffer.from(sign(match[1]!, expires, holder));
  if (given.length !== right.length || !timingSafeEqual(given, right)) return null;
  return expires * 1000 > now.getTime() ? match[1]! : null;
}
