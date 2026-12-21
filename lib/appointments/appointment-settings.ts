import { isRecord } from "@/lib/utils";
import { addProblem, has, readBoolean, readInteger, readText, type SectionProblems } from "@/lib/settings/sections/shared";

/**
 * CG3 W3-T3 (design/SV.md SV4 "Policies and reminders", SV5 "Booking page"): the shop's appointment policy, kept as the
 * `appointments` section of Settings (the W2-J join registers the section: join note W3-T3, "Settings"). Pure and
 * client-safe: the screens read it, the API validates with it, the services read it through `readAppointmentSettings`
 * (./appointment-config.ts).
 *
 * One policy for the business (SV4); the booking page is per branch (SV5, `bookingPages`, keyed by branch id). The
 * staff levels of SV3 ("Manage levels") are the section's `levels`: the id is what `staff_service_levels.level_id` and
 * `service_level_prices.level_id` keep, so a rename changes nothing.
 */

export const LATE_ACTIONS = ["keep_deposit", "fee", "nothing"] as const;
export type LateAction = (typeof LATE_ACTIONS)[number];

export const MESSAGE_CHANNELS = ["sms", "email", "whatsapp", "telegram"] as const;
export type MessageChannel = (typeof MESSAGE_CHANNELS)[number];

export const DEFAULT_DEPOSIT_KINDS = ["none", "fixed", "percent"] as const;
export type DefaultDepositKind = (typeof DEFAULT_DEPOSIT_KINDS)[number];

export const EMAIL_FIELD_MODES = ["required", "optional", "hidden"] as const;
export type EmailFieldMode = (typeof EMAIL_FIELD_MODES)[number];
export const NOTE_FIELD_MODES = ["optional", "hidden"] as const;
export type NoteFieldMode = (typeof NOTE_FIELD_MODES)[number];

export const BOOKING_AUDIENCES = ["anyone", "signed_in"] as const;
export type BookingAudience = (typeof BOOKING_AUDIENCES)[number];

export interface LatePolicy {
  action: LateAction;
  /** `fee`: the amount asked. */
  fee: number;
}

export interface MessageRule {
  on: boolean;
  channels: MessageChannel[];
}

export interface StaffLevel {
  id: string;
  name: string;
}

export interface BookingPageSettings {
  enabled: boolean;
  intro: string;
  showPrices: boolean;
  chooseStaff: boolean;
  showStaffPhotos: boolean;
  email: EmailFieldMode;
  note: NoteFieldMode;
  who: BookingAudience;
}

export interface AppointmentSettings {
  // SV4 Booking window
  /** Book at least this many hours ahead. */
  minNoticeHours: number;
  /** Book up to this many days ahead. */
  maxAheadDays: number;
  /** The time step of the free-time chips, in minutes. */
  stepMinutes: number;
  // SV4 Cancellation and no-show
  freeCancelHours: number;
  lateCancel: LatePolicy;
  noShow: LatePolicy;
  // SV4 Deposits
  defaultDepositKind: DefaultDepositKind;
  defaultDepositValue: number | null;
  /** SV28: a customer with a covering package or membership pays no deposit. */
  noDepositForPackageHolders: boolean;
  /** The unpaid online deposit releases its time after this many minutes (SV11: 15). */
  unpaidDepositReleaseMinutes: number;
  // SV4 Reschedule requests
  requestsEnabled: boolean;
  /** The request expires when not answered within this many hours. */
  requestAnswerHours: number;
  // SV4 Waiting list
  waitlistEnabled: boolean;
  waitlistHoldMinutes: number;
  // SV4 Messages
  confirmation: MessageRule;
  reminder24: MessageRule;
  reminder2: MessageRule;
  moved: MessageRule;
  // SV3 levels, SV5 pages
  levels: StaffLevel[];
  bookingPages: Record<string, BookingPageSettings>;
  /**
   * BT T2 Clinic (D-755): Appointments → Staff and skills offers each person a doctor's profile (chamber hours, consultation
   * fees, own serial). Off by default; a clinic starts with it on (its type default, platform industries/type-defaults.ts).
   */
  doctorProfiles: boolean;
}

