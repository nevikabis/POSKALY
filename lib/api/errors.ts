import { NextResponse } from "next/server";

/**
 * Custom API Error Classes
 * Provides structured error handling for API endpoints
 */

export class ApiError extends Error {
  public readonly statusCode: number;
  public code: string;
  /**
   * Structured payload echoed to the client alongside the message. The channel
   * exists for errors a UI has to *act* on rather than just display — a
   * conflict that must name which items collided, say. `ValidationError`'s
   * `errors` map cannot carry an array, and it answers 400 where a conflict
   * needs 409.
   */
  public details?: Record<string, unknown>;
  /** Extra response headers, e.g. `Retry-After` on a refusal that names a wait. */
  public headers?: Record<string, string>;

  constructor(message: string, statusCode: number = 400, code?: string) {
    super(message);
    this.name = "ApiError";
    this.statusCode = statusCode;
    this.code = code || "API_ERROR";
    Error.captureStackTrace(this, this.constructor);
  }
}

export class ValidationError extends ApiError {
  public readonly errors: Record<string, string[]>;

  constructor(errors: Record<string, string[]> | string) {
    const message =
      typeof errors === "string"
        ? errors
        : "Validation failed: " + Object.keys(errors).join(", ");
    super(message, 400, "VALIDATION_ERROR");
    this.name = "ValidationError";
    this.errors = typeof errors === "string" ? { _error: [errors] } : errors;
  }
}

/**
 * A malformed id, answered as a value that cannot be cast is: 400 "Invalid
 * value for <path>". PostgreSQL keeps ids as text, so a wrong one matches
 * nothing instead of failing; a service checks the id and throws this.
 */
export function invalidValueError(path: string): ValidationError {
  const error = new ValidationError({ [path]: [`Invalid value for ${path}`] });
  error.message = `Invalid value for ${path}`;
  return error;
}

export class AuthenticationError extends ApiError {
  constructor(message: string = "Authentication required") {
    super(message, 401, "AUTHENTICATION_ERROR");
    this.name = "AuthenticationError";
  }
}

export class AuthorizationError extends ApiError {
  constructor(
    message: string = "You do not have permission to perform this action"
  ) {
    super(message, 403, "AUTHORIZATION_ERROR");
    this.name = "AuthorizationError";
  }
}

export class NotFoundError extends ApiError {
  constructor(resource: string = "Resource") {
    super(`${resource} not found`, 404, "NOT_FOUND");
    this.name = "NotFoundError";
  }
}

export class ConflictError extends ApiError {
  constructor(
    message: string = "Resource already exists",
    details?: Record<string, unknown>,
  ) {
    super(message, 409, "CONFLICT");
    this.name = "ConflictError";
    if (details) this.details = details;
  }
}

export class RateLimitError extends ApiError {
  public readonly retryAfter: number;

  constructor(message: string = "Too many requests", retryAfter: number = 60) {
    super(message, 429, "RATE_LIMIT_EXCEEDED");
    this.name = "RateLimitError";
    this.retryAfter = retryAfter;
  }
}

export class ServiceUnavailableError extends ApiError {
  public readonly retryAfter?: number;

  constructor(
    message: string = "Service temporarily unavailable",
    retryAfter?: number,
    code: string = "SERVICE_UNAVAILABLE",
  ) {
    super(message, 503, code);
    this.name = "ServiceUnavailableError";
    this.retryAfter = retryAfter;
  }
}

/**
 * Error handler utility for API routes
 * Returns a proper NextResponse for API routes
 */
/**
 * A value that could not be cast to its field's type, named by its path
 * (lib/settings/settings-schema.ts `SettingsCastError`). Duck-typed on
 * purpose: this module is shared with client code, so it must not import the
 * modules that throw it.
 */
type CastErrorLike = { name: "CastError"; path: string };

function isCastError(error: unknown): error is CastErrorLike {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "CastError" &&
    typeof (error as { path?: unknown }).path === "string"
  );
}

/**
 * A PostgreSQL error as the `pg` driver reports it: the server's SQLSTATE and
 * severity, and for a constraint the table, column or constraint it hit.
 * Duck-typed like the cast error above, for the same reason.
 */
type PgErrorLike = {
  code: string;
  severity: string;
  detail?: string;
  table?: string;
  column?: string;
  constraint?: string;
};

