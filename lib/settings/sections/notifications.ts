import { isRecord } from "@/lib/utils";
import {
  addProblem,
  has,
  readBoolean,
  readInteger,
  requireInteger,
  type SectionProblems,
} from "./shared";

/**
 * Settings → Notifications (N1): which events reach the staff, and on which
 * channels; which reminders go out to customers; and the few numbers the
 * scheduled checks run by.
 *
 * - `events.<event>`: the staff's channels for each event. The in-app row is
 *   on by default; email and SMS start off (an email nobody asked for is
 *   noise, and every text is billed), so a business opts into each one.
 * - `customers.<reminder>`: what a customer is sent about their own account.
 *   Off by default: it leaves the business, so the owner decides.
 * - The numbers: how many days before a supplier bill falls due it is
 *   flagged, how old a credit sale is before its customer is reminded and how
 *   often again, how many days ahead expiring store credit is announced, the
 *   time of day by which every register should be closed, and the hour the
 *   daily digests go out (all in the business's timezone).
 * - The due reminder's steps (CRM 2 P24–P26): up to three, each after its
 *   own number of days and in its own words, and no reminder for less than
 *   `customerDueMinAmount`; optionally, past the last step, a follow-up task
 *   for the branch's manager. A business that never saved steps has one,
 *   made from `customerDueAfterDays` with today's words, so its reminders go
 *   out exactly as before.
 *
 * SMS only goes out once Settings → SMS is switched on and its sender passed
 * a test (lib/sms/sms-verification.ts); a channel ticked here before then
 * waits for that.
 *
 * Client-safe: the settings tab, the API and the dispatch read the same
 * shape, and every reader falls back to the default on a missing or
 * malformed value.
 */

/** The staff events, in the order the settings tab lists them. */
export const NOTIFICATION_EVENT_KEYS = [
  "lowStock",
  "outOfStock",
  "purchaseOverdue",
  "billDue",
  "customerDue",
  "registerLeftOpen",
  "oversold",
  "syncNeedsReview",
  "storeCreditExpiring",
  "recurringExpense",
  // G11: batches expiring within BATCH_EXPIRY_NOTICE_DAYS, or expired, still on a shelf.
  "batchExpiring",
  // HRM (docs/HRM_PLAN.md §4.11): a leave request to decide, a time entry nobody clocked out of, the
  // offline entries still to confirm, documents about to expire. Listed only while HR is on.
  "hrLeaveRequested",
  "hrMissingClockOut",
  "hrOfflinePunches",
  "hrDocumentExpiring",
  // HRM W2-C: what an employee with a login is told of their own work (P31): the bell by default.
  "hrRosterPublished",
  "hrShiftChanged",
  "hrLeaveDecided",
  // CRM 2 (docs/CRM_PLAN.md S4): a rating of 2 or less (P47), a follow-up task due today (P48), and a
  // serial an offline sale sold after it was sold elsewhere (P36). Off until the owner switches them on.
  "lowFeedback",
  "customerTaskDue",
  "serialConflict",
  // Gym & Club fixes (D20): a gym's morning digests per branch: memberships ending within the week, and members who have not come
  // for `memberAbsentDays`. Listed only for a gym.
  "membershipsEnding",
  "membersAbsent",
] as const;
export type NotificationEventKey = (typeof NOTIFICATION_EVENT_KEYS)[number];

/**
 * What a customer can be sent about their own account. `paymentReceived`
 * (docs/CRM_PLAN.md P14): a thank-you when they pay what they owe.
 * `pointsExpiring` (CRM 2 P33): their points run out in a few days.
 */
export const CUSTOMER_NOTICE_KEYS = ["dueReminder", "storeCreditExpiring", "paymentReceived", "pointsExpiring"] as const;
export type CustomerNoticeKey = (typeof CUSTOMER_NOTICE_KEYS)[number];

