/**
 * Audit Logging Utility
 * Helper functions for creating audit log entries
 *
 * Usage:
 * ```typescript
 * // In an API route
 * const auditContext = createAuditContext(request, session);
 * await auditUpdate(auditContext, "user", userId, oldData, newData);
 * ```
 */

import { NextRequest } from "next/server";
import type { AuditAction, AuditResource } from "@/config/audit.config";
import { resolveClientIp } from "@/lib/api/client-ip";
import { pgErrorCode } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { auditLogs, users } from "@/lib/pg/schema/identity";
import type { Executor } from "@/lib/pg/transaction";
import { redactCredentialPaths } from "@/lib/settings/credential-fields";
import { SUMMARY_KEY_PATTERN, type SummaryValues } from "@/lib/activity-log/summary";

/** One row of the activity log (`audit_logs`), as `audit()` wrote it. */
export type AuditLogRow = typeof auditLogs.$inferSelect;

/**
 * Context for audit operations
 * Contains information about who is performing the action
 */
export interface AuditContext {
  request?: NextRequest;
  /**
   * Where the change came from when there is no Next request to read it off:
   * Better Auth's hooks see the request's facts, not the request.
   */
  origin?: { ip?: string; requestId?: string; method?: string; path?: string; userAgent?: string };
  userId?: string;
  userEmail?: string;
  /** "owner", the role's slug, or "system" for work nobody clicked. */
  userRole?: string;
}

/**
 * Parameters for creating an audit log entry
 */
interface AuditParams {
  action: AuditAction;
  resource: AuditResource;
  resourceId?: string;
  resourceName?: string;
  changes?: {
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
    fields?: string[];
    /** The English sentence: what search reads, and what an unknown key falls back to. */
    summary?: string;
    /** The same sentence as a message under `activityLog.summaries.`, shown in the reader's language. */
    summaryKey?: string;
    summaryValues?: SummaryValues;
  };
  metadata?: Record<string, unknown>;
  success?: boolean;
  errorMessage?: string;
}

/**
 * Fields that should be redacted from audit logs.
 *
 * These match anywhere in a field name (case-insensitive). They are specific
 * enough that a stray hit costs little, and a substring is what catches the
 * names nobody thought to list (`appsecret`, `resetPasswordToken`).
 */
const SENSITIVE_FIELD_PATTERNS = [
  "password",
  "secret",
  "token",
  "apikey",
  "api_key",
  "accesskey",
  "access_key",
  "privatekey",
  "private_key",
  "credential",
  "bearer",
  "jwt",
  "webhook_secret",
  "webhooksecret",
  "client_secret",
  "clientsecret",
  "encryption_key",
  "encryptionkey",
];

/**
 * Two-word names, matched on the words rather than the spelling, so `x-api-key`
 * and `api key` are caught as well as `apiKey` and `api_key`.
 */
const SENSITIVE_WORD_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["api", "key"],
  ["access", "key"],
  ["private", "key"],
  ["encryption", "key"],
  ["client", "secret"],
  ["webhook", "secret"],
];

