import { db } from "@/lib/pg/client";
import { CATERING_BILL_GUESTS, ctrSettings, type CateringBillGuests, type CateringCancelStep } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { audit } from "@/lib/audit";
import { CATERING_KEYS, CATERING_READERS, failIf, problemsBag, requireCatering, wholeIn, type CateringActor } from "./catering-actor";

/**
 * BT C1 Catering (D-805; 19-catering.md §9.3): Settings → Catering, one row per shop (`ctr_settings`); none saved: the defaults
 * below (the owner's Q3, Q4 and Q8). A setting of the catering module's own, so it lives beside it and not in Posify's
 * settings document (as Hotel's). `catering.manage` changes it; whoever reads the events reads it.
 *
 *   minAdvancePercent        the first instalment's share of the contract a confirm needs (30)
 *   cancelSteps              cancelled at least `daysBefore` days ahead of the first session (one session: its own day), keep
 *                            `keepPercent` of the contract (that session's share), never more than was paid: 30+ days 10%,
 *                            7–29 days 50%, under 7 days 100%
 *   billGuests               the guests the final bill counts: the larger of guaranteed and served (`max`), or one of them
 *   guestLockDays            the guaranteed count is fixed this many days before a session (3)
 *   productionBufferPercent  C3: the cooking plan's margin over the portions (5)
 *   dailyGuestCapacity       the guests the kitchen serves in a day; more is a warning on the calendar, never a refusal (none)
 *   reminderDaysBefore       C2: the instalment reminder's lead (2)
 */
export interface CateringSettings {
  minAdvancePercent: number;
  cancelSteps: CateringCancelStep[];
  billGuests: CateringBillGuests;
  guestLockDays: number;
  productionBufferPercent: number;
  dailyGuestCapacity: number | null;
  reminderDaysBefore: number;
}

export const CATERING_DEFAULTS: Readonly<CateringSettings> = Object.freeze({
  minAdvancePercent: 30,
  cancelSteps: [
    { daysBefore: 30, keepPercent: 10 },
    { daysBefore: 7, keepPercent: 50 },
    { daysBefore: 0, keepPercent: 100 },
  ],
  billGuests: "max",
  guestLockDays: 3,
  productionBufferPercent: 5,
  dailyGuestCapacity: null,
  reminderDaysBefore: 2,
});

const defaults = (): CateringSettings => ({ ...CATERING_DEFAULTS, cancelSteps: CATERING_DEFAULTS.cancelSteps.map((step) => ({ ...step })) });

/** The steps, the longest lead first. */
export function sortedSteps(steps: readonly CateringCancelStep[]): CateringCancelStep[] {
  return [...steps].map((step) => ({ daysBefore: step.daysBefore, keepPercent: step.keepPercent })).sort((a, b) => b.daysBefore - a.daysBefore);
}

/** The shop's catering settings (the defaults while none were saved), on `executor` when given (C2–C4 read them in their transaction). */
export async function readCateringSettings(executor: Executor = db): Promise<CateringSettings> {
  const [row] = await executor.select().from(ctrSettings).limit(1);
  if (!row) return defaults();
  return {
    minAdvancePercent: row.minAdvancePercent,
    cancelSteps: sortedSteps(Array.isArray(row.cancelSteps) && row.cancelSteps.length > 0 ? row.cancelSteps : CATERING_DEFAULTS.cancelSteps),
    billGuests: row.billGuests,
    guestLockDays: row.guestLockDays,
    productionBufferPercent: row.productionBufferPercent,
    dailyGuestCapacity: row.dailyGuestCapacity ?? null,
    reminderDaysBefore: row.reminderDaysBefore,
  };
}

export async function cateringSettingsFor(actor: CateringActor): Promise<CateringSettings> {
  requireCatering(actor, CATERING_READERS);
  return readCateringSettings();
}

/** The problems of a settings change, by field (pure). */
export function cateringSettingsProblems(input: Partial<CateringSettings>): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (input.minAdvancePercent !== undefined && !wholeIn(input.minAdvancePercent, 0, 100)) add("minAdvancePercent", "0 to 100 percent");
  if (input.billGuests !== undefined && !(CATERING_BILL_GUESTS as readonly string[]).includes(input.billGuests)) add("billGuests", "Choose max, guaranteed or served");
  if (input.guestLockDays !== undefined && !wholeIn(input.guestLockDays, 0, 60)) add("guestLockDays", "0 to 60 days");
  if (input.productionBufferPercent !== undefined && !wholeIn(input.productionBufferPercent, 0, 100)) add("productionBufferPercent", "0 to 100 percent");
  if (input.reminderDaysBefore !== undefined && !wholeIn(input.reminderDaysBefore, 0, 60)) add("reminderDaysBefore", "0 to 60 days");
  if (input.dailyGuestCapacity !== undefined && input.dailyGuestCapacity !== null && !wholeIn(input.dailyGuestCapacity, 1, 1_000_000)) add("dailyGuestCapacity", "1 to 1,000,000 guests, or none");
  if (input.cancelSteps !== undefined) {
    const steps = input.cancelSteps;
    if (!Array.isArray(steps) || steps.length === 0 || steps.length > 10) add("cancelSteps", "1 to 10 steps");
    else {
      const days = new Set<number>();
      for (const step of steps) {
        if (!step || !wholeIn(step.daysBefore, 0, 3650) || !wholeIn(step.keepPercent, 0, 100)) add("cancelSteps", "Each step: 0 to 3650 days before, keep 0 to 100 percent");
        else if (days.has(step.daysBefore)) add("cancelSteps", "Each number of days once");
        else days.add(step.daysBefore);
      }
      if (!days.has(0)) add("cancelSteps", "A step for 0 days (cancelled on the day) is needed");
      const sorted = sortedSteps(steps.filter((step) => step && wholeIn(step.daysBefore, 0, 3650) && wholeIn(step.keepPercent, 0, 100)));
      for (let index = 1; index < sorted.length; index += 1) {
        if (sorted[index]!.keepPercent < sorted[index - 1]!.keepPercent) add("cancelSteps", "A later cancellation cannot keep less than an earlier one");
      }
    }
  }
  return problems;
}

/** Save what was sent; the rest stays (a first save starts from the defaults). */
export async function saveCateringSettings(input: Partial<CateringSettings>, actor: CateringActor): Promise<CateringSettings> {
  requireCatering(actor, CATERING_KEYS.manage);
  failIf(cateringSettingsProblems(input));
  const sent = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<CateringSettings>;
  const before = await readCateringSettings();
  const next: CateringSettings = { ...before, ...sent, cancelSteps: sortedSteps(sent.cancelSteps ?? before.cancelSteps) };
  const values = { ...next, updatedAt: new Date() };
  await db.insert(ctrSettings).values(values).onConflictDoUpdate({ target: [ctrSettings.singleton], set: values });
  await audit(actor.audit, { action: "SETTINGS_CHANGE", resource: "cateringEvent", resourceName: "Catering settings", changes: { before: { ...before }, after: { ...next }, summary: "Catering settings changed" } });
  return readCateringSettings();
}

/**
 * The percent of the contract kept when cancelled `daysBefore` days ahead (pure): the step with the longest lead the
 * cancellation still meets; a cancellation after the day (negative) keeps the last step's.
 */
export function keepPercentFor(steps: readonly CateringCancelStep[], daysBefore: number): number {
  const sorted = sortedSteps(steps);
  for (const step of sorted) if (daysBefore >= step.daysBefore) return step.keepPercent;
  return sorted[sorted.length - 1]?.keepPercent ?? 100;
}