/** CRM 2 P24: the words a due reminder step may go out in: gentle (today's), firm, final. */
export const DUE_STEP_TEMPLATE_EVENTS = ["dueReminder", "dueReminderFirm", "dueReminderFinal"] as const;
export type DueStepTemplateEvent = (typeof DUE_STEP_TEMPLATE_EVENTS)[number];

/** One step of the due reminder: this many days past the due date, in these words. */
export interface CustomerDueStep {
  afterDays: number;
  templateEvent: DueStepTemplateEvent;
}

export const MAX_CUSTOMER_DUE_STEPS = 3;

/** The staff's bell, email, text and browser-push choices. Customer notices deliberately omit push. */
export const NOTIFICATION_CHANNELS = ["inApp", "email", "sms", "push"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export type EventChannels = Record<NotificationChannel, boolean>;
export type CustomerChannels = { email: boolean; sms: boolean };

export const BILL_DUE_DAYS_BOUNDS = { min: 0, max: 60, default: 3 } as const;
export const CUSTOMER_DUE_AFTER_DAYS_BOUNDS = { min: 0, max: 365, default: 30 } as const;
export const CUSTOMER_DUE_REPEAT_DAYS_BOUNDS = { min: 1, max: 90, default: 7 } as const;
export const STORE_CREDIT_NOTICE_DAYS_BOUNDS = { min: 1, max: 90, default: 7 } as const;
/** G11: how far ahead the batches-expiring digest looks. */
export const BATCH_EXPIRY_NOTICE_DAYS_BOUNDS = { min: 1, max: 365, default: 30 } as const;
export const DIGEST_HOUR_BOUNDS = { min: 0, max: 23, default: 8 } as const;
/** Gym & Club fixes (D20): a member with no visit for this many days is in the "Members not coming" digest. */
export const MEMBER_ABSENT_DAYS_BOUNDS = { min: 3, max: 120, default: 14 } as const;
export const DEFAULT_REGISTER_CLOSE_TIME = "23:00";
/** CRM 2 P25: the smallest due a reminder goes out for; 0 (today's rule): any due. */
export const CUSTOMER_DUE_MIN_AMOUNT_BOUNDS = { min: 0, max: 1_000_000_000, default: 0 } as const;

export interface NotificationSettings {
  events: Record<NotificationEventKey, EventChannels>;
  customers: Record<CustomerNoticeKey, CustomerChannels>;
  billDueDays: number;
  customerDueAfterDays: number;
  customerDueRepeatDays: number;
  /** CRM 2 P24: one to three steps, fewest days first; never empty (see the file's note). */
  customerDueSteps: CustomerDueStep[];
  customerDueMinAmount: number;
  /** CRM 2 P26: past the last step, a follow-up task for the branch's manager. */
  customerDueFollowUpTask: boolean;
  storeCreditNoticeDays: number;
  /** G11: batches expiring within this many days are in the morning digest. */
  batchExpiryNoticeDays: number;
  /** Gym & Club fixes (D20): days without a visit before a member is in the "Members not coming" digest. */
  memberAbsentDays: number;
  /** "HH:mm" in the business's timezone; a register still open after it is reported. */
  registerCloseTime: string;
  /** The hour (business timezone) from which the day's digests and reminders go out. */
  digestHour: number;
}

// Push defaults off: until a business explicitly enables a row, CRM 2 changes
// neither its deliveries nor the browser's permission prompt.
const STAFF_DEFAULT: EventChannels = { inApp: true, email: false, sms: false, push: false };
/**
 * Events that start off on every channel. An item running out reaches the
 * people of its branch at once, besides the morning's low-stock digest: useful
 * to some businesses, noise to others, so each switches it on. CRM 2's three
 * start off too (S4), as everything CRM 2 adds.
 */
const OFF_BY_DEFAULT: readonly NotificationEventKey[] = ["outOfStock", "lowFeedback", "customerTaskDue", "serialConflict"];
const CUSTOMER_DEFAULT: CustomerChannels = { email: false, sms: false };

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  events: Object.fromEntries(
    NOTIFICATION_EVENT_KEYS.map((key) => [key, OFF_BY_DEFAULT.includes(key) ? { inApp: false, email: false, sms: false, push: false } : { ...STAFF_DEFAULT }]),
  ) as Record<
    NotificationEventKey,
    EventChannels
  >,
  customers: Object.fromEntries(CUSTOMER_NOTICE_KEYS.map((key) => [key, { ...CUSTOMER_DEFAULT }])) as Record<
    CustomerNoticeKey,
    CustomerChannels
  >,
  billDueDays: BILL_DUE_DAYS_BOUNDS.default,
  customerDueAfterDays: CUSTOMER_DUE_AFTER_DAYS_BOUNDS.default,
  customerDueRepeatDays: CUSTOMER_DUE_REPEAT_DAYS_BOUNDS.default,
  customerDueSteps: [{ afterDays: CUSTOMER_DUE_AFTER_DAYS_BOUNDS.default, templateEvent: "dueReminder" }],
  customerDueMinAmount: CUSTOMER_DUE_MIN_AMOUNT_BOUNDS.default,
  customerDueFollowUpTask: false,
  storeCreditNoticeDays: STORE_CREDIT_NOTICE_DAYS_BOUNDS.default,
  batchExpiryNoticeDays: BATCH_EXPIRY_NOTICE_DAYS_BOUNDS.default,
  memberAbsentDays: MEMBER_ABSENT_DAYS_BOUNDS.default,
  registerCloseTime: DEFAULT_REGISTER_CLOSE_TIME,
  digestHour: DIGEST_HOUR_BOUNDS.default,
};

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** HRM: the events Settings → Notifications lists only while HR is switched on. */
export const HR_NOTIFICATION_EVENT_KEYS: readonly NotificationEventKey[] = [
  "hrLeaveRequested",
  "hrMissingClockOut",
  "hrOfflinePunches",
  "hrDocumentExpiring",
  "hrRosterPublished",
  "hrShiftChanged",
  "hrLeaveDecided",
];

