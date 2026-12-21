import "server-only";

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { Executor } from "@/lib/pg/transaction";

/**
 * BT port wave 3: posmic's settings/tenant-secrets, cut to one shop. Posmic seals a tenant's secrets with keys from
 * `SECRETS_KEYS` and keeps them in `app.tenant_secrets`; Posify has neither, so:
 *
 * - the key is derived from `BETTER_AUTH_SECRET` (AES-256-GCM, key id `v1`), as the customer portal's tokens are;
 * - `writeTenantSecret` returns a reference that carries the sealed value itself (`sealed:v1:<base64url json>`), so no
 *   table is needed; `readTenantSecrets` opens such references.
 *
 * Digital codes (`codes.ciphertext/iv/tag/key_id`) are sealed with `sealTenantSecret` exactly as posmic does. Changing
 * `BETTER_AUTH_SECRET` makes sealed codes and endpoint secrets unreadable, as it signs everyone out.
 */

export const TENANT_SECRET_REF_PREFIX = "sealed:";

export interface SealedSecret {
  keyId: string;
  ciphertext: string;
  iv: string;
  tag: string;
}

const KEY_ID = "v1";
const TAG_BYTES = 16;

function key(): Buffer {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is not set: sealed secrets cannot be written or read.");
  return createHash("sha256").update(`posify-tenant-secrets:${secret}`).digest();
}

function aad(name: string, version: number): string {
  return `tenant-secret:${name}#${version}`;
}

function seal(plaintext: string, additional: string): SealedSecret {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(additional, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return { keyId: KEY_ID, ciphertext: ciphertext.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

function open(sealed: SealedSecret, additional: string): string {
  if (sealed.keyId !== KEY_ID) throw new Error(`Unknown secret key ${sealed.keyId}.`);
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(sealed.iv, "base64"), { authTagLength: TAG_BYTES });
  decipher.setAAD(Buffer.from(additional, "utf8"));
  decipher.setAuthTag(Buffer.from(sealed.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, "base64")), decipher.final()]).toString("utf8");
}

/** Seals `plaintext` as the shop's secret `name`#`version` (posmic's `tenantId` is ignored: one shop). */
export function sealTenantSecret(plaintext: string, secret: { tenantId?: number; name: string; version: number }): SealedSecret {
  return seal(plaintext, aad(secret.name, secret.version));
}

/** Opens a sealed value; throws on another name or version, another key, or a changed byte. */
export function openTenantSecret(sealed: SealedSecret, secret: { tenantId?: number; name: string; version: number }): { value: string; legacy: boolean } {
  return { value: open(sealed, aad(secret.name, secret.version)), legacy: false };
}

export function isTenantSecretRef(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(TENANT_SECRET_REF_PREFIX);
}

/** Seals `plaintext` under `name` and returns a reference that carries it. */
export async function writeTenantSecret(_executor: Executor, name: string, plaintext: string): Promise<string> {
  const sealed = seal(plaintext, aad(name, 1));
  const body = Buffer.from(JSON.stringify({ name, ...sealed }), "utf8").toString("base64url");
  return `${TENANT_SECRET_REF_PREFIX}${KEY_ID}:${body}`;
}

/** The plain values of the references given (a reference that does not open is left out). */
export async function readTenantSecrets(refs: readonly string[], _executor?: Executor): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const ref of refs) {
    if (!isTenantSecretRef(ref)) continue;
    try {
      const body = ref.slice(TENANT_SECRET_REF_PREFIX.length).split(":").slice(1).join(":");
      const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SealedSecret & { name: string };
      out.set(ref, open(parsed, aad(parsed.name, 1)));
    } catch {
      // a reference sealed under another key: left out, as posmic leaves a missing row out
    }
  }
  return out;
}