/** The words of a field name: `authToken`, `auth_token` and `x-auth-token` are auth + token. */
function fieldWords(fieldName: string): string[] {
  return fieldName
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** What makes a name containing "session" a credential rather than a setting. */
const SESSION_CREDENTIAL_WORDS = new Set(["id", "token", "cookie", "secret", "key"]);

/**
 * Check if a field name is sensitive
 *
 * `auth`, `session` and `cookie` are not in the list above, because as plain
 * substrings they hid `author`, `authority`, a session's lifetime and a cookie
 * banner's switch — and "who changed the session length, and to what" is a
 * question the log has to be able to answer. They are matched as words instead:
 * `auth` and `authorization` on their own, a session's id, token, cookie or
 * secret (not its length), and a name that ends in `cookie`.
 */
function isSensitiveField(fieldName: string): boolean {
  const lowerName = fieldName.toLowerCase();
  if (SENSITIVE_FIELD_PATTERNS.some((pattern) => lowerName.includes(pattern))) {
    return true;
  }

  const words = fieldWords(fieldName);
  if (
    words.some(
      (word) => word === "auth" || word === "authorization" || word === "authorisation"
    )
  ) {
    return true;
  }
  if (
    SENSITIVE_WORD_PAIRS.some(([first, second]) =>
      words.some((word, index) => word === first && words[index + 1] === second)
    )
  ) {
    return true;
  }
  if (words.some((word) => word === "session" || word === "sessions")) {
    return words.length === 1 || words.some((word) => SESSION_CREDENTIAL_WORDS.has(word));
  }
  const last = words[words.length - 1];
  return last === "cookie" || last === "cookies";
}

/**
 * Recursively sanitize an object by redacting sensitive fields
 */
function sanitizeForAudit(
  obj: Record<string, unknown>
): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(obj)) {
    if (isSensitiveField(key)) {
      sanitized[key] = "[REDACTED]";
    } else if (value === null || value === undefined) {
      sanitized[key] = value;
    } else if (Array.isArray(value)) {
      sanitized[key] = value.map((item) =>
        typeof item === "object" && item !== null
          ? sanitizeForAudit(item as Record<string, unknown>)
          : item
      );
    } else if (typeof value === "object") {
      sanitized[key] = sanitizeForAudit(value as Record<string, unknown>);
    } else {
      sanitized[key] = value;
    }
  }

  return sanitized;
}

/**
 * What one request has already worked out for its audit rows.
 *
 * Keyed on the request object, which every `audit()` call in a request shares,
 * so it needs no scope opened by the route. (`requestMemo` would not do: it
 * only memoizes inside `withRequestScope`.)
 */
interface RequestAuditState {
  /** Stands in for a missing `x-request-id`, so a request's rows share one id. */
  requestId?: string;
}

const requestAuditStates = new WeakMap<object, RequestAuditState>();

function requestAuditState(scope: object): RequestAuditState {
  let state = requestAuditStates.get(scope);
  if (!state) {
    state = {};
    requestAuditStates.set(scope, state);
  }
  return state;
}

/**
 * Extract metadata from a Next.js request
 */
function extractRequestMetadata(
  request?: NextRequest
): Record<string, string> {
  if (!request) return {};

  const ip = resolveClientIp(request.headers) ?? "unknown";
  const state = requestAuditState(request);

  return {
    ip,
    userAgent: request.headers.get("user-agent") || "unknown",
    // Nothing upstream sets `x-request-id`. A fresh id per row would make the id
    // useless for what it is for: telling which rows one request wrote.
    requestId:
      request.headers.get("x-request-id") ||
      (state.requestId ??= crypto.randomUUID()),
    method: request.method,
    path: request.nextUrl.pathname,
  };
}

/**
 * Calculate the difference between two objects
 * Returns an array of field names that have different values
 */
function diffObjects(
  before: Record<string, unknown>,
  after: Record<string, unknown>
): string[] {
  const fields = new Set<string>();
  const allKeys = new Set([...Object.keys(before), ...Object.keys(after)]);

  for (const key of allKeys) {
    const beforeVal = JSON.stringify(before[key]);
    const afterVal = JSON.stringify(after[key]);

    if (beforeVal !== afterVal) {
      fields.add(key);
    }
  }

  return Array.from(fields);
}

/** The role a session's user is logged under: "owner" outranks the role's slug. */
export function auditRoleOf(
  user: { isOwner?: boolean | null; roleSlug?: string | null } | null | undefined,
): string | undefined {
  if (!user) return undefined;
  if (user.isOwner) return "owner";
  return user.roleSlug ?? undefined;
}

/**
 * Create an audit context from a request and session
 */