export const APPOINTMENT_BOUNDS = {
  minNoticeHours: { min: 0, max: 720 },
  maxAheadDays: { min: 1, max: 365 },
  stepMinutes: { min: 5, max: 120 },
  freeCancelHours: { min: 0, max: 720 },
  fee: { min: 0, max: 1_000_000_000 },
  unpaidDepositReleaseMinutes: { min: 5, max: 1440 },
  requestAnswerHours: { min: 1, max: 336 },
  waitlistHoldMinutes: { min: 5, max: 1440 },
  levels: { max: 12, name: 40 },
  intro: 280,
  bookingPages: { max: 500 },
} as const;

const ALLOWED_STEPS = [5, 10, 15, 20, 30, 60];

export const DEFAULT_APPOINTMENT_SETTINGS: AppointmentSettings = {
  minNoticeHours: 2,
  maxAheadDays: 60,
  stepMinutes: 15,
  freeCancelHours: 24,
  lateCancel: { action: "keep_deposit", fee: 0 },
  noShow: { action: "keep_deposit", fee: 0 },
  defaultDepositKind: "none",
  defaultDepositValue: null,
  noDepositForPackageHolders: true,
  unpaidDepositReleaseMinutes: 15,
  requestsEnabled: true,
  requestAnswerHours: 12,
  waitlistEnabled: true,
  waitlistHoldMinutes: 30,
  confirmation: { on: true, channels: ["sms"] },
  reminder24: { on: true, channels: ["sms"] },
  reminder2: { on: true, channels: ["sms"] },
  moved: { on: true, channels: ["sms"] },
  levels: [],
  bookingPages: {},
  doctorProfiles: false,
};

export const DEFAULT_BOOKING_PAGE: BookingPageSettings = {
  enabled: false,
  intro: "",
  showPrices: true,
  chooseStaff: true,
  showStaffPhotos: true,
  email: "optional",
  note: "optional",
  who: "anyone",
};

const ID = /^[0-9a-f]{24}$/;

function oneOf<T extends string>(values: readonly T[], value: unknown, fallback: T): T {
  return typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T) : fallback;
}

function amount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= APPOINTMENT_BOUNDS.fee.min && value <= APPOINTMENT_BOUNDS.fee.max ? Math.round(value * 100) / 100 : 0;
}

function latePolicyOf(value: unknown, fallback: LatePolicy): LatePolicy {
  if (!isRecord(value)) return { ...fallback };
  const action = oneOf(LATE_ACTIONS, value.action, fallback.action);
  return { action, fee: action === "fee" ? amount(value.fee) : 0 };
}

function messageOf(value: unknown, fallback: MessageRule): MessageRule {
  if (!isRecord(value)) return { on: fallback.on, channels: [...fallback.channels] };
  const channels = Array.isArray(value.channels) ? [...new Set(value.channels.filter((c): c is MessageChannel => (MESSAGE_CHANNELS as readonly unknown[]).includes(c)))] : fallback.channels;
  return { on: readBoolean(value.on, fallback.on), channels };
}

function levelsOf(value: unknown): StaffLevel[] {
  if (!Array.isArray(value)) return [];
  const levels: StaffLevel[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.id !== "string" || !ID.test(entry.id)) continue;
    const name = readText(entry.name, APPOINTMENT_BOUNDS.levels.name);
    if (!name || levels.some((kept) => kept.id === entry.id || kept.name.toLowerCase() === name.toLowerCase())) continue;
    levels.push({ id: entry.id, name });
    if (levels.length >= APPOINTMENT_BOUNDS.levels.max) break;
  }
  return levels;
}

