/**
 * Registry of every settings field whose stored value is a credential.
 *
 * The settings API never returns these values. `sanitizeSettings` strips each
 * one and publishes a masked preview instead (`_meta.credentials[path]`), so
 * the settings UI can confirm *which* value is stored without ever receiving
 * it. Shared by the server (sanitize + save) and the client (settings tabs),
 * so this module must stay free of server-only imports.
 */

export interface CredentialFieldMeta {
  /** A non-empty value is stored in the database. */
  set: boolean;
  /** Masked preview of the stored value; absent in demo mode. */
  hint?: string;
}

export type CredentialMetaMap = Record<string, CredentialFieldMeta>;

/**
 * Dot-paths of credential fields, grouped by the settings section that owns
 * them. Identifiers (account ids, SIDs) are included alongside outright
 * secrets: they are still account-identifying values that should not sit in
 * plain sight on a settings screen.
 */
export const CREDENTIAL_FIELD_PATHS: readonly string[] = [
  // Object storage — one block per provider, so the inactive provider's keys
  // are masked too (they are still stored, just not in use).
  "storage.r2.accountId",
  "storage.r2.accessKeyId",
  "storage.r2.secretAccessKey",
  "storage.s3.accessKeyId",
  "storage.s3.secretAccessKey",
  "storage.minio.accessKeyId",
  "storage.minio.secretAccessKey",
  "storage.digitalocean.accessKeyId",
  "storage.digitalocean.secretAccessKey",
  // Email delivery
  "email.smtp.password",
  // SMS (Twilio). The Messaging Service SID and the From number stay visible:
  // they are routing config, and the number is printed on every text anyway.
  "sms.twilio.accountSid",
  "sms.twilio.authToken",
  // G8: the generic gateway's key (the header value: a token or an API key).
  "sms.http.authHeaderValue",
];

/**
 * Credential paths of one section, relative to it. The save handler drops
 * these when blank so an untouched form never clears a stored credential (the
 * field renders empty by design — its value lives only in the masked hint).
 */
export function credentialPathsForSection(section: string): string[] {
  const prefix = `${section}.`;
  return CREDENTIAL_FIELD_PATHS.filter((path) => path.startsWith(prefix)).map(
    (path) => path.slice(prefix.length),
  );
}

function walk(
  target: Record<string, unknown>,
  path: string,
): { parent: Record<string, unknown>; key: string } | null {
  const keys = path.split(".");
  const key = keys.pop();
  if (!key) return null;

  let current: unknown = target;
  for (const segment of keys) {
    if (typeof current !== "object" || current === null) return null;
    current = (current as Record<string, unknown>)[segment];
  }
  if (typeof current !== "object" || current === null) return null;
  return { parent: current as Record<string, unknown>, key };
}

/** Read a dot-path value, or undefined when any segment is missing. */
export function readCredentialPath(
  target: Record<string, unknown>,
  path: string,
): unknown {
  const found = walk(target, path);
  return found ? found.parent[found.key] : undefined;
}

/** Set a dot-path value in place; a no-op when the parent is absent. */
export function setCredentialPath(
  target: Record<string, unknown>,
  path: string,
  value: unknown,
): void {
  const found = walk(target, path);
  if (found) found.parent[found.key] = value;
}

/** Delete a dot-path value in place; a no-op when the path is absent. */
export function deleteCredentialPath(
  target: Record<string, unknown>,
  path: string,
): void {
  const found = walk(target, path);
  if (found) delete found.parent[found.key];
}

/**
 * Replaces every credential value under `target` with `marker`, by path.
 *
 * The audit trail redacts by key-name heuristics ("password", "secret" …),
 * which would miss a provider's `accountId`. This walks the declared paths
 * instead, so what counts as a credential is decided in one place. Pass the
 * section when `target` is one section's data rather than the whole document.
 */
export function redactCredentialPaths(
  target: Record<string, unknown>,
  section?: string,
  marker = "[REDACTED]",
): Record<string, unknown> {
  const paths = section ? credentialPathsForSection(section) : CREDENTIAL_FIELD_PATHS;
  for (const path of paths) {
    const found = walk(target, path);
    if (!found) continue;
    const value = found.parent[found.key];
    if (value !== undefined && value !== null && value !== "") {
      found.parent[found.key] = marker;
    }
  }
  return target;
}