export function createAuditContext(
  request: NextRequest,
  session?: {
    user?: { id?: string; email?: string; isOwner?: boolean | null; roleSlug?: string | null };
  } | null,
): AuditContext {
  return {
    request,
    userId: session?.user?.id,
    userEmail: session?.user?.email,
    userRole: auditRoleOf(session?.user),
  };
}

/**
 * Audit context for work nobody clicked — a cron sweep, a webhook, a queue
 * worker. There is no request and no session, and attributing the change to
 * whichever user happened to trigger the chain would be a lie in the timeline.
 */
export function createSystemAuditContext(): AuditContext {
  return { userId: "system", userRole: "system" };
}

/**
 * Main audit function - creates an audit log entry
 * This is the core function that all other audit functions use
 */
export async function audit(
  context: AuditContext,
  params: AuditParams,
  /** BT port: write the row in the caller's transaction (posmic's `{ tx }`); a failure then fails the transaction. */
  options: { tx?: Executor } = {},
): Promise<AuditLogRow | null> {
  try {
    const {
      action,
      resource,
      resourceId,
      resourceName,
      changes,
      metadata,
      success = true,
      errorMessage,
    } = params;

    const { request, userId, userEmail, userRole } = context;
    const requestMeta = request ? extractRequestMetadata(request) : (context.origin ?? {});

    // Sanitize changes to remove sensitive data
    const sanitizedChanges = changes
      ? {
          before: changes.before
            ? sanitizeForAudit(withoutClinicalProfile(resource, changes.before))
            : undefined,
          after: changes.after ? sanitizeForAudit(withoutClinicalProfile(resource, changes.after)) : undefined,
          fields: changes.fields,
          summary: changes.summary,
          ...(changes.summaryKey && SUMMARY_KEY_PATTERN.test(changes.summaryKey)
            ? {
                summaryKey: changes.summaryKey,
                summaryValues: changes.summaryValues
                  ? (sanitizeForAudit(changes.summaryValues) as SummaryValues)
                  : undefined,
              }
            : {}),
        }
      : undefined;

    const row = {
      action,
      resource,
      resourceId: textOrNull(resourceId),
      resourceName: textOrNull(resourceName),
      // Only a real user's id: `createSystemAuditContext` names its actor
      // "system", which the ObjectId field refused — and a refused write is
      // swallowed below, so every entry made by a cron, a webhook or the
      // carrier cascade silently never reached the timeline.
      userId: isValidId(userId) ? userId : null,
      userEmail: textOrNull(userEmail),
      userRole: textOrNull(userRole),
      changesBefore: sanitizedChanges?.before ?? null,
      changesAfter: sanitizedChanges?.after ?? null,
      changesFields: sanitizedChanges?.fields?.map(String) ?? null,
      changesSummary: textOrNull(sanitizedChanges?.summary),
      changesSummaryKey: textOrNull(sanitizedChanges?.summaryKey),
      changesSummaryValues: sanitizedChanges?.summaryValues ?? null,
      metadata: {
        ...requestMeta,
        ...metadata,
      },
      success,
      errorMessage: textOrNull(errorMessage),
    } satisfies typeof auditLogs.$inferInsert;
    if (options.tx) {
      const [created] = await options.tx.insert(auditLogs).values(row).returning();
      return created ?? null;
    }
    return await insertAuditRow(row);
  } catch (error) {
    // Log error but don't throw - audit logging should not break the main flow
    console.error("[Audit] Failed to create audit log:", error);
    return null;
  }
}

/**
 * The same entry written in the caller's transaction (`tx`): it commits with
 * the change it records or not at all, and failing to write it fails the
 * change. For an entry that must never be lost (who approved a void with
 * their PIN). An id with no account behind it is left off the row first, as
 * `insertAuditRow` does after the fact: inside a transaction a refused insert
 * cannot be tried again.
 */
