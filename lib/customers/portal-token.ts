import "server-only";

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * The links a customer opens signed out (docs/CRM_PLAN.md D8, P45, P46),
 * sealed as the unsubscribe link is (lib/marketing/unsubscribe-token.ts):
 *
 * - **Their own page** (`/c/<token>`): the customer, their
 *   `portal_token_version` and the day the link ends, 90 days on. "Revoke old
 *   links" on the customer's page raises the version, and every link made
 *   before it opens as nothing. Every receipt or message that carries
 *   `{portal_link}` carries a fresh one.
 * - **The feedback page** (`/f/<token>`): one sale and the day the link
 *   ends, 30 days on. The sale names its customer, so nothing else is in it.
 *
 * Sealed, not signed (AES-256-GCM): the ids never sit in the clear in a text
 * message, a mail client's history or a log, and changing one byte makes it
 * open as nothing. Each kind has its own key, derived from
 * `BETTER_AUTH_SECRET` for that job alone and bound in as associated data, so
 * neither opens as the other, nor as an unsubscribe link.
 *
 * The contents are packed as bytes (an id is 12, a day is 4), so a link in a
 * text stays short: about 70 characters with the address. No dots in it: the
 * locale proxy skips any path that looks like a file.
 */

const IV_BYTES = 12;
const TAG_BYTES = 16;
const ID_PATTERN = /^[0-9a-f]{24}$/;
const DAY_MS = 86_400_000;

/** How long a link to the customer's own page works (D8). */
export const PORTAL_LINK_DAYS = 90;
/** How long a feedback link works: long enough for a customer who reads their texts late. */
export const FEEDBACK_LINK_DAYS = 30;

interface Seal {
  /** Marks the kind, so a version 2 can be told apart later. */
  prefix: string;
  purpose: string;
}

const PORTAL: Seal = { prefix: "c1", purpose: "posify-customer-portal:v1" };
const FEEDBACK: Seal = { prefix: "f1", purpose: "posify-customer-feedback:v1" };

function sealingKey(seal: Seal): Buffer | null {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || !secret.trim()) return null;
  return createHash("sha256").update(`${seal.purpose}:${secret}`, "utf8").digest();
}

function sealBytes(seal: Seal, payload: Buffer): string | null {
  const key = sealingKey(seal);
  if (!key) return null;
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(seal.purpose, "utf8"));
  const sealed = Buffer.concat([cipher.update(payload), cipher.final()]);
  return seal.prefix + Buffer.concat([iv, sealed, cipher.getAuthTag()]).toString("base64url");
}

function openBytes(seal: Seal, token: unknown): Buffer | null {
  if (typeof token !== "string" || !token.startsWith(seal.prefix) || token.length > 200) return null;
  const body = token.slice(seal.prefix.length);
  if (!/^[A-Za-z0-9_-]+$/.test(body)) return null;
  const key = sealingKey(seal);
  if (!key) return null;
  const raw = Buffer.from(body, "base64url");
  // Only the token as it was made: a decoder drops stray trailing characters, so `<token>x` would open too.
  if (raw.length <= IV_BYTES + TAG_BYTES || raw.toString("base64url") !== body) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(seal.purpose, "utf8"));
    decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
    return Buffer.concat([decipher.update(raw.subarray(IV_BYTES, raw.length - TAG_BYTES)), decipher.final()]);
  } catch {
    // A forged, truncated or re-keyed token: it opens as nothing.
    return null;
  }
}

/** Whole days since the epoch: when a link ends, to the day, in 4 bytes. */
function dayOf(at: Date): number {
  return Math.floor(at.getTime() / DAY_MS);
}

function cleanId(value: unknown): string | null {
  const id = String(value ?? "").toLowerCase();
  return ID_PATTERN.test(id) ? id : null;
}

export interface PortalTarget {
  customerId: string;
  /** The customer's `portal_token_version` when the link was made. */
  version: number;
}

export interface OpenedPortalToken extends PortalTarget {
  /** The first instant the link no longer works. */
  expiresAt: Date;
}

/**
 * A link to this customer's own page, working for `PORTAL_LINK_DAYS` from
 * `now`, or null with no secret to seal it with. A fresh one each call.
 */
export function createPortalToken(target: PortalTarget, now = new Date()): string | null {
  const id = cleanId(target.customerId);
  if (!id || !Number.isInteger(target.version) || target.version < 0 || target.version > 0xffffffff) return null;
  const payload = Buffer.alloc(20);
  Buffer.from(id, "hex").copy(payload, 0);
  payload.writeUInt32BE(target.version, 12);
  payload.writeUInt32BE(dayOf(now) + PORTAL_LINK_DAYS + 1, 16);
  return sealBytes(PORTAL, payload);
}

/** What a page link was made for, or null: not one, or past its day. The version is the caller's to check. */
export function readPortalToken(token: unknown, now = new Date()): OpenedPortalToken | null {
  const payload = openBytes(PORTAL, token);
  if (!payload || payload.length !== 20) return null;
  const expiresAt = new Date(payload.readUInt32BE(16) * DAY_MS);
  if (now >= expiresAt) return null;
  return { customerId: payload.subarray(0, 12).toString("hex"), version: payload.readUInt32BE(12), expiresAt };
}

/** A feedback link for one sale, working for `FEEDBACK_LINK_DAYS` from `now`, or null with no secret. */
export function createFeedbackToken(saleId: string, now = new Date()): string | null {
  const id = cleanId(saleId);
  if (!id) return null;
  const payload = Buffer.alloc(16);
  Buffer.from(id, "hex").copy(payload, 0);
  payload.writeUInt32BE(dayOf(now) + FEEDBACK_LINK_DAYS + 1, 12);
  return sealBytes(FEEDBACK, payload);
}

/** The sale a feedback link is for, or null: not one, or past its day. */
export function readFeedbackToken(token: unknown, now = new Date()): { saleId: string; expiresAt: Date } | null {
  const payload = openBytes(FEEDBACK, token);
  if (!payload || payload.length !== 16) return null;
  const expiresAt = new Date(payload.readUInt32BE(12) * DAY_MS);
  if (now >= expiresAt) return null;
  return { saleId: payload.subarray(0, 12).toString("hex"), expiresAt };
}