function isPgError(error: unknown): error is PgErrorLike {
  return (
    typeof error === "object" &&
    error !== null &&
    typeof (error as { code?: unknown }).code === "string" &&
    /^[0-9A-Z]{5}$/.test((error as { code: string }).code) &&
    typeof (error as { severity?: unknown }).severity === "string"
  );
}

/** Drizzle's own errors. A `DrizzleQueryError`'s message is the failed SQL and its parameters. */
const DRIZZLE_ERROR_NAMES = new Set(["DrizzleError", "DrizzleQueryError", "TransactionRollbackError"]);

/**
 * The PostgreSQL error a query failed with: the error itself, or the one
 * Drizzle wrapped (`cause`). Not looked for any deeper: an app error that
 * names one as its cause (a contended transaction) speaks for itself.
 */
function pgErrorOf(error: unknown): PgErrorLike | null {
  if (isPgError(error)) return error;
  const cause = (error as { cause?: unknown } | null)?.cause;
  if (error instanceof Error && DRIZZLE_ERROR_NAMES.has(error.name) && isPgError(cause)) return cause;
  return null;
}

/** The SQLSTATE a query failed with (`23505`), or undefined when PostgreSQL did not answer it. */
export function pgErrorCode(error: unknown): string | undefined {
  return pgErrorOf(error)?.code;
}

/** A unique index refused the row: PostgreSQL's 23505. */
export function isUniqueViolation(error: unknown): boolean {
  return pgErrorCode(error) === "23505";
}

/** The unique index a 23505 hit (`sales_number_key`), to tell which one refused; null for any other error. */
export function uniqueViolationConstraint(error: unknown): string | null {
  const pg = pgErrorOf(error);
  return pg?.code === "23505" ? (pg.constraint ?? null) : null;
}

