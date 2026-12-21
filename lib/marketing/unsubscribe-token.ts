import "server-only";

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { CONSENT_CHANNELS, type ConsentChannel } from "@/lib/marketing/marketing-values";

/**
 * The unsubscribe link under every offer (docs/CRM_PLAN.md P17), ported from
 * the sibling online-shop app's `lib/customers/unsubscribe-token.ts`. Here it
 * carries a customer and a channel, not an address: posify sends offers only
 * to customers it keeps.
 *
 * - **Nothing is stored.** The link holds what it is for; opening it needs no
 *   table and no row per email.
 * - **Sealed, not merely signed** (AES-256-GCM): the customer's id never sits
 *   in the clear in a URL a mail client, a proxy or a log may keep, and the
 *   GCM tag makes it unforgeable: change one byte and it opens as nothing.
 * - **One purpose.** The key is derived from `BETTER_AUTH_SECRET` for this
 *   job alone and the purpose is bound in as associated data, so no other
 *   token made from the same secret opens here.
 *
 * It does not expire: an unsubscribe link has to work for as long as the
 * email that carried it may be read. Rotating `BETTER_AUTH_SECRET` retires
 * every one at once, as it does every session.
 *
 * No dots in it: the locale proxy skips any path that looks like a file, and
 * the token is a path segment of the unsubscribe page.
 */

/** Marks a sealed token, so a version 2 can be told apart later. */
const TOKEN_PREFIX = "u1";
const PURPOSE = "posify-marketing-unsubscribe:v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const ID_PATTERN = /^[0-9a-f]{24}$/;

export interface UnsubscribeTarget {
  customerId: string;
  channel: ConsentChannel;
}

function sealingKey(): Buffer | null {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || !secret.trim()) return null;
  return createHash("sha256").update(`${PURPOSE}:${secret}`, "utf8").digest();
}

/**
 * A sealed token for this customer's offers on `channel`, or null when there
 * is no secret to seal it with (the app signs nobody in without one either).
 * A fresh one each call: nothing ties two messages' links together.
 */
export function createUnsubscribeToken(target: UnsubscribeTarget): string | null {
  const id = String(target.customerId ?? "").toLowerCase();
  const key = sealingKey();
  if (!ID_PATTERN.test(id) || !CONSENT_CHANNELS.includes(target.channel) || !key) return null;
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(PURPOSE, "utf8"));
  const sealed = Buffer.concat([cipher.update(`${target.channel}:${id}`, "utf8"), cipher.final()]);
  return TOKEN_PREFIX + Buffer.concat([iv, sealed, cipher.getAuthTag()]).toString("base64url");
}

/** What a sealed token was made for, or null for anything else. */
export function readUnsubscribeToken(token: unknown): UnsubscribeTarget | null {
  if (typeof token !== "string" || !token.startsWith(TOKEN_PREFIX) || token.length > 200) return null;
  const body = token.slice(TOKEN_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(body)) return null;
  const key = sealingKey();
  if (!key) return null;
  const raw = Buffer.from(body, "base64url");
  if (raw.length <= IV_BYTES + TAG_BYTES) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(PURPOSE, "utf8"));
    decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
    const text = Buffer.concat([decipher.update(raw.subarray(IV_BYTES, raw.length - TAG_BYTES)), decipher.final()]).toString("utf8");
    const [channel, customerId] = text.split(":");
    if (!CONSENT_CHANNELS.includes(channel as ConsentChannel) || !ID_PATTERN.test(customerId ?? "")) return null;
    return { channel: channel as ConsentChannel, customerId: customerId! };
  } catch {
    // A forged, truncated or re-keyed token: it opens as nothing.
    return null;
  }
}
