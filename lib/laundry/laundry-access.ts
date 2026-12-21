import { hasPermission } from "../access/permissions";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "../api/errors";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";
import { isValidId } from "../ids";
import type { JobActor } from "../service-jobs/job-actor";

/**
 * BT L Laundry (D-780): the two type-only features (F1, D-751) and what every laundry service shares.
 *
 *   laundry.garments   garments on job lines, routes and department queues, stains and damage, QC, partial delivery,
 *                      the minimum order, packages, addresses and preferences, lost or wrong garment complaints
 *   laundry.batches    wash batches, the chemicals they used from stock and their cost, failed batch recovery
 *
 * The API's gate (CONTRACT_FEATURES `laundry.`, `laundry.batches.`) answers 403 MODULE_DISABLED for another type. Core's own
 * hook in the job hand over (garment-handover.ts) asks `tenantHasFeature` the same: with the feature off a job hands over as
 * before.
 *
 * Who acts is the job card's actor (`JobActor`: the member at a browser or the person on a paired till, with their branch
 * scope). The keys: `jobs.view` reads, `jobs.update` moves garments and batches, `laundry.qc` inspects, `laundry.claims`
 * settles a complaint (money), `jobs.manage` the settings, routes and packages. An owner holds every key.
 */
export const LAUNDRY_GARMENTS = "laundry.garments";
export const LAUNDRY_BATCHES = "laundry.batches";

export const garmentsOn = (tenantId?: number | null) => tenantHasFeature(LAUNDRY_GARMENTS, tenantId);
export const batchesOn = (tenantId?: number | null) => tenantHasFeature(LAUNDRY_BATCHES, tenantId);

export const LAUNDRY_QC_PERMISSION = "laundry.qc";
export const LAUNDRY_CLAIMS_PERMISSION = "laundry.claims";

export function mayDo(actor: JobActor, key: string): boolean {
  return actor.operator.isOwner || hasPermission(actor.operator.permissions, key);
}

export function requireKey(actor: JobActor, key: string, message = "You do not have permission to do this"): void {
  if (!mayDo(actor, key)) throw new AuthorizationError(message);
}

export function idOrNotFound(id: unknown, what = "Not found"): string {
  if (typeof id !== "string" || !isValidId(id)) throw new NotFoundError(what);
  return id.toLowerCase();
}

export function idOrNull(id: unknown, field: string): string | null {
  if (id === null || id === undefined || id === "") return null;
  if (typeof id !== "string" || !isValidId(id)) throw new ValidationError({ [field]: ["Not a valid id"] });
  return id.toLowerCase();
}

/** Trimmed, single spaces; '' when not a string. */
export const clean = (value: unknown): string => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");

/** Trimmed text or null when empty, cut to `max`. */
export const textOrNull = (value: unknown, max: number): string | null => {
  const text = clean(value);
  return text ? text.slice(0, max) : null;
};

export function failIf(problems: Record<string, string[]>): void {
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
}

export function problemsBag() {
  const problems: Record<string, string[]> = {};
  const add = (field: string, message: string) => (problems[field] ??= []).push(message);
  return { problems, add };
}

/** Money to 4 places; null when not a finite number at least 0. */
export function moneyOrNull(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 10_000) / 10_000;
}

/** A job's stage that changes nothing more. */
export function assertJobOpen(job: { number: string; stage: string }): void {
  if (job.stage === "collected" || job.stage === "cancelled") throw new ConflictError(`Job ${job.number} is ${job.stage}: its garments change no more`, { stage: job.stage });
}
