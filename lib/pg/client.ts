import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { relations } from "@/lib/pg/relations";

/**
 * The PostgreSQL connection: one `pg` Pool per process and the Drizzle `db`
 * over it, with every table's relations (lib/pg/relations).
 *
 * The app reads `DATABASE_URL` and nothing else; with it unset, the first
 * query fails with a message saying so, rather than letting `pg` fall back to
 * a server on localhost. Nothing connects at import time: the Pool is made on
 * first use, so `next build` and a module that only imports `db` never open a
 * connection. In development the Pool lives on `globalThis`, so a hot reload
 * reuses it instead of leaving the old one's connections open.
 */

export type Relations = typeof relations;
export type Db = NodePgDatabase<Relations>;

/**
 * Connections this process may hold open.
 *
 * Every page render, API route, webhook and cron job shares one pool, so it
 * caps concurrency. PostgreSQL itself allows 100 connections by default
 * (`max_connections`), and every app instance takes its own pool from that:
 * keep `instances × DATABASE_POOL_MAX` below it, with room for migrations and
 * an admin session. A busy single server can raise it; so can a server whose
 * `max_connections` is higher.
 */
const DEFAULT_POOL_MAX = 10;

/**
 * On a serverless platform many short-lived instances run side by side, each
 * with a pool of its own, so each keeps a small one. Put PgBouncer or the
 * provider's pooler in front there.
 */
const SERVERLESS_POOL_MAX = 3;

function isServerlessRuntime(): boolean {
  return Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
}

function resolvePoolMax(): number {
  const raw = Number.parseInt(process.env.DATABASE_POOL_MAX || "", 10);
  if (Number.isFinite(raw) && raw >= 1) return raw;
  return isServerlessRuntime() ? SERVERLESS_POOL_MAX : DEFAULT_POOL_MAX;
}

type PgCache = { pool: Pool; db: Db };

declare global {
  var posifyPg: PgCache | undefined;
}

function connect(): PgCache {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("Please define the DATABASE_URL environment variable inside .env");
  }
  const pool = new Pool({
    connectionString,
    max: resolvePoolMax(),
    // Same order as the MongoDB connect timeout: a stalled network fails the
    // request in seconds instead of holding a pool slot for half a minute.
    connectionTimeoutMillis: 8000,
    idleTimeoutMillis: 30_000,
    application_name: "posify",
  });
  // An idle connection the server drops (a restart, a pooler timeout) is
  // reported here; without a listener Node treats it as uncaught and exits.
  pool.on("error", (error) => {
    console.error("PostgreSQL pool error:", error);
  });
  // `DATABASE_DEBUG=true` prints every statement and its parameters.
  // Development only — never in production.
  const db = drizzle({ client: pool, relations, logger: process.env.DATABASE_DEBUG === "true" });
  return { pool, db };
}

function cache(): PgCache {
  globalThis.posifyPg ??= connect();
  return globalThis.posifyPg;
}

/** The Pool itself, for the few callers that need a raw client. */
export function getPool(): Pool {
  return cache().pool;
}

/** The Drizzle database, made (not yet connected) on the first call. */
export function getDb(): Db {
  return cache().db;
}

/**
 * The everyday handle: `db.select()…`, `db.query.sales.findMany(…)`. It stands
 * in for {@link getDb}'s value and makes it on first use, so importing this
 * module never needs `DATABASE_URL`.
 */
export const db: Db = new Proxy({} as Db, {
  get(_target, property) {
    const real = getDb();
    const value = Reflect.get(real, property, real);
    return typeof value === "function" ? value.bind(real) : value;
  },
  has(_target, property) {
    return Reflect.has(getDb(), property);
  },
});

/** Close the Pool (scripts and tests, at the end). The next use opens a new one. */
export async function closeDb(): Promise<void> {
  const current = globalThis.posifyPg;
  if (!current) return;
  globalThis.posifyPg = undefined;
  await current.pool.end();
}