export function normalizeBookingPage(value: unknown): BookingPageSettings {
  const data = isRecord(value) ? value : {};
  return {
    enabled: readBoolean(data.enabled, DEFAULT_BOOKING_PAGE.enabled),
    intro: readText(data.intro, APPOINTMENT_BOUNDS.intro),
    showPrices: readBoolean(data.showPrices, DEFAULT_BOOKING_PAGE.showPrices),
    chooseStaff: readBoolean(data.chooseStaff, DEFAULT_BOOKING_PAGE.chooseStaff),
    showStaffPhotos: readBoolean(data.showStaffPhotos, DEFAULT_BOOKING_PAGE.showStaffPhotos),
    email: oneOf(EMAIL_FIELD_MODES, data.email, DEFAULT_BOOKING_PAGE.email),
    note: oneOf(NOTE_FIELD_MODES, data.note, DEFAULT_BOOKING_PAGE.note),
    who: oneOf(BOOKING_AUDIENCES, data.who, DEFAULT_BOOKING_PAGE.who),
  };
}

/** The settings as kept: every field present, an unknown or malformed value read as its default. */
export function normalizeAppointmentSettings(value: unknown): AppointmentSettings {
  const data = isRecord(value) ? value : {};
  const d = DEFAULT_APPOINTMENT_SETTINGS;
  const pages: Record<string, BookingPageSettings> = {};
  if (isRecord(data.bookingPages)) {
    for (const [locationId, page] of Object.entries(data.bookingPages).slice(0, APPOINTMENT_BOUNDS.bookingPages.max)) {
      if (ID.test(locationId)) pages[locationId] = normalizeBookingPage(page);
    }
  }
  const depositKind = oneOf(DEFAULT_DEPOSIT_KINDS, data.defaultDepositKind, d.defaultDepositKind);
  const depositValue = typeof data.defaultDepositValue === "number" && data.defaultDepositValue > 0 ? data.defaultDepositValue : null;
  return {
    minNoticeHours: readInteger(data.minNoticeHours, { ...APPOINTMENT_BOUNDS.minNoticeHours, default: d.minNoticeHours }),
    maxAheadDays: readInteger(data.maxAheadDays, { ...APPOINTMENT_BOUNDS.maxAheadDays, default: d.maxAheadDays }),
    stepMinutes: typeof data.stepMinutes === "number" && ALLOWED_STEPS.includes(data.stepMinutes) ? data.stepMinutes : d.stepMinutes,
    freeCancelHours: readInteger(data.freeCancelHours, { ...APPOINTMENT_BOUNDS.freeCancelHours, default: d.freeCancelHours }),
    lateCancel: latePolicyOf(data.lateCancel, d.lateCancel),
    noShow: latePolicyOf(data.noShow, d.noShow),
    defaultDepositKind: depositKind,
    defaultDepositValue: depositKind === "none" ? null : depositKind === "percent" && depositValue !== null && depositValue > 100 ? null : depositValue,
    noDepositForPackageHolders: readBoolean(data.noDepositForPackageHolders, d.noDepositForPackageHolders),
    unpaidDepositReleaseMinutes: readInteger(data.unpaidDepositReleaseMinutes, { ...APPOINTMENT_BOUNDS.unpaidDepositReleaseMinutes, default: d.unpaidDepositReleaseMinutes }),
    requestsEnabled: readBoolean(data.requestsEnabled, d.requestsEnabled),
    requestAnswerHours: readInteger(data.requestAnswerHours, { ...APPOINTMENT_BOUNDS.requestAnswerHours, default: d.requestAnswerHours }),
    waitlistEnabled: readBoolean(data.waitlistEnabled, d.waitlistEnabled),
    waitlistHoldMinutes: readInteger(data.waitlistHoldMinutes, { ...APPOINTMENT_BOUNDS.waitlistHoldMinutes, default: d.waitlistHoldMinutes }),
    confirmation: messageOf(data.confirmation, d.confirmation),
    reminder24: messageOf(data.reminder24, d.reminder24),
    reminder2: messageOf(data.reminder2, d.reminder2),
    moved: messageOf(data.moved, d.moved),
    levels: levelsOf(data.levels),
    bookingPages: pages,
    doctorProfiles: readBoolean(data.doctorProfiles, d.doctorProfiles),
  };
}