/** Gym & Club fixes (D20): the events only a gym's Settings → Notifications lists. */
export const GYM_NOTIFICATION_EVENT_KEYS: readonly NotificationEventKey[] = ["membershipsEnding", "membersAbsent"];
/** Gym & Club fixes (D20): stock and buying rows a gym's page leaves out (their checks still run; a gym keeps no stock to tell of). */
export const NOT_FOR_GYM_EVENT_KEYS: readonly NotificationEventKey[] = ["lowStock", "purchaseOverdue", "batchExpiring", "oversold"];

/** The staff events Settings → Notifications lists for the shop: HR's while HR is on, a gym's for a gym. Pure. */
export function shownNotificationEvents(facts: { hrOn: boolean; businessType?: string | null }): NotificationEventKey[] {
  const gym = facts.businessType === "gym";
  return NOTIFICATION_EVENT_KEYS.filter(
    (event) =>
      (facts.hrOn || !HR_NOTIFICATION_EVENT_KEYS.includes(event)) &&
      (gym ? !NOT_FOR_GYM_EVENT_KEYS.includes(event) : !GYM_NOTIFICATION_EVENT_KEYS.includes(event)),
  );
}

export function isNotificationEventKey(value: unknown): value is NotificationEventKey {
  return typeof value === "string" && (NOTIFICATION_EVENT_KEYS as readonly string[]).includes(value);
}

function readChannels<T extends Record<string, boolean>>(raw: unknown, fallback: T): T {
  const stored = isRecord(raw) ? raw : {};
  return Object.fromEntries(
    Object.entries(fallback).map(([channel, value]) => [channel, readBoolean(stored[channel], value)]),
  ) as T;
}

function isDueStepTemplateEvent(value: unknown): value is DueStepTemplateEvent {
  return typeof value === "string" && (DUE_STEP_TEMPLATE_EVENTS as readonly string[]).includes(value);
}

