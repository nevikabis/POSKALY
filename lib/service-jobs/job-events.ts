import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { jobEvents, type JobEventKind, type ServiceJobStage } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { writerChannel, writerId, writerName, type JobWriter } from "./job-actor";

/**
 * CG3 W3-T5 (SV16 History tab, K14): the job's history is an append-only table; every write that changes something a person
 * would ask about ("who moved it, who answered, what was sent") leaves a row in its own transaction.
 */
export async function recordJobEvent(
  executor: Executor,
  jobId: string,
  kind: JobEventKind,
  text: string,
  actor: JobWriter | null,
  extra: { stage?: ServiceJobStage; meta?: Record<string, unknown>; at?: Date } = {},
): Promise<void> {
  await executor.insert(jobEvents).values({
    jobId,
    kind,
    text: text.slice(0, 500),
    stage: extra.stage ?? null,
    actorId: actor ? writerId(actor) : null,
    actorName: actor ? writerName(actor) : "System",
    channel: actor ? writerChannel(actor) : "system",
    meta: extra.meta ?? null,
    ...(extra.at ? { at: extra.at } : {}),
  });
}

export interface JobEventView {
  id: string;
  kind: JobEventKind;
  stage: ServiceJobStage | null;
  text: string;
  actorName: string | null;
  channel: string | null;
  at: Date;
}

export async function eventsOf(jobId: string, executor: Executor = getDb()): Promise<JobEventView[]> {
  const rows = await executor.select().from(jobEvents).where(and(eq(jobEvents.jobId, jobId))).orderBy(asc(jobEvents.at), asc(jobEvents._id));
  return rows.map((row) => ({ id: row._id, kind: row.kind, stage: row.stage ?? null, text: row.text, actorName: row.actorName ?? null, channel: row.channel ?? null, at: row.at }));
}