export async function auditInTransaction(
  tx: Executor,
  context: AuditContext,
  params: AuditParams
): Promise<AuditLogRow> {
  const row = auditRowOf(context, params);
  if (row.userId) {
    const [account] = await tx.select({ id: users.id }).from(users).where(eq(users.id, row.userId)).limit(1);
    if (!account) row.userId = null;
  }
  const [created] = await tx.insert(auditLogs).values(row).returning();
  if (!created) throw new Error(`[Audit] The ${params.resource} entry was not written`);
  return created;
}

/**
 * Clinic port C (posmic CLN-C, D-943): a customer's allergies and a clinic's patient card (lib/customers/patient-profile.ts) are
 * clinical data, never kept in the Activity log. The row keeps that the profile changed (`fields` is worked out before), and
 * each such key that holds something reads "[clinical]".
 */
const CLINICAL_PROFILE_KEYS = ["allergies", "dateOfBirth", "sex", "bloodGroup", "conditions", "emergencyName", "emergencyPhone"] as const;

export function withoutClinicalProfile(resource: AuditResource, values: Record<string, unknown>): Record<string, unknown> {
  const profile = values.profile;
  if (resource !== "customer" || profile === null || typeof profile !== "object" || Array.isArray(profile)) return values;
  const kept: Record<string, unknown> = { ...(profile as Record<string, unknown>) };
  for (const key of CLINICAL_PROFILE_KEYS) if (kept[key] !== undefined && kept[key] !== null && kept[key] !== "") kept[key] = "[clinical]";
  return { ...values, profile: kept };
}

/** The row an entry is written as: the changes and the request's facts, sensitive fields redacted. */
function auditRowOf(context: AuditContext, params: AuditParams): typeof auditLogs.$inferInsert {
  const {
    action,
    resource,
    resourceId,
    resourceName,
    changes,
    metadata,
    success = true,
    errorMessage,
  } = params;

  const { request, userId, userEmail, userRole } = context;
  const requestMeta = request ? extractRequestMetadata(request) : (context.origin ?? {});

  // Sanitize changes to remove sensitive data
  const sanitizedChanges = changes
    ? {
        before: changes.before
          ? sanitizeForAudit(withoutClinicalProfile(resource, changes.before))
          : undefined,
        after: changes.after ? sanitizeForAudit(withoutClinicalProfile(resource, changes.after)) : undefined,
        fields: changes.fields,
        summary: changes.summary,
        ...(changes.summaryKey && SUMMARY_KEY_PATTERN.test(changes.summaryKey)
          ? {
              summaryKey: changes.summaryKey,
              summaryValues: changes.summaryValues
                ? (sanitizeForAudit(changes.summaryValues) as SummaryValues)
                : undefined,
            }
          : {}),
      }
    : undefined;

  return {
    action,
    resource,
    resourceId: textOrNull(resourceId),
    resourceName: textOrNull(resourceName),
    // Only a real user's id: `createSystemAuditContext` names its actor
    // "system", which the ObjectId field refused — and a refused write is
    // swallowed by `audit()`, so every entry made by a cron, a webhook or the
    // carrier cascade silently never reached the timeline.
    userId: isValidId(userId) ? userId : null,
    userEmail: textOrNull(userEmail),
    userRole: textOrNull(userRole),
    changesBefore: sanitizedChanges?.before ?? null,
    changesAfter: sanitizedChanges?.after ?? null,
    changesFields: sanitizedChanges?.fields?.map(String) ?? null,
    changesSummary: textOrNull(sanitizedChanges?.summary),
    changesSummaryKey: textOrNull(sanitizedChanges?.summaryKey),
    changesSummaryValues: sanitizedChanges?.summaryValues ?? null,
    metadata: {
      ...requestMeta,
      ...metadata,
    },
    success,
    errorMessage: textOrNull(errorMessage),
  };
}

/** A text column's value, as mongoose cast it: a string, or nothing. */
function textOrNull(value: unknown): string | null {
  return value === undefined || value === null ? null : String(value);
}