/** A step list as saved, or null when it is not one: one to three steps, each known, fewest days first and never the same day twice. */
function readDueSteps(raw: unknown): CustomerDueStep[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_CUSTOMER_DUE_STEPS) return null;
  const steps: CustomerDueStep[] = [];
  for (const step of raw) {
    if (!isRecord(step) || !isDueStepTemplateEvent(step.templateEvent)) return null;
    const days = step.afterDays;
    const bounds = CUSTOMER_DUE_AFTER_DAYS_BOUNDS;
    if (typeof days !== "number" || !Number.isInteger(days) || days < bounds.min || days > bounds.max) return null;
    if (steps.length > 0 && days <= steps[steps.length - 1]!.afterDays) return null;
    steps.push({ afterDays: days, templateEvent: step.templateEvent });
  }
  return steps;
}

function readAmount(value: unknown, bounds: { min: number; max: number; default: number }): number {
  return typeof value === "number" && Number.isFinite(value) && value >= bounds.min && value <= bounds.max ? value : bounds.default;
}

export function normalizeNotificationSettings(raw: unknown): NotificationSettings {
  const stored = isRecord(raw) ? raw : {};
  const events = isRecord(stored.events) ? stored.events : {};
  const customers = isRecord(stored.customers) ? stored.customers : {};
  const defaults = DEFAULT_NOTIFICATION_SETTINGS;
  const customerDueAfterDays = readInteger(stored.customerDueAfterDays, CUSTOMER_DUE_AFTER_DAYS_BOUNDS);
  return {
    events: Object.fromEntries(
      NOTIFICATION_EVENT_KEYS.map((key) => [key, readChannels(events[key], defaults.events[key])]),
    ) as NotificationSettings["events"],
    customers: Object.fromEntries(
      CUSTOMER_NOTICE_KEYS.map((key) => [key, readChannels(customers[key], defaults.customers[key])]),
    ) as NotificationSettings["customers"],
    billDueDays: readInteger(stored.billDueDays, BILL_DUE_DAYS_BOUNDS),
    customerDueAfterDays,
    customerDueRepeatDays: readInteger(stored.customerDueRepeatDays, CUSTOMER_DUE_REPEAT_DAYS_BOUNDS),
    // CRM 2 P24: never saved (or not readable), one step from today's setting, in today's words.
    customerDueSteps: readDueSteps(stored.customerDueSteps) ?? [{ afterDays: customerDueAfterDays, templateEvent: "dueReminder" }],
    customerDueMinAmount: readAmount(stored.customerDueMinAmount, CUSTOMER_DUE_MIN_AMOUNT_BOUNDS),
    customerDueFollowUpTask: readBoolean(stored.customerDueFollowUpTask, defaults.customerDueFollowUpTask),
    storeCreditNoticeDays: readInteger(stored.storeCreditNoticeDays, STORE_CREDIT_NOTICE_DAYS_BOUNDS),
    batchExpiryNoticeDays: readInteger(stored.batchExpiryNoticeDays, BATCH_EXPIRY_NOTICE_DAYS_BOUNDS),
    memberAbsentDays: readInteger(stored.memberAbsentDays, MEMBER_ABSENT_DAYS_BOUNDS),
    registerCloseTime:
      typeof stored.registerCloseTime === "string" && TIME_PATTERN.test(stored.registerCloseTime)
        ? stored.registerCloseTime
        : defaults.registerCloseTime,
    digestHour: readInteger(stored.digestHour, DIGEST_HOUR_BOUNDS),
  };
}

function channelProblems(
  value: unknown,
  channels: readonly string[],
  field: string,
  problems: SectionProblems,
): void {
  if (!isRecord(value)) {
    addProblem(problems, field, "Expected the channels as an object");
    return;
  }
  for (const [channel, on] of Object.entries(value)) {
    if (!channels.includes(channel)) addProblem(problems, `${field}.${channel}`, "Unknown channel");
    else if (typeof on !== "boolean") addProblem(problems, `${field}.${channel}`, `${channel} must be true or false`);
  }
}