/** A branch's booking page, its defaults when it has none (a page is off until the branch turns it on). */
export function bookingPageOf(settings: AppointmentSettings, locationId: string): BookingPageSettings {
  return settings.bookingPages[locationId] ?? { ...DEFAULT_BOOKING_PAGE };
}

function integerProblem(data: Record<string, unknown>, key: keyof typeof APPOINTMENT_BOUNDS, problems: SectionProblems): void {
  if (!has(data, key)) return;
  const bounds = APPOINTMENT_BOUNDS[key] as { min: number; max: number };
  const value = data[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < bounds.min || value > bounds.max) addProblem(problems, key, `${key} must be a whole number between ${bounds.min} and ${bounds.max}`);
}

/** What a save refuses (SV4's inline errors): a value outside its bounds, a late fee without an amount, a bad deposit. */
export function appointmentSettingsProblems(data: Record<string, unknown>): SectionProblems {
  const problems: SectionProblems = {};
  for (const key of ["minNoticeHours", "maxAheadDays", "freeCancelHours", "unpaidDepositReleaseMinutes", "requestAnswerHours", "waitlistHoldMinutes"] as const) integerProblem(data, key, problems);
  if (has(data, "stepMinutes") && !(typeof data.stepMinutes === "number" && ALLOWED_STEPS.includes(data.stepMinutes))) addProblem(problems, "stepMinutes", `The time step is one of ${ALLOWED_STEPS.join(", ")} minutes`);
  for (const key of ["lateCancel", "noShow"] as const) {
    if (!has(data, key)) continue;
    const policy = data[key];
    if (!isRecord(policy) || !(LATE_ACTIONS as readonly unknown[]).includes(policy.action)) addProblem(problems, key, `Choose keep the deposit, charge a fee or nothing`);
    else if (policy.action === "fee" && !(typeof policy.fee === "number" && policy.fee > 0 && policy.fee <= APPOINTMENT_BOUNDS.fee.max)) addProblem(problems, `${key}.fee`, "Give the fee");
  }
  if (has(data, "defaultDepositKind")) {
    if (!(DEFAULT_DEPOSIT_KINDS as readonly unknown[]).includes(data.defaultDepositKind)) addProblem(problems, "defaultDepositKind", "Choose none, fixed or percent");
    else if (data.defaultDepositKind !== "none") {
      const value = data.defaultDepositValue;
      if (typeof value !== "number" || !(value > 0) || (data.defaultDepositKind === "percent" && value > 100)) addProblem(problems, "defaultDepositValue", data.defaultDepositKind === "percent" ? "Give a percent between 0 and 100" : "Give the deposit amount");
    }
  }
  if (has(data, "levels")) {
    const levels = data.levels;
    if (!Array.isArray(levels) || levels.length > APPOINTMENT_BOUNDS.levels.max) addProblem(problems, "levels", `At most ${APPOINTMENT_BOUNDS.levels.max} levels`);
    else {
      const seen = new Set<string>();
      for (const level of levels) {
        const name = isRecord(level) && typeof level.name === "string" ? level.name.trim().toLowerCase() : "";
        if (!isRecord(level) || typeof level.id !== "string" || !ID.test(level.id) || !name || name.length > APPOINTMENT_BOUNDS.levels.name || seen.has(name)) {
          addProblem(problems, "levels", "Each level has its own name");
          break;
        }
        seen.add(name);
      }
    }
  }
  if (has(data, "bookingPages")) {
    const pages = data.bookingPages;
    if (!isRecord(pages)) addProblem(problems, "bookingPages", "Booking pages are kept by branch");
    else {
      for (const [locationId, page] of Object.entries(pages)) {
        if (!ID.test(locationId) || !isRecord(page)) addProblem(problems, "bookingPages", "Not a branch's booking page");
        else if (typeof page.intro === "string" && page.intro.length > APPOINTMENT_BOUNDS.intro) addProblem(problems, `bookingPages.${locationId}.intro`, `The intro is at most ${APPOINTMENT_BOUNDS.intro} characters`);
      }
    }
  }
  return problems;
}