/**
 * Write the row. MongoDB kept any well-formed user id; here `user_id` is a
 * foreign key, and an id with no account behind it (a stale session, an
 * account removed meanwhile) would have the row refused — and, swallowed by
 * `audit()`, lost. Such a row is kept without the id: the email and role
 * still name who acted.
 */
async function insertAuditRow(row: typeof auditLogs.$inferInsert): Promise<AuditLogRow | null> {
  try {
    const [created] = await db.insert(auditLogs).values(row).returning();
    return created ?? null;
  } catch (error) {
    if (!row.userId || pgErrorCode(error) !== "23503") throw error;
    const [created] = await db.insert(auditLogs).values({ ...row, userId: null }).returning();
    return created ?? null;
  }
}

// ============================================
// Convenience Functions for Common Operations
// ============================================

/**
 * Audit a CREATE action
 */
export async function auditCreate(
  context: AuditContext,
  resource: AuditResource,
  resourceId: string,
  data: Record<string, unknown>,
  resourceName?: string
): Promise<AuditLogRow | null> {
  return audit(context, {
    action: "CREATE",
    resource,
    resourceId,
    resourceName,
    changes: {
      after: data,
      summary: `Created ${resource}${resourceName ? `: ${resourceName}` : ""}`,
    },
  });
}

/**
 * Audit an UPDATE action
 */
export async function auditUpdate(
  context: AuditContext,
  resource: AuditResource,
  resourceId: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  resourceName?: string
): Promise<AuditLogRow | null> {
  const fields = diffObjects(before, after);

  // Skip audit if nothing actually changed
  if (fields.length === 0) {
    return null;
  }

  return audit(context, {
    action: "UPDATE",
    resource,
    resourceId,
    resourceName,
    changes: {
      before,
      after,
      fields,
      summary: `Updated ${resource} fields: ${fields.join(", ")}`,
    },
  });
}

/**
 * Audit a DELETE action
 */
export async function auditDelete(
  context: AuditContext,
  resource: AuditResource,
  resourceId: string,
  data?: Record<string, unknown>,
  resourceName?: string
): Promise<AuditLogRow | null> {
  return audit(context, {
    action: "DELETE",
    resource,
    resourceId,
    resourceName,
    changes: data
      ? {
          before: data,
          summary: `Deleted ${resource}${resourceName ? `: ${resourceName}` : ""}`,
        }
      : undefined,
  });
}

/**
 * Audit a role change
 */
export async function auditRoleChange(
  context: AuditContext,
  userId: string,
  oldRole: string,
  newRole: string,
  userEmail?: string
): Promise<AuditLogRow | null> {
  return audit(context, {
    action: "ROLE_CHANGE",
    resource: "user",
    resourceId: userId,
    resourceName: userEmail,
    changes: {
      before: { role: oldRole },
      after: { role: newRole },
      fields: ["role"],
      summary: `Changed user role from "${oldRole}" to "${newRole}"`,
    },
  });
}

/**
 * Audit settings changes
 */
export async function auditSettingsChange(
  context: AuditContext,
  section: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>
): Promise<AuditLogRow | null> {
  // Diff on the real values so a rotated secret still lists its field; the
  // stored copies are redacted by credential path, on top of the key-name
  // heuristic `audit()` applies to everything.
  const fields = diffObjects(before, after);

  // Skip audit if nothing actually changed
  if (fields.length === 0) {
    return null;
  }

  const scope = section === "multiple" ? undefined : section;
  return audit(context, {
    action: "SETTINGS_CHANGE",
    resource: "settings",
    resourceId: section,
    resourceName: `Settings: ${section}`,
    changes: {
      before: redactCredentialPaths(structuredClone(before), scope),
      after: redactCredentialPaths(structuredClone(after), scope),
      fields,
      summary: `Updated ${section} settings: ${fields.join(", ")}`,
    },
  });
}