/** `dedupe_key` → `dedupeKey`: a column as the record's property. */
function propertyOf(column: string): string {
  return column.replace(/_([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase());
}

/**
 * The first column of the key a unique violation names, from its detail
 * ("Key (user_id, dedupe_key)=(…) already exists."). Null for an expression
 * index.
 */
function duplicateFieldOf(detail: string | undefined): string | null {
  const match = /^Key \(([a-z_][a-z0-9_]*)[,)]/.exec(detail ?? "");
  return match ? propertyOf(match[1]!) : null;
}

/** A value PostgreSQL could not read as its column's type: a bad number, date or time, or one too long. */
const PG_CAST_FAILURES = new Set(["22P02", "22001", "22003", "22007", "22008"]);

const RUNTIME_ERROR_NAMES = new Set([
  "TypeError",
  "ReferenceError",
  "RangeError",
  "SyntaxError",
  "EvalError",
  "URIError",
]);

/**
 * An error raised below the app — the runtime, the database driver, the AWS
 * SDK, the mail transport — rather than a sentence the app wrote for the
 * caller. Its message names things no caller should see: hosts, collections,
 * bucket names, file paths, or a bug's "Cannot read properties of undefined".
 * The app's own errors, plain or domain subclasses ("Only 3 left", a
 * carrier's refusal), are not internal and keep their message.
 */
export function isInternalError(error: Error): boolean {
  const details = error as Error & {
    code?: unknown;
    syscall?: unknown;
    errno?: unknown;
    $metadata?: unknown;
  };
  if (RUNTIME_ERROR_NAMES.has(error.name)) return true;
  // Node system errors, and libraries that borrow their codes (nodemailer's
  // EAUTH). Not the app's own SCREAMING_SNAKE codes.
  if (details.syscall !== undefined || details.errno !== undefined) return true;
  if (
    typeof details.code === "string" &&
    /^(E[A-Z]+|ERR_[A-Z0-9_]+)$/.test(details.code)
  ) {
    return true;
  }
  // AWS SDK service errors.
  if (details.$metadata !== undefined) return true;
  // PostgreSQL's errors, and Drizzle's (whose message is the failed SQL).
  if (isPgError(error) || DRIZZLE_ERROR_NAMES.has(error.name)) return true;
  return false;
}

/** The message a caller may see for `error`, or `fallback` when it is internal. */
export function publicErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message && !isInternalError(error)
    ? error.message
    : fallback;
}

export function handleApiError(error: unknown): NextResponse {
  // Handle rate limit errors with Retry-After header
  if (error instanceof RateLimitError) {
    return NextResponse.json(
      {
        success: false,
        message: error.message,
        code: error.code,
        retryAfter: error.retryAfter,
      },
      {
        status: 429,
        headers: {
          "Retry-After": String(error.retryAfter),
        },
      }
    );
  }

  // Handle validation errors with detailed field errors
  if (error instanceof ValidationError) {
    return NextResponse.json(
      {
        success: false,
        message: error.message,
        code: error.code,
        errors: error.errors,
        // Same passthrough the ApiError branch below has. A refusal the client
        // must react to differently — rather than just print — needs something
        // machine-readable to branch on; matching the English sentence breaks
        // the moment either side is reworded.
        ...(error.details ? { details: error.details } : {}),
      },
      { status: 400 }
    );
  }

  // Handle other API errors
  if (error instanceof ApiError) {
    const headers: Record<string, string> | undefined =
      error instanceof ServiceUnavailableError && error.retryAfter
        ? { "Retry-After": String(error.retryAfter), ...error.headers }
        : error.headers;

    return NextResponse.json(
      {
        success: false,
        message: error.message,
        code: error.code,
        ...(error.details ? { details: error.details } : {}),
      },
      { status: error.statusCode, headers }
    );
  }

  // PostgreSQL's answers to a bad row: a second row for a unique key is a 409
  // (rather than a 500 that leaks the index name); a missing required value, a
  // CHECK (an enum, a minimum) or a value its column cannot hold is a 400
  // naming the field where PostgreSQL names it.
  const pg = pgErrorOf(error);
  if (pg?.code === "23505") {
    const field = duplicateFieldOf(pg.detail);
    return NextResponse.json(
      {
        success: false,
        message: field
          ? `A record with this ${field} already exists`
          : "A record with these details already exists",
        code: "DUPLICATE_KEY",
      },
      { status: 409 },
    );
  }
  if (pg && (pg.code === "23502" || pg.code === "23514")) {
    const column =
      pg.code === "23502"
        ? pg.column
        : pg.constraint && pg.table && pg.constraint.startsWith(`${pg.table}_`) && pg.constraint.endsWith("_check")
          ? pg.constraint.slice(pg.table.length + 1, -"_check".length)
          : undefined;
    const path = column ? propertyOf(column) : "value";
    const message = pg.code === "23502" ? `Path \`${path}\` is required.` : `Invalid value for ${path}`;
    return NextResponse.json(
      {
        success: false,
        message: `Validation failed: ${path}`,
        code: "VALIDATION_ERROR",
        errors: { [path]: [message] },
      },
      { status: 400 },
    );
  }
  if (pg && PG_CAST_FAILURES.has(pg.code)) {
    return NextResponse.json(
      {
        success: false,
        message: "Invalid value",
        code: "VALIDATION_ERROR",
        errors: { _error: ["Invalid value"] },
      },
      { status: 400 },
    );
  }

  // A value its field's type could not take: a 400 that names the path.
  if (isCastError(error)) {
    return NextResponse.json(
      {
        success: false,
        message: `Invalid value for ${error.path}`,
        code: "VALIDATION_ERROR",
        errors: { [error.path]: [`Invalid value for ${error.path}`] },
      },
      { status: 400 },
    );
  }

  if (error instanceof Error && isInternalError(error)) {
    // Logged in full under a reference the caller can quote; answered with
    // nothing the caller could learn the deployment from.
    const reference = crypto.randomUUID().slice(0, 8);
    console.error(`Unhandled error [${reference}]:`, error);
    return NextResponse.json(
      {
        success: false,
        message: "Something went wrong on our side. Please try again.",
        code: "INTERNAL_ERROR",
        reference,
      },
      { status: 500 },
    );
  }

  if (error instanceof Error) {
    console.error("Unhandled error:", error);

    // Strip any JSON / stack traces from the message shown to the client.
    // Keep the human-readable prefix (e.g. "PayPal auth failed: …") but
    // replace embedded JSON blobs with the extracted description.
    let clientMessage = error.message || "Internal server error";

    // Remove embedded JSON objects like {"error":"…","error_description":"…"}
    clientMessage = clientMessage.replace(/\{[\s\S]*\}/g, "").trim();

    // Remove trailing colon/whitespace left behind after stripping JSON
    clientMessage = clientMessage.replace(/:\s*$/, "").trim();

    return NextResponse.json(
      {
        success: false,
        message: clientMessage || "Internal server error",
        code: "INTERNAL_ERROR",
      },
      { status: 500 }
    );
  }

  // Handle unknown errors
  return NextResponse.json(
    {
      success: false,
      message: "An unexpected error occurred",
      code: "UNKNOWN_ERROR",
    },
    { status: 500 }
  );
}
