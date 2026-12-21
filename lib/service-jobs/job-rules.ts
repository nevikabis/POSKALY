import { randomBytes } from "node:crypto";
import type { JobLineKind, JobPriority, ServiceJobStage } from "@/lib/pg/schema";

/**
 * CG3 W3-T5 (G8.5 to G8.7; SV14 to SV23, flows F8 and F9): the rules of a job card that need no database. Pure, so the
 * screens, the services and the tests read one source: which stage may follow which, the due time a priority gives, the SLA
 * chip, line and quote totals, the revised-quote test, the parts a job still needs.
 */

/** The stages a job may be in while work goes on. */
export const OPEN_STAGES: readonly ServiceJobStage[] = ["received", "diagnosing", "awaiting_approval", "waiting_parts", "in_progress", "ready"];

export const isOpenStage = (stage: ServiceJobStage): boolean => OPEN_STAGES.includes(stage);

/**
 * Plain moves (the board's drops and the stage buttons). Out of awaiting_approval only the customer's answer moves a job
 * (job-quotes.ts); into collected only hand over does (job-handover.ts); cancelling takes a reason (job-store.ts). So these are
 * the moves of the people doing the work.
 */
const MOVES: Readonly<Record<ServiceJobStage, readonly ServiceJobStage[]>> = {
  received: ["diagnosing", "in_progress"],
  diagnosing: ["waiting_parts", "in_progress", "ready"],
  awaiting_approval: [],
  waiting_parts: ["in_progress", "ready"],
  in_progress: ["waiting_parts", "ready"],
  ready: [],
  collected: [],
  cancelled: [],
};

export function allowedMoves(from: ServiceJobStage): readonly ServiceJobStage[] {
  return MOVES[from];
}

export function canMove(from: ServiceJobStage, to: ServiceJobStage): boolean {
  return from === to || MOVES[from].includes(to);
}

/** The reason a plain move is refused, for the board's snap-back toast; null when it is allowed. */
export function moveRefusal(from: ServiceJobStage, to: ServiceJobStage): string | null {
  if (canMove(from, to)) return null;
  if (from === "awaiting_approval") return "Needs the customer's answer";
  if (to === "collected") return "Hand the job over to collect it";
  if (to === "awaiting_approval") return "Send a quote to ask for approval";
  if (from === "ready" || from === "collected" || from === "cancelled") return "This job is finished";
  return "A job does not move back";
}

export interface ServiceLevels {
  normalHours: number;
  highHours: number;
  urgentHours: number;
}

export function slaHoursFor(priority: JobPriority, levels: ServiceLevels): number {
  return priority === "urgent" ? levels.urgentHours : priority === "high" ? levels.highHours : levels.normalHours;
}

/** The due time: intake plus the priority's service level (F8.1). */
export function dueFrom(intakeAt: Date, hours: number): Date {
  return new Date(intakeAt.getTime() + hours * 3_600_000);
}

export type SlaChip = { kind: "none" } | { kind: "left"; hours: number } | { kind: "warning"; hours: number } | { kind: "breached"; hours: number };

/**
 * The SLA chip (SV Shared): "{n} h left" neutral; under 25% of the time left warning; "Breached {n} h ago" danger. A job
 * that is finished has none. `slaHours` is the whole period the due time was promised for.
 */
export function slaChip(job: { stage: ServiceJobStage; dueAt: Date | null; slaHours: number | null; createdAt: Date }, now: Date): SlaChip {
  if (!job.dueAt || !isOpenStage(job.stage)) return { kind: "none" };
  const leftMs = job.dueAt.getTime() - now.getTime();
  if (leftMs < 0) return { kind: "breached", hours: Math.max(1, Math.round(-leftMs / 3_600_000)) };
  const totalMs = (job.slaHours ? job.slaHours * 3_600_000 : job.dueAt.getTime() - job.createdAt.getTime()) || 1;
  const hours = Math.max(1, Math.ceil(leftMs / 3_600_000));
  return leftMs / totalMs < 0.25 ? { kind: "warning", hours } : { kind: "left", hours };
}

export const isPastDue = (job: { stage: ServiceJobStage; dueAt: Date | null }, now: Date): boolean => !!job.dueAt && isOpenStage(job.stage) && job.dueAt.getTime() < now.getTime();

/** Money at the column's four decimals. */
export const money4 = (value: number): number => Math.round(value * 10_000) / 10_000;
/** Quantities at the column's six decimals. */
export const qty6 = (value: number): number => Math.round(value * 1_000_000) / 1_000_000;

export interface PricedLine {
  kind: JobLineKind;
  qty: number;
  unitPrice: number;
}

export const lineTotal = (line: Pick<PricedLine, "qty" | "unitPrice">): number => money4(line.qty * line.unitPrice);

export function totalsOf(lines: readonly PricedLine[]): { parts: number; labour: number; total: number } {
  let parts = 0;
  let labour = 0;
  for (const line of lines) {
    if (line.kind === "part") parts += lineTotal(line);
    else labour += lineTotal(line);
  }
  return { parts: money4(parts), labour: money4(labour), total: money4(parts + labour) };
}

/**
 * Hand over needs the customer's yes at the total the work now costs: a job whose lines total more than the approved quote
 * needs a revised quote first (F8.5). A job without an approved quote (the price was agreed, "Skip the quote") has nothing to
 * exceed.
 */
export function needsRevisedQuote(approvedTotal: number | null, total: number): boolean {
  return approvedTotal !== null && money4(total) > money4(approvedTotal);
}

/** "Parts 2 of 3": parts with enough stock held (or taken) against all parts. */
export function partsProgress(parts: readonly { reserved: boolean }[]): { ready: number; total: number } {
  return { ready: parts.filter((part) => part.reserved).length, total: parts.length };
}

/** A job's headline ("iPhone 13 · cracked screen"). */
export function jobLabel(input: { itemName?: string | null; complaint?: string | null; label?: string | null }): string {
  const item = (input.itemName ?? "").trim();
  const problem = (input.complaint ?? "").trim().split(/[.\n]/)[0]?.trim() ?? "";
  const text = [item, problem.length > 60 ? `${problem.slice(0, 57)}...` : problem].filter(Boolean).join(" · ");
  return (text || (input.label ?? "").trim() || "Job").slice(0, 200);
}

/** A link token for a quote or a tracker: 24 URL-safe characters, random. */
export function newJobToken(): string {
  return randomBytes(18).toString("base64url");
}

export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,48}$/;

/** The quote's validity: the first moment it no longer answers. Valid until is an end of day in the shop's reading. */
export function quoteValidUntil(sentAt: Date, days: number): Date {
  return new Date(sentAt.getTime() + days * 86_400_000);
}

/** The tracker lives until collection plus 30 days (SV21). */
export const TRACKER_DAYS_AFTER_COLLECTION = 30;

export function trackerExpired(job: { stage: ServiceJobStage; collectedAt: Date | null; cancelledAt: Date | null }, now: Date): boolean {
  const ended = job.stage === "collected" ? job.collectedAt : job.stage === "cancelled" ? job.cancelledAt : null;
  return !!ended && now.getTime() > ended.getTime() + TRACKER_DAYS_AFTER_COLLECTION * 86_400_000;
}
