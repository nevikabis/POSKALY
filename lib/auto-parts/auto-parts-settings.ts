import { db } from "@/lib/pg/client";
import { autoPartsSettings } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { failIf, problemsBag } from "./auto-parts-access";

/**
 * BT P Auto Parts (D-777): the shop's auto parts settings, one row (`auto_parts_settings`); none saved: the defaults below,
 * which are an auto parts shop's starting values (10-auto-parts.md: a core returned within 30 days; a service every
 * 3,000 km or 90 days, a motorbike's common interval in Bangladesh; reminded 7 days or 300 km before it is due).
 * A setting of this type's own features, so it lives beside them and not in Posify's settings document.
 */
export interface AutoPartsSettings {
  coreReturnDays: number;
  remindersOn: boolean;
  reminderLeadDays: number;
  reminderLeadKm: number;
  serviceEveryKm: number;
  serviceEveryDays: number;
  kmPerDay: number;
  /** `{customer}`, `{vehicle}`, `{due}`, `{shop}` are filled in; null: the built-in words. */
  reminderTemplate: string | null;
}

export const AUTO_PARTS_DEFAULTS: Readonly<AutoPartsSettings> = Object.freeze({
  coreReturnDays: 30,
  remindersOn: true,
  reminderLeadDays: 7,
  reminderLeadKm: 300,
  serviceEveryKm: 3000,
  serviceEveryDays: 90,
  kmPerDay: 30,
  reminderTemplate: null,
});

export const DEFAULT_REMINDER_TEMPLATE = "Dear {customer}, your {vehicle} is due for service {due}. Visit {shop}.";

export async function readAutoPartsSettings(executor: Executor = db): Promise<AutoPartsSettings> {
  const [row] = await executor.select().from(autoPartsSettings).limit(1);
  if (!row) return { ...AUTO_PARTS_DEFAULTS };
  return {
    coreReturnDays: row.coreReturnDays,
    remindersOn: row.remindersOn,
    reminderLeadDays: row.reminderLeadDays,
    reminderLeadKm: row.reminderLeadKm,
    serviceEveryKm: row.serviceEveryKm,
    serviceEveryDays: row.serviceEveryDays,
    kmPerDay: row.kmPerDay,
    reminderTemplate: row.reminderTemplate ?? null,
  };
}

const between = (value: unknown, min: number, max: number) => typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

/** The problems of a settings change, by field (pure). */
export function autoPartsSettingsProblems(input: Partial<AutoPartsSettings>): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (input.coreReturnDays !== undefined && !between(input.coreReturnDays, 1, 365)) add("coreReturnDays", "1 to 365 days");
  if (input.reminderLeadDays !== undefined && !between(input.reminderLeadDays, 0, 60)) add("reminderLeadDays", "0 to 60 days");
  if (input.reminderLeadKm !== undefined && !between(input.reminderLeadKm, 0, 100000)) add("reminderLeadKm", "0 to 100,000 km");
  if (input.serviceEveryKm !== undefined && !between(input.serviceEveryKm, 1, 1000000)) add("serviceEveryKm", "1 to 1,000,000 km");
  if (input.serviceEveryDays !== undefined && !between(input.serviceEveryDays, 1, 3650)) add("serviceEveryDays", "1 to 3,650 days");
  if (input.kmPerDay !== undefined && !between(input.kmPerDay, 1, 2000)) add("kmPerDay", "1 to 2,000 km a day");
  if (input.remindersOn !== undefined && typeof input.remindersOn !== "boolean") add("remindersOn", "On or off");
  if (input.reminderTemplate !== undefined && input.reminderTemplate !== null && (typeof input.reminderTemplate !== "string" || input.reminderTemplate.length > 500)) add("reminderTemplate", "At most 500 characters");
  return problems;
}

/** Save what was sent; the rest stays (a first save starts from the defaults). */
export async function saveAutoPartsSettings(input: Partial<AutoPartsSettings>): Promise<AutoPartsSettings> {
  failIf(autoPartsSettingsProblems(input));
  const next = { ...(await readAutoPartsSettings()), ...Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) } as AutoPartsSettings;
  const template = typeof next.reminderTemplate === "string" && next.reminderTemplate.trim() ? next.reminderTemplate.trim() : null;
  const values = { ...next, reminderTemplate: template, updatedAt: new Date() };
  await db
    .insert(autoPartsSettings)
    .values(values)
    .onConflictDoUpdate({ target: [autoPartsSettings.key], set: values });
  return readAutoPartsSettings();
}
