import "server-only";

import { pgErrorCode } from "@/lib/api/errors";
import type { DatabaseProblem } from "./payload";

/** PostgreSQL's answers the wizard has a fix for (SQLSTATE → problem). */
const PG_PROBLEMS: Record<string, DatabaseProblem> = {
  "28P01": "auth", // wrong password
  "28000": "auth", // no pg_hba.conf entry for this user, host or encryption
  "3D000": "missing-database",
  "42P01": "missing-tables",
  "42501": "permission",
  "53300": "unreachable", // too many connections
  "57P03": "unreachable", // starting up or shutting down
};

/** Node's codes for a server it never reached: refused, no such host, no route. */
const UNREACHABLE_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
]);

/** `pg`'s own words when connecting gave up: the pool's connect timeout. */
const CONNECT_GAVE_UP = /connection terminated|connection timeout|timeout expired/i;

/**
 * What a failed database read says about the setup. PostgreSQL's SQLSTATE
 * comes first; with none, the server never answered: Node's error code (on
 * the error Drizzle wraps, or an AggregateError of each address tried) or
 * `pg`'s timeout. With no DATABASE_URL at all, nothing was asked
 * (lib/pg/client.ts refuses first).
 */
export function databaseProblemOf(error: unknown): DatabaseProblem {
  const code = pgErrorCode(error);
  if (code) return PG_PROBLEMS[code] ?? (code.startsWith("08") ? "unreachable" : "unknown");

  for (let cause = error, depth = 0; cause instanceof Error && depth < 4; cause = cause.cause, depth++) {
    const nodeCode = (cause as { code?: unknown }).code;
    if (typeof nodeCode === "string" && UNREACHABLE_CODES.has(nodeCode)) return "unreachable";
    if (CONNECT_GAVE_UP.test(cause.message)) return "unreachable";
  }
  return process.env.DATABASE_URL ? "unknown" : "unset";
}
