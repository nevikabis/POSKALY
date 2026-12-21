import "server-only";

import * as z from "zod";
import { afterResponse } from "@/lib/after-response";

/**
 * BT port shim for posmic's pg-boss jobs (@posify/jobs). Posify has no queue:
 *
 * - `registerJobHandler(job, schema, handler)` keeps the handler by name.
 * - `enqueueInTx(tx, job, payload)` runs it after the response (best effort, at most once per process): work that
 *   must not be lost is also swept by a cron (`registerTenantFanOut`).
 * - `registerTenantFanOut({ key, job, cron })` names a scheduled job; GET /api/cron/port-jobs runs every one
 *   (Posify's single shop is the only "tenant"), through lib/cron's run log.
 *
 * Modules register in their own file and are imported by app/api/cron/port-jobs/route.ts.
 */

export type JobContext = { name: string; attempt: number };
export type JobHandler<P> = (payload: P, ctx: JobContext) => Promise<unknown>;
type JobName = string | { name: string };
type Schema<P> = { parse: (value: unknown) => P };

const handlers = new Map<string, { schema: Schema<unknown>; handler: JobHandler<unknown> }>();
const fanOuts = new Map<string, { job: string; cron: string; payload?: () => Record<string, unknown> }>();

const nameOf = (job: JobName) => (typeof job === "string" ? job : job.name);

export function registerJobHandler<P>(job: JobName, schema: Schema<P>, handler: JobHandler<P>): void {
  handlers.set(nameOf(job), { schema: schema as Schema<unknown>, handler: handler as JobHandler<unknown> });
}

export async function runJob(job: JobName, payload: unknown): Promise<unknown> {
  const name = nameOf(job);
  const entry = handlers.get(name);
  if (!entry) throw new Error(`No handler for job ${name}`);
  return entry.handler(entry.schema.parse(payload), { name, attempt: 1 });
}

export async function enqueueInTx(_tx: unknown, job: JobName, payload: unknown, _options: Record<string, unknown> = {}): Promise<string | null> {
  const name = nameOf(job);
  afterResponse(() => runJob(name, payload));
  return null;
}

export async function enqueue(job: JobName, payload: unknown, options: Record<string, unknown> = {}): Promise<string | null> {
  return enqueueInTx(null, job, payload, options);
}

/** posmic's `slotSeconds`, `localHour` and `statuses` are accepted and ignored: the cron route runs every job each call, and each is safe to run twice. */
export function registerTenantFanOut(fanOut: { key: string; job: JobName; cron: string; payload?: () => Record<string, unknown>; slotSeconds?: number; localHour?: number; statuses?: readonly string[] }): void {
  fanOuts.set(fanOut.key, { job: nameOf(fanOut.job), cron: fanOut.cron, payload: fanOut.payload });
}

/** Every scheduled job, run once now (the cron route's work). */
export async function runFanOuts(): Promise<Record<string, "ok" | string>> {
  const out: Record<string, "ok" | string> = {};
  // BT port wave 9: the shop's clock, as posmic's fan-out sends each business's (the hotel's night audit hour reads it).
  const { getSettingsLean } = await import("@/lib/settings/settings-store");
  const timezone = (await getSettingsLean()).general?.timezone || "UTC";
  for (const [key, fanOut] of fanOuts) {
    try {
      await runJob(fanOut.job, { at: new Date().toISOString(), timezone, ...(fanOut.payload?.() ?? {}) });
      out[key] = "ok";
    } catch (error) {
      out[key] = error instanceof Error ? error.message : String(error);
    }
  }
  return out;
}

/**
 * BT port wave 2: posmic's `enqueueAccountingPost(tx, event, id)` (accounting/post-events). Posify posts an event
 * after the request ends, so after the caller's transaction committed; a failed post goes to Posify's recovery list.
 */
export async function enqueueAccountingPost(_tx: unknown, event: string, sourceId: string): Promise<void> {
  afterResponse(async () => {
    const { postEventSafely } = await import("@/lib/accounting/post-events");
    await postEventSafely(event, sourceId);
  });
}

const clockFormats = new Map<string, Intl.DateTimeFormat>();

/** posmic `localClock` (packages/jobs/src/schedules.ts): the calendar day and hour at `date` on `timeZone`'s clock. */
export function localClock(date: Date, timeZone: string): { day: string; hour: number; minute: number } {
  let zone = "UTC";
  try {
    if (timeZone) {
      new Intl.DateTimeFormat("en-US", { timeZone }).format(0);
      zone = timeZone;
    }
  } catch {
    zone = "UTC";
  }
  let format = clockFormats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    clockFormats.set(zone, format);
  }
  const parts = Object.fromEntries(format.formatToParts(date).map((part) => [part.type, part.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), minute: Number(parts.minute) };
}

// ── BT port wave 3: posmic's digital job definitions (packages/jobs/src/catalog-digital.ts) ──


/** One delivery (or one provider revocation), run after the sale's or the return's response. */
export const DIGITAL_FULFIL = {
  name: "digital.fulfil",
  schema: z.object({ v: z.literal(1), fulfilmentId: z.string().regex(/^[0-9a-f]{24}$/), revoke: z.boolean().optional() }),
} as const;

/** The digital sweep: due delivery retries and provider revocations (GET /api/cron/port-jobs). */
export const DIGITAL_SWEEP = {
  name: "digital.sweep",
  schema: z.object({ v: z.literal(1).default(1), at: z.string().datetime(), timezone: z.string().min(1).default("UTC") }),
} as const;

/** posmic `BUSINESS_STATUSES` (which tenants a fan-out reaches): Posify has the one shop. */
export const BUSINESS_STATUSES = ["active"] as const;

const dailyPayload = z.object({ at: z.string(), timezone: z.string().optional() });

/** BT port wave 6: posmic's daily jobs (packages/jobs catalogue), each a name and its payload schema. */
export const ASSET_MAINTENANCE_DAILY = { name: "asset-maintenance.daily", schema: dailyPayload };
export const GYM_ACCESS_DAILY = { name: "gym-access.daily", schema: dailyPayload };
export const MEMBERSHIPS_DAILY = { name: "memberships.daily", schema: dailyPayload };

/** BT port wave 9: posmic's hotel jobs (catalog-hotel-front-office, catalog-hotel-ops, catalog-hotel-channels). */
const hotelDaily = z.object({ v: z.literal(1).default(1), at: z.string(), timezone: z.string().min(1).default("UTC") });
export const HOTEL_NIGHT_AUDIT = { name: "hotel.night-audit", schema: hotelDaily };
export const HOTEL_OPS_DAILY = { name: "hotel-ops.daily", schema: hotelDaily };
export const HOTEL_CHANNELS_PUSH = { name: "hotel-channels.push", schema: z.object({ v: z.literal(1).default(1) }) };
export const HOTEL_CHANNELS_SWEEP = { name: "hotel-channels.sweep", schema: hotelDaily };

/** Catering port (posmic catalog-catering): the daily instalment reminders (the online refunds job is not ported). */
export const CATERING_MONEY_DAILY = { name: "catering.money-daily", schema: hotelDaily };
