import { and, asc, desc, eq, gte, ilike, inArray, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { fulfilmentAttempts, fulfilments, MAX_FULFILMENT_TRIES, customers, type AttemptEvent, type AttemptState } from "@/lib/pg/schema";
import { NotFoundError } from "../api/errors";
import { likeContains } from "../api/validate";

/**
 * CG3 W3-T7 (G9.1; DG5): the fulfilment log, K6 `DeliveryLog`'s source. One row is one attempt (a try of a delivery, or a
 * revocation: its own row), newest first; the drawer of a row shows the request and answer of that attempt and every attempt of
 * the same delivery. Read with `digital.manage`; resend needs `digital.fulfil`. Codes never appear: the request is stored
 * masked, and the log keeps no sealed value.
 */

export interface LogRow {
  id: string;
  fulfilmentId: string;
  at: string;
  state: AttemptState;
  event: AttemptEvent;
  destination: string;
  response: string | null;
  durationMs: number | null;
  tries: number;
  maxTries: number;
  productName: string;
  saleId: string;
  saleNumber: string;
  customerId: string | null;
  resendable: boolean;
}

export interface LogChart {
  buckets: Array<{ label: string; ok: number; failed: number }>;
  delivered: number;
  failed: number;
}

const RANGE_MS: Record<string, number> = { "1h": 3_600_000, "24h": 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 };

export async function listFulfilmentLog(filter: { search?: string; status?: string; range?: string; productId?: string; page: number; limit: number }, now: Date = new Date()): Promise<{ items: LogRow[]; total: number; chart: LogChart; counts: Record<string, number> }> {
  const db = getDb();
  const since = new Date(now.getTime() - (RANGE_MS[filter.range ?? "30d"] ?? RANGE_MS["30d"]!));
  const base = and(
    gte(fulfilmentAttempts.at, since),
    filter.productId ? eq(fulfilments.productId, filter.productId) : undefined,
    filter.search ? or(ilike(fulfilments.saleNumber, likeContains(filter.search)), ilike(fulfilments.productName, likeContains(filter.search)), ilike(fulfilmentAttempts.destination, likeContains(filter.search))) : undefined,
  );
  const statusWhere = filter.status && filter.status !== "all" ? eq(fulfilmentAttempts.state, filter.status as never) : undefined;
  const rows = await db
    .select({ attempt: fulfilmentAttempts, f: fulfilments })
    .from(fulfilmentAttempts)
    .innerJoin(fulfilments, eq(fulfilments._id, fulfilmentAttempts.fulfilmentId))
    .where(and(base, statusWhere))
    .orderBy(desc(fulfilmentAttempts.at), asc(fulfilmentAttempts._id))
    .limit(filter.limit)
    .offset((filter.page - 1) * filter.limit);
  const grouped = await db
    .select({ state: fulfilmentAttempts.state, day: sql<string>`to_char(date_trunc(${sql.raw(filter.range === "1h" || filter.range === "24h" ? "'hour'" : "'day'")}, ${fulfilmentAttempts.at}), 'YYYY-MM-DD HH24:00')`, n: sql<number>`count(*)::int` })
    .from(fulfilmentAttempts)
    .innerJoin(fulfilments, eq(fulfilments._id, fulfilmentAttempts.fulfilmentId))
    .where(base)
    .groupBy(fulfilmentAttempts.state, sql`2`)
    .orderBy(sql`2`);
  const counts: Record<string, number> = {};
  const buckets = new Map<string, { ok: number; failed: number }>();
  let delivered = 0;
  let failed = 0;
  let total = 0;
  for (const row of grouped) {
    counts[row.state] = (counts[row.state] ?? 0) + row.n;
    total += row.n;
    const bucket = buckets.get(row.day) ?? { ok: 0, failed: 0 };
    if (row.state === "delivered") {
      bucket.ok += row.n;
      delivered += row.n;
    } else if (row.state === "failed" || row.state === "stopped") {
      bucket.failed += row.n;
      failed += row.n;
    }
    buckets.set(row.day, bucket);
  }
  const shown = filter.status && filter.status !== "all" ? counts[filter.status] ?? 0 : total;
  return {
    total: shown,
    counts: { all: total, ...counts },
    chart: { buckets: [...buckets.entries()].map(([label, value]) => ({ label, ...value })), delivered, failed },
    items: rows.map(({ attempt, f }) => ({
      id: attempt._id,
      fulfilmentId: f._id,
      at: attempt.at.toISOString(),
      state: attempt.state,
      event: attempt.event,
      destination: attempt.destination ?? f.destination ?? "",
      response: attempt.responseCode,
      durationMs: attempt.durationMs,
      tries: attempt.tryNo,
      maxTries: MAX_FULFILMENT_TRIES,
      productName: f.productName,
      saleId: f.saleId,
      saleNumber: f.saleNumber,
      customerId: f.customerId,
      resendable: !f.revokedAt && (f.status === "stopped" || f.status === "retrying" || f.status === "delivered"),
    })),
  };
}

export interface LogDetail extends LogRow {
  customerName: string | null;
  request: string;
  responseBody: string;
  signatureHeader: string | null;
  nextTryAt: string | null;
  attempts: Array<{ id: string; at: string; state: AttemptState; event: AttemptEvent; destination: string; response: string | null }>;
}

export async function readLogDetail(attemptId: string): Promise<LogDetail> {
  const db = getDb();
  const [row] = await db.select({ attempt: fulfilmentAttempts, f: fulfilments }).from(fulfilmentAttempts).innerJoin(fulfilments, eq(fulfilments._id, fulfilmentAttempts.fulfilmentId)).where(eq(fulfilmentAttempts._id, attemptId)).limit(1);
  if (!row) throw new NotFoundError("Delivery");
  const { attempt, f } = row;
  const siblings = await db.select().from(fulfilmentAttempts).where(eq(fulfilmentAttempts.fulfilmentId, f._id)).orderBy(asc(fulfilmentAttempts.at));
  const [customer] = f.customerId ? await db.select({ name: customers.name }).from(customers).where(eq(customers._id, f.customerId)).limit(1) : [];
  return {
    id: attempt._id,
    fulfilmentId: f._id,
    at: attempt.at.toISOString(),
    state: attempt.state,
    event: attempt.event,
    destination: attempt.destination ?? f.destination ?? "",
    response: attempt.responseCode,
    durationMs: attempt.durationMs,
    tries: attempt.tryNo,
    maxTries: MAX_FULFILMENT_TRIES,
    productName: f.productName,
    saleId: f.saleId,
    saleNumber: f.saleNumber,
    customerId: f.customerId,
    resendable: !f.revokedAt && (f.status === "stopped" || f.status === "retrying" || f.status === "delivered"),
    customerName: customer?.name ?? null,
    request: attempt.requestBody ?? "",
    responseBody: attempt.responseBody ?? "",
    signatureHeader: attempt.signatureHeader,
    nextTryAt: attempt.nextTryAt?.toISOString() ?? null,
    attempts: siblings.map((entry) => ({ id: entry._id, at: entry.at.toISOString(), state: entry.state, event: entry.event, destination: entry.destination ?? "", response: entry.responseCode })),
  };
}

/** DG2's side card, the portal and the receipt: the units of one sale and where each stands. */
export async function fulfilmentsOfSale(saleId: string) {
  const rows = await getDb().select().from(fulfilments).where(and(eq(fulfilments.saleId, saleId), inArray(fulfilments.status, ["pending", "retrying", "delivered", "stopped", "skipped", "held", "rejected"]))).orderBy(asc(fulfilments.saleLineId), asc(fulfilments.unitNo));
  return rows.map((row) => ({ id: row._id, productName: row.productName, delivery: row.delivery, status: row.status, revoked: Boolean(row.revokedAt), receiptLine: row.receiptLine }));
}