/** Validates a Settings → Notifications save in place. */
export function notificationProblems(data: Record<string, unknown>): SectionProblems {
  const problems: SectionProblems = {};
  if (has(data, "events")) {
    if (!isRecord(data.events)) addProblem(problems, "notifications.events", "Expected the events as an object");
    else {
      for (const [event, channels] of Object.entries(data.events)) {
        if (!isNotificationEventKey(event)) addProblem(problems, `notifications.events.${event}`, "Unknown event");
        else channelProblems(channels, NOTIFICATION_CHANNELS, `notifications.events.${event}`, problems);
      }
    }
  }
  if (has(data, "customers")) {
    if (!isRecord(data.customers)) addProblem(problems, "notifications.customers", "Expected the reminders as an object");
    else {
      for (const [notice, channels] of Object.entries(data.customers)) {
        if (!(CUSTOMER_NOTICE_KEYS as readonly string[]).includes(notice)) {
          addProblem(problems, `notifications.customers.${notice}`, "Unknown reminder");
        } else channelProblems(channels, ["email", "sms"], `notifications.customers.${notice}`, problems);
      }
    }
  }
  requireInteger(data, "billDueDays", BILL_DUE_DAYS_BOUNDS, problems, "notifications.billDueDays");
  requireInteger(data, "customerDueAfterDays", CUSTOMER_DUE_AFTER_DAYS_BOUNDS, problems, "notifications.customerDueAfterDays");
  requireInteger(data, "customerDueRepeatDays", CUSTOMER_DUE_REPEAT_DAYS_BOUNDS, problems, "notifications.customerDueRepeatDays");
  requireInteger(data, "storeCreditNoticeDays", STORE_CREDIT_NOTICE_DAYS_BOUNDS, problems, "notifications.storeCreditNoticeDays");
  requireInteger(data, "batchExpiryNoticeDays", BATCH_EXPIRY_NOTICE_DAYS_BOUNDS, problems, "notifications.batchExpiryNoticeDays");
  requireInteger(data, "memberAbsentDays", MEMBER_ABSENT_DAYS_BOUNDS, problems, "notifications.memberAbsentDays");
  requireInteger(data, "digestHour", DIGEST_HOUR_BOUNDS, problems, "notifications.digestHour");
  // CRM 2 P24–P26.
  if (has(data, "customerDueSteps")) {
    const steps = readDueSteps(data.customerDueSteps);
    if (!steps) {
      addProblem(
        problems,
        "notifications.customerDueSteps",
        `Give one to ${MAX_CUSTOMER_DUE_STEPS} steps, each later than the one before, between ${CUSTOMER_DUE_AFTER_DAYS_BOUNDS.min} and ${CUSTOMER_DUE_AFTER_DAYS_BOUNDS.max} days, in one of the reminder's words`,
      );
    } else {
      data.customerDueSteps = steps;
      // The first step is what "Remind about dues older than" was: kept the same for whatever still reads it.
      data.customerDueAfterDays = steps[0]!.afterDays;
    }
  }
  if (has(data, "customerDueMinAmount")) {
    const value = data.customerDueMinAmount;
    const bounds = CUSTOMER_DUE_MIN_AMOUNT_BOUNDS;
    if (typeof value !== "number" || !Number.isFinite(value) || value < bounds.min || value > bounds.max) {
      addProblem(problems, "notifications.customerDueMinAmount", "The smallest due reminded of is an amount, 0 or more");
    }
  }
  if (has(data, "customerDueFollowUpTask") && typeof data.customerDueFollowUpTask !== "boolean") {
    addProblem(problems, "notifications.customerDueFollowUpTask", "customerDueFollowUpTask must be true or false");
  }
  if (has(data, "registerCloseTime") && !(typeof data.registerCloseTime === "string" && TIME_PATTERN.test(data.registerCloseTime))) {
    addProblem(problems, "notifications.registerCloseTime", "registerCloseTime must be a time as HH:mm");
  }
  return problems;
}
