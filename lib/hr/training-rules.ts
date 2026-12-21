import { addMonthsToDay } from "@/lib/hr/leave-rules";

/**
 * Training (docs/HRM2_PLAN.md §4.14), pure: when a record runs out, where a
 * person stands on a training they must have, and when the reminder is due.
 *
 * A record "expires on" a day: it still holds that day, and has run out the
 * day after. A training with no months never runs out.
 *
 * Client-safe.
 */

export const TRAINING_NAME_MAX = 120;
export const TRAINING_NOTE_MAX = 500;
export const TRAINING_MONTHS_MAX = 600;

/** The day a record runs out: the day it was done plus the training's months; none when it never does. */
export function trainingExpiry(doneOn: string, validMonths: number | null | undefined): string | null {
  if (!validMonths || validMonths <= 0) return null;
  return addMonthsToDay(doneOn, validMonths);
}

export const TRAINING_STATES = ["valid", "expiring", "expired", "missing"] as const;
export type TrainingState = (typeof TRAINING_STATES)[number];

/** A day plus some days, as text (UTC calendar arithmetic, no time zone). */
function plusDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * Where someone stands on one training today: no record, run out, running
 * out within the notice days, or good.
 */
export function trainingState(record: { expiresOn: string | null } | null | undefined, today: string, noticeDays: number): TrainingState {
  if (!record) return "missing";
  if (record.expiresOn === null) return "valid";
  if (record.expiresOn < today) return "expired";
  if (record.expiresOn <= plusDays(today, noticeDays)) return "expiring";
  return "valid";
}

/** Whether the reminder for a record is due today: it runs out within the notice days, or already has. */
export function trainingNoticeDue(expiresOn: string | null, today: string, noticeDays: number): boolean {
  return expiresOn !== null && expiresOn <= plusDays(today, noticeDays);
}

/**
 * Each training's latest record: the one done last (the later made on the
 * same day). A newer record replaces an older one, so an old expiry no
 * longer counts once it was done again.
 */
export function latestRecords<T extends { trainingId: string; doneOn: string; createdAt: string | Date }>(records: readonly T[]): Map<string, T> {
  const latest = new Map<string, T>();
  const stamp = (value: string | Date) => (typeof value === "string" ? value : value.toISOString());
  for (const record of records) {
    const kept = latest.get(record.trainingId);
    if (!kept || record.doneOn > kept.doneOn || (record.doneOn === kept.doneOn && stamp(record.createdAt) > stamp(kept.createdAt))) latest.set(record.trainingId, record);
  }
  return latest;
}
