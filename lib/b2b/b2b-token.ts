import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
const getEnv = (name: string): string | undefined => process.env[name];
import type { PortalCodeChannel } from "@/lib/pg/schema";

/**
 * CG3 W3-T10 (COM-B3): a B2B buyer's session, held in an http-only cookie of the business's B2B pages.
 *
 * The seal is AES-256-GCM under a key derived from the server's secret and a purpose of its own, so a token of the
 * customer page (`s1…`) or a staff-made link never opens here and the reverse. The payload is JSON:
 *
 * - `t` the business, checked against the request's business by every service;
 * - `a` the address that was typed at sign-in (a contact of two companies has one session for both: `a` names the
 *   person, `u` the account in use);
 * - `u` the portal user in use, or null while the person still has to choose an account;
 * - `v` that portal user's `token_version` (turning a user off ends the session);
 * - `e` the second it expires. Not renewed: a buyer signs in again after it.
 */

export const B2B_SESSION_HOURS = 12;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const PREFIX = "b1";
const PURPOSE = "posify-b2b-session:v1";

export interface B2bSessionToken {
  tenantId: number;
  address: { channel: PortalCodeChannel; value: string };
  portalUserId: string | null;
  version: number;
  expiresAt: Date;
}

function key(): Buffer | null {
  const secret = getEnv("BETTER_AUTH_SECRET")?.trim();
  return secret ? createHash("sha256").update(`${PURPOSE}:${secret}`, "utf8").digest() : null;
}

export function createB2bSessionToken(input: Omit<B2bSessionToken, "expiresAt">, now = new Date()): string | null {
  const k = key();
  if (!k) return null;
  const payload = JSON.stringify({ t: input.tenantId, a: input.address, u: input.portalUserId, v: input.version, e: Math.floor(now.getTime() / 1000) + B2B_SESSION_HOURS * 3600 });
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", k, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(PURPOSE, "utf8"));
  return `${PREFIX}${Buffer.concat([iv, cipher.update(payload, "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64url")}`;
}

export function readB2bSessionToken(token: unknown, now = new Date()): B2bSessionToken | null {
  if (typeof token !== "string" || !token.startsWith(PREFIX) || token.length > 800) return null;
  const body = token.slice(PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(body)) return null;
  const k = key();
  if (!k) return null;
  const raw = Buffer.from(body, "base64url");
  if (raw.length <= IV_BYTES + TAG_BYTES || raw.toString("base64url") !== body) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", k, raw.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(PURPOSE, "utf8"));
    decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
    const json = JSON.parse(Buffer.concat([decipher.update(raw.subarray(IV_BYTES, raw.length - TAG_BYTES)), decipher.final()]).toString("utf8")) as {
      t?: unknown; a?: { channel?: unknown; value?: unknown }; u?: unknown; v?: unknown; e?: unknown;
    };
    const expiresAt = typeof json.e === "number" ? new Date(json.e * 1000) : null;
    const channel = json.a?.channel;
    if (!expiresAt || now >= expiresAt) return null;
    if (typeof json.t !== "number" || json.t <= 0 || (channel !== "sms" && channel !== "email") || typeof json.a?.value !== "string") return null;
    if (json.u !== null && !(typeof json.u === "string" && /^[0-9a-f]{24}$/.test(json.u))) return null;
    if (typeof json.v !== "number" || !Number.isInteger(json.v) || json.v < 0) return null;
    return { tenantId: json.t, address: { channel, value: json.a.value }, portalUserId: json.u as string | null, version: json.v, expiresAt };
  } catch {
    return null;
  }
}

/** The cookie a business's B2B session is kept in: one a business. */
export function b2bSessionCookieName(handle: string): string {
  return `posify_b2b_${handle.toLowerCase().replace(/[^a-z0-9-]/g, "")}`;
}

/** Where the browser sends it: the B2B portal's routes only. */
export const B2B_SESSION_COOKIE_PATH = "/api/v1/public/b2b";
