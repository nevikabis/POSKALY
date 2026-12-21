import { asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { gymAccessSettings, gymFacilities, gymPlanAccess, locations, membershipPlans, type GymTimeWindowJson } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { NotFoundError } from "../../api/errors";
import { isValidId } from "../../ids";
import { actorId, failIf, idOrNotFound, numberIn, problemsBag, READ_ACCESS, requireAny, WRITE_FACILITIES, type GymViewer } from "../gym-access";
import { ALL_DAYS, daysProblems, minuteOfTime, OPEN_RULE, timeOfMinute, windowProblems, type PlanAccessRule } from "./access-rules";

/**
 * BT Wave 2 G2 Gym & Club (D-782): the gate's settings (one row, `gym_access_settings`; absent: the defaults) and each
 * membership plan's access (`gym_plan_access`; absent: every day, all day, every branch, every facility). Read with any gym
 * key; written with `gym.facilities`.
 */

export interface AccessSettingsView {
  denyOnDue: boolean;
  dueAllowance: number;
  graceDays: number;
  repeatScanSeconds: number;
  lateAfterMinutes: number;
  autoCloseHours: number;
}

export const DEFAULT_ACCESS_SETTINGS: AccessSettingsView = Object.freeze({ denyOnDue: true, dueAllowance: 0, graceDays: 0, repeatScanSeconds: 120, lateAfterMinutes: 10, autoCloseHours: 12 });

/** The settings inside a transaction (the gate) or for a reader; the defaults when none were saved. */
export async function accessSettingsOf(executor: Executor = db): Promise<AccessSettingsView> {
  const [row] = await executor.select().from(gymAccessSettings).limit(1);
  if (!row) return { ...DEFAULT_ACCESS_SETTINGS };
  return {
    denyOnDue: row.denyOnDue,
    dueAllowance: Number(row.dueAllowance),
    graceDays: row.graceDays,
    repeatScanSeconds: row.repeatScanSeconds,
    lateAfterMinutes: row.lateAfterMinutes,
    autoCloseHours: row.autoCloseHours,
  };
}

export async function readAccessSettings(viewer: GymViewer): Promise<AccessSettingsView> {
  requireAny(viewer, READ_ACCESS);
  return accessSettingsOf();
}

export async function saveAccessSettings(input: Partial<Record<keyof AccessSettingsView, unknown>>, viewer: GymViewer): Promise<AccessSettingsView> {
  requireAny(viewer, WRITE_FACILITIES);
  const current = await accessSettingsOf();
  const { problems, add } = problemsBag();
  const whole = (value: unknown, field: string, min: number, max: number, fallback: number) => {
    const number = numberIn(value, field, { min, max }, add);
    if (number !== null && !Number.isInteger(number)) add(field, "A whole number");
    return number ?? fallback;
  };
  const next: AccessSettingsView = {
    denyOnDue: typeof input.denyOnDue === "boolean" ? input.denyOnDue : current.denyOnDue,
    dueAllowance: numberIn(input.dueAllowance, "dueAllowance", { min: 0, max: 1e12 }, add) ?? current.dueAllowance,
    graceDays: whole(input.graceDays, "graceDays", 0, 60, current.graceDays),
    repeatScanSeconds: whole(input.repeatScanSeconds, "repeatScanSeconds", 0, 3600, current.repeatScanSeconds),
    lateAfterMinutes: whole(input.lateAfterMinutes, "lateAfterMinutes", 1, 1440, current.lateAfterMinutes),
    autoCloseHours: whole(input.autoCloseHours, "autoCloseHours", 1, 48, current.autoCloseHours),
  };
  failIf(problems);
  const values = { ...next, updatedBy: actorId(viewer), updatedAt: new Date() };
  await db.insert(gymAccessSettings).values({ ...values, _id: "gym-access-settings" }).onConflictDoUpdate({ target: [gymAccessSettings._id], set: values });
  return accessSettingsOf();
}

// ------------------------------------------------------------------ a plan's access

export interface PlanAccessView extends Omit<PlanAccessRule, "windows"> {
  /** Time windows on the business clock ("06:00"–"10:00"); empty: all day. */
  windows: { start: string; end: string }[];
  planId: string;
  planName: string;
  saved: boolean;
  locations: { id: string; name: string }[];
  facilities: { id: string; name: string }[];
}

function ruleOf(row: typeof gymPlanAccess.$inferSelect | undefined | null): PlanAccessRule {
  if (!row) return OPEN_RULE;
  return {
    days: Array.isArray(row.days) && row.days.length ? row.days : ALL_DAYS,
    windows: Array.isArray(row.windows) ? row.windows : [],
    locationIds: Array.isArray(row.locationIds) ? row.locationIds : [],
    allFacilities: row.allFacilities,
    facilityIds: Array.isArray(row.facilityIds) ? row.facilityIds : [],
    visitsPerDay: row.visitsPerDay ?? null,
  };
}

/** The rules of several plans, by plan id (the gate's facts); a plan without a row is left out (OPEN_RULE). */
export async function rulesOfPlans(planIds: readonly string[], executor: Executor = db): Promise<Record<string, PlanAccessRule>> {
  const ids = [...new Set(planIds)];
  if (ids.length === 0) return {};
  const rows = await executor.select().from(gymPlanAccess).where(inArray(gymPlanAccess.planId, ids));
  return Object.fromEntries(rows.map((row) => [row.planId, ruleOf(row)]));
}

const timesOf = (rule: PlanAccessRule) => rule.windows.map((window) => ({ start: timeOfMinute(window.from), end: timeOfMinute(window.to) }));

async function namesOf(rule: PlanAccessRule) {
  const locationRows = rule.locationIds.length ? await db.select({ id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, [...rule.locationIds])) : [];
  const facilityRows = rule.facilityIds.length ? await db.select({ id: gymFacilities._id, name: gymFacilities.name }).from(gymFacilities).where(inArray(gymFacilities._id, [...rule.facilityIds])) : [];
  return { locations: locationRows, facilities: facilityRows };
}

/** Every membership plan with its access (the open rule for a plan with none). */
export async function listPlanAccess(viewer: GymViewer): Promise<PlanAccessView[]> {
  requireAny(viewer, [...READ_ACCESS, "memberships.view"]);
  const rows = await db
    .select({ id: membershipPlans._id, name: membershipPlans.name, access: gymPlanAccess })
    .from(membershipPlans)
    .leftJoin(gymPlanAccess, eq(gymPlanAccess.planId, membershipPlans._id))
    .orderBy(asc(membershipPlans.name))
    .limit(500);
  const views: PlanAccessView[] = [];
  for (const row of rows) {
    const rule = ruleOf(row.access);
    views.push({ planId: row.id, planName: row.name, saved: Boolean(row.access), ...rule, windows: timesOf(rule), ...(await namesOf(rule)) });
  }
  return views;
}

export async function readPlanAccess(planId: string, viewer: GymViewer): Promise<PlanAccessView> {
  requireAny(viewer, [...READ_ACCESS, "memberships.view"]);
  const id = idOrNotFound(planId, "Membership plan");
  const [row] = await db.select({ id: membershipPlans._id, name: membershipPlans.name, access: gymPlanAccess }).from(membershipPlans).leftJoin(gymPlanAccess, eq(gymPlanAccess.planId, membershipPlans._id)).where(eq(membershipPlans._id, id)).limit(1);
  if (!row) throw new NotFoundError("Membership plan");
  const rule = ruleOf(row.access);
  return { planId: row.id, planName: row.name, saved: Boolean(row.access), ...rule, windows: timesOf(rule), ...(await namesOf(rule)) };
}

export interface PlanAccessInput {
  days?: number[];
  /** "HH:MM" on the business clock; "24:00" is the end of the day. */
  windows?: { start: string; end: string }[];
  locationIds?: string[];
  allFacilities?: boolean;
  facilityIds?: string[];
  visitsPerDay?: number | null;
}

function idList(values: unknown, field: string, add: (field: string, message: string) => void): string[] {
  if (values === undefined || values === null) return [];
  if (!Array.isArray(values) || values.length > 100) {
    add(field, "A list of up to 100 ids");
    return [];
  }
  const ids = values.map((value) => (typeof value === "string" && isValidId(value) ? value.toLowerCase() : null));
  if (ids.some((id) => id === null)) add(field, "Not a valid id");
  return [...new Set(ids.filter((id): id is string => id !== null))];
}

export async function savePlanAccess(planId: string, input: PlanAccessInput, viewer: GymViewer): Promise<PlanAccessView> {
  requireAny(viewer, WRITE_FACILITIES);
  const id = idOrNotFound(planId, "Membership plan");
  const { problems, add } = problemsBag();
  const days = Array.isArray(input.days) ? [...new Set(input.days)].sort((a, b) => a - b) : [...ALL_DAYS];
  const dayProblem = daysProblems(Array.isArray(input.days) ? input.days : days);
  if (dayProblem) add("days", dayProblem);
  const windows: GymTimeWindowJson[] = Array.isArray(input.windows) ? input.windows.map((window) => ({ from: minuteOfTime(window?.start) ?? -1, to: minuteOfTime(window?.end) ?? -1 })) : [];
  const windowProblem = windowProblems(windows);
  if (windowProblem) add("windows", windowProblem);
  const locationIds = idList(input.locationIds, "locationIds", add);
  const facilityIds = idList(input.facilityIds, "facilityIds", add);
  const allFacilities = input.allFacilities !== false;
  if (!allFacilities && facilityIds.length === 0) add("facilityIds", "Choose the facilities, or allow them all");
  const visitsPerDay = numberIn(input.visitsPerDay, "visitsPerDay", { min: 1, max: 20 }, add);
  if (visitsPerDay !== null && !Number.isInteger(visitsPerDay)) add("visitsPerDay", "A whole number");
  failIf(problems);
  const [plan] = await db.select({ id: membershipPlans._id }).from(membershipPlans).where(eq(membershipPlans._id, id)).limit(1);
  if (!plan) throw new NotFoundError("Membership plan");
  if (locationIds.length) {
    const found = await db.select({ id: locations._id }).from(locations).where(inArray(locations._id, locationIds));
    if (found.length !== locationIds.length) failIf({ locationIds: ["A branch was not found"] });
  }
  if (facilityIds.length) {
    const found = await db.select({ id: gymFacilities._id }).from(gymFacilities).where(inArray(gymFacilities._id, facilityIds));
    if (found.length !== facilityIds.length) failIf({ facilityIds: ["A facility was not found"] });
  }
  const values = {
    planId: id,
    days,
    windows: [...windows].sort((a, b) => a.from - b.from),
    locationIds,
    allFacilities,
    facilityIds: allFacilities ? [] : facilityIds,
    visitsPerDay,
    updatedBy: actorId(viewer),
    updatedAt: new Date(),
  };
  await db.insert(gymPlanAccess).values(values).onConflictDoUpdate({ target: [gymPlanAccess.planId], set: values });
  return readPlanAccess(id, viewer);
}
