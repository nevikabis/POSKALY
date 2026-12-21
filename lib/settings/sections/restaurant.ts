import { KITCHEN_LATE_MINUTES } from "@/lib/restaurant/restaurant-values";
import { isRecord } from "@/lib/utils";
import { addProblem, has, readBoolean, readInteger, requireBoolean, requireInteger, type SectionProblems } from "./shared";

/**
 * Settings → Restaurant (RST1, D-325; docs/port-v1.1/PLAN.md D10, D11): the one switch for the restaurant module, off
 * for a new business and for every business that upgrades, and the rules the till, the tab and the kitchen read:
 * the till's first screen, whether a tab asks how many guests, (RST16, D-372) whether a table waits to be cleared after
 * its last tab closes, (RST10, D-348) what goes to the kitchen from the counter, (CG-34, D-468) whether a guest's QR
 * order waits for a person or goes straight to the kitchen, (CG-KP, D-473) whether a counter receipt prints its order
 * number and which till at each branch prints the kitchen tickets no till printed, (CG-47, D-500) whether the kitchen
 * accepts a ticket before making it and the courses a line may be in, and (POS-032) the kitchen display's "Late after".
 *
 * Off, the restaurant's menu entries and the till's Tables tab are not shown, the sale hook writes nothing and the
 * restaurant routes answer as if the module were not there (lib/restaurant, W3-T3). What was set up stays for when it
 * is on again.
 *
 * Not in v1.1 (PLAN.md D2): the service charge, bookings and their deposits, tips, the channel fees, service periods,
 * guests' online payments and the online store. Posmic's section holds those keys; they are added with their features.
 *
 * Client-safe: the till and the tab read it, the API validates with it. Every reader falls back to the default on a
 * bad value.
 */

/** The till's first screen at a restaurant: the floor with its tables, or the counter (the retail till). */
export const RESTAURANT_TILL_STARTS = ["tables", "counter"] as const;
export type RestaurantTillStart = (typeof RESTAURANT_TILL_STARTS)[number];

/** CG-34 (D-468): a guest's order from a table's QR menu: a person confirms it first, or it goes straight to the kitchen. */
export const QR_ORDER_INTAKES = ["confirm", "kitchen"] as const;
export type QrOrderIntake = (typeof QR_ORDER_INTAKES)[number];

/** D-548: how the menu on Add items looks: `auto` picks by the screen's width. */
export const RESTAURANT_MENU_VIEWS = ["auto", "photos", "compact"] as const;
export type RestaurantMenuView = (typeof RESTAURANT_MENU_VIEWS)[number];

// --- rst-t5 ---
/** CG3 W4-T7: minutes before a booking a free table shows as reserved; 0: only while the booking is due. */
export const TABLE_HOLD_MINUTES = { min: 0, max: 240, default: 60 } as const;
/** CG-18 (D-463): a no-show's (or late cancellation's) deposit: kept as income, or owed back. */
export const NO_SHOW_DEPOSITS = ["keep", "refund"] as const;
export type NoShowDeposit = (typeof NO_SHOW_DEPOSITS)[number];
/** CG-47 (D-500): a service period (a menu window, a waiters' shift). */
export interface ServicePeriod {
  key: string;
  /** Empty: the built-in key's word (breakfast, lunch, dinner). */
  name: string;
  /** "HH:MM". */
  start: string;
  end: string;
}
export interface RestaurantSettingsRstT5 {
  holdBeforeBookingMinutes: number;
  noShowDeposit: NoShowDeposit;
  depositNoticeHours: number;
  servicePeriods: ServicePeriod[];
}
export const RST_T5_BOUNDS = { depositNoticeHours: { min: 0, max: 720 }, servicePeriods: { max: 8, name: 30 } } as const;
export const DEFAULT_RST_T5_SETTINGS: RestaurantSettingsRstT5 = {
  holdBeforeBookingMinutes: TABLE_HOLD_MINUTES.default,
  noShowDeposit: "keep",
  depositNoticeHours: 24,
  servicePeriods: [
    { key: "breakfast", name: "", start: "06:00", end: "11:00" },
    { key: "lunch", name: "", start: "11:00", end: "16:00" },
    { key: "dinner", name: "", start: "16:00", end: "23:30" },
  ],
};
const PERIOD_TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const PERIOD_KEY = /^[a-z0-9_]{1,30}$/;
/** The service periods as kept (a key each, once; times "HH:MM"); null when the value is no such list. */
function periodsOf(value: unknown): ServicePeriod[] | null {
  if (!Array.isArray(value) || value.length > RST_T5_BOUNDS.servicePeriods.max) return null;
  const periods: ServicePeriod[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const key = typeof entry.key === "string" ? entry.key.trim().toLowerCase() : "";
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    const start = typeof entry.start === "string" ? entry.start.trim() : "";
    const end = typeof entry.end === "string" ? entry.end.trim() : "";
    if (!PERIOD_KEY.test(key) || name.length > RST_T5_BOUNDS.servicePeriods.name || !PERIOD_TIME.test(start) || !PERIOD_TIME.test(end)) return null;
    if (periods.some((kept) => kept.key === key)) return null;
    periods.push({ key, name, start, end });
  }
  return periods;
}
function isNoShowDeposit(value: unknown): value is NoShowDeposit {
  return typeof value === "string" && (NO_SHOW_DEPOSITS as readonly string[]).includes(value);
}
function noticeHoursOf(value: unknown): number | null {
  const { min, max } = RST_T5_BOUNDS.depositNoticeHours;
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;
}
function normalizeRstT5(stored: Record<string, unknown>): RestaurantSettingsRstT5 {
  const d = DEFAULT_RST_T5_SETTINGS;
  return {
    holdBeforeBookingMinutes: readInteger(stored.holdBeforeBookingMinutes, TABLE_HOLD_MINUTES),
    noShowDeposit: isNoShowDeposit(stored.noShowDeposit) ? stored.noShowDeposit : d.noShowDeposit,
    depositNoticeHours: noticeHoursOf(stored.depositNoticeHours) ?? d.depositNoticeHours,
    servicePeriods: periodsOf(stored.servicePeriods) ?? d.servicePeriods.map((period) => ({ ...period })),
  };
}
function rstT5Problems(data: Record<string, unknown>, problems: SectionProblems): void {
  requireInteger(data, "holdBeforeBookingMinutes", TABLE_HOLD_MINUTES, problems, "restaurant.holdBeforeBookingMinutes");
  if (has(data, "noShowDeposit") && !isNoShowDeposit(data.noShowDeposit)) addProblem(problems, "restaurant.noShowDeposit", "Choose keep or refund");
  if (has(data, "depositNoticeHours") && noticeHoursOf(data.depositNoticeHours) === null) {
    const { min, max } = RST_T5_BOUNDS.depositNoticeHours;
    addProblem(problems, "restaurant.depositNoticeHours", `The notice is ${min} to ${max} whole hours`);
  }
  if (has(data, "servicePeriods")) {
    const periods = periodsOf(data.servicePeriods);
    if (periods === null) addProblem(problems, "restaurant.servicePeriods", `Give at most ${RST_T5_BOUNDS.servicePeriods.max} periods, each with its own key and a start and end time (HH:MM)`);
    else data.servicePeriods = periods;
  }
}
// --- end rst-t5 ---

export interface RestaurantSettings extends RestaurantSettingsRstT5 {
  /** The restaurant module at all: off hides it everywhere and no restaurant hook writes. */
  enabled: boolean;
  tillStart: RestaurantTillStart;
  /** A new tab asks how many guests sit at it. */
  askGuests: boolean;
  /** RST16 (D-372, RG-18): a table whose last tab closed shows "needs clearing" until someone clears it. */
  clearTables: boolean;
  /** RST10 (D-348, RG-05): a counter sale sends its items to the kitchen; off, only a tab's send does. */
  counterTickets: boolean;
  /** RST10 (D-348, RG-05): category ids whose items never go to the kitchen (a bottle of water). */
  noKitchenCategories: string[];
  /**
   * CG-34 (D-468): a guest's QR order waits on the table until someone with the floor's and the till's keys confirms it
   * (`confirm`, the default), or joins the table's tab and goes to the kitchen at once (`kitchen`).
   */
  qrOrders: QrOrderIntake;
  /**
   * CG-KP (D-473): a counter sale's receipt prints the number the kitchen and the customers' order board call it by (a
   * kiosk order's ticket for a kiosk order); on by default. The till's sale-complete screen shows it either way.
   */
  receiptOrderNumber: boolean;
  /**
   * CG-KP (D-473): per branch, the register whose till prints the kitchen tickets no till printed (a QR order confirmed in
   * the back office or sent straight to the kitchen, a re-fire on the kitchen display), while it is open. One per
   * branch; a branch not named has none.
   */
  printTills: PrintTill[];
  /**
   * CG-47 (D-500): the kitchen accepts a ticket before making it (new → accepted → preparing → ready → served), its time
   * shown on the kitchen display. Off by default: today's new → preparing.
   */
  kitchenAccept: boolean;
  /** POS-032: minutes after which a ticket on the kitchen display is late (warm from half of it). */
  kitchenLateMinutes: number;
  /**
   * CG-47 (D-500): the courses a tab's line may be in, in the order they are served (1 is the first): the built-in keys
   * `starter`, `main`, `dessert` (the screens say them in the person's language), or the business's own names. Empty: no
   * courses (the till does not ask).
   */
  courses: string[];
  /** D-541: a tap on a table opens its order at once (Review, or Add items for an empty one) instead of the table panel. Off by default. */
  tapOpensOrder: boolean;
  /** D-548: the menu's look on Add items: by the screen's width (`auto`), with photos, or compact. */
  menuView: RestaurantMenuView;
  // --- rst-t3 ---
  /** RST8 (D-373): the service charge's percent, the orders it is on and whether it is taxed. */
  serviceChargePercent: number;
  serviceChargeOn: ServiceChargeOrder[];
  serviceChargeTaxed: boolean;
  /** D-549: the tip percentages the checkout offers (1 to 4, ascending). */
  tipPresets: number[];
  // --- rst-t4 ---
  /**
   * RCP (D-676): a table's and a dine-in tab's sale has an order number too (its first send's, as a pickup's). Off by
   * default. The customers' board does not show them.
   */
  tableOrderNumber: boolean;
  /** RUX O2: delivery/online orders: live, paused (new ones refused) or busy (`onlineBusyMinutes` more to prepare). */
  onlineStatus: OnlineStoreStatus;
  onlineBusyMinutes: number;
  /** RUX O2: a new delivery order is accepted (sent to the kitchen) as it arrives; off by default. */
  onlineAutoAccept: boolean;
  // --- rst-t6 ---
  /** The table's printed QR card (Restaurant → QR codes): its headline, subline, steps and the shop's ways to pay. */
  qrCard: QrCardSettings;
}

// --- rst-t3 ---
export const SERVICE_CHARGE_ORDERS = ["table", "dine_in", "pickup"] as const;
export type ServiceChargeOrder = (typeof SERVICE_CHARGE_ORDERS)[number];
const isServiceChargeOrder = (value: unknown): value is ServiceChargeOrder => typeof value === "string" && (SERVICE_CHARGE_ORDERS as readonly string[]).includes(value);
export const TIP_BOUNDS = { serviceChargePercent: { min: 0, max: 30 }, tipPresets: { min: 1, max: 4, value: { min: 0, max: 100 } } } as const;

/** A percentage with at most two decimals, inside the bounds; null for anything else. */
function percentOf(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const { min, max } = TIP_BOUNDS.serviceChargePercent;
  if (value < min || value > max) return null;
  const rounded = Math.round(value * 100) / 100;
  return Math.abs(rounded - value) < 1e-9 ? rounded : null;
}

/** D-549: the tip presets as kept; null for any other value. */
function tipPresetsOf(value: unknown): number[] | null {
  const { min, max, value: bounds } = TIP_BOUNDS.tipPresets;
  if (!Array.isArray(value) || value.length < min || value.length > max) return null;
  let previous = 0;
  for (const entry of value) {
    if (typeof entry !== "number" || !Number.isFinite(entry) || entry <= bounds.min || entry > bounds.max) return null;
    if (Math.abs(Math.round(entry * 100) / 100 - entry) > 1e-9) return null;
    if (entry <= previous) return null;
    previous = entry;
  }
  return [...(value as number[])];
}

/** RST8: the percent a tab of this kind is charged; 0 for an order the charge is not on. */
export function serviceChargePercentFor(settings: Pick<RestaurantSettings, "serviceChargeOn" | "serviceChargePercent">, order: string): number {
  return isServiceChargeOrder(order) && settings.serviceChargeOn.includes(order) ? settings.serviceChargePercent : 0;
}

// --- rst-t4 ---
/** RUX O2: how the business takes online/delivery orders. */
export const ONLINE_STORE_STATUSES = ["live", "paused", "busy"] as const;
export type OnlineStoreStatus = (typeof ONLINE_STORE_STATUSES)[number];
export const ONLINE_BUSY_MINUTES = { min: 0, max: 120, default: 0 } as const;
function isOnlineStoreStatus(value: unknown): value is OnlineStoreStatus {
  return typeof value === "string" && (ONLINE_STORE_STATUSES as readonly string[]).includes(value);
}

// --- rst-t6 --- the table's QR card (posmic POS-071 W2-T5, cut to one template).
export interface QrCardSettings {
  headline: string;
  subline: string;
  showSteps: boolean;
  showPayNames: boolean;
}

export const QR_CARD_BOUNDS = { headline: 40, subline: 80 } as const;

export const DEFAULT_QR_CARD: QrCardSettings = { headline: "Scan to order", subline: "", showSteps: true, showPayNames: true };

const qrCardText = (value: unknown, max: number): string | null => (typeof value === "string" && value.trim().length <= max ? value.trim() : null);

/** The card as kept: a missing or bad field reads as its default (lenient), or the whole card is refused (a save). */
function qrCardFields(value: unknown, lenient: boolean): QrCardSettings | null {
  if (!isRecord(value)) return lenient ? { ...DEFAULT_QR_CARD } : null;
  const out: QrCardSettings = { ...DEFAULT_QR_CARD };
  for (const [key, max] of [["headline", QR_CARD_BOUNDS.headline], ["subline", QR_CARD_BOUNDS.subline]] as const) {
    if (value[key] === undefined) continue;
    const text = qrCardText(value[key], max);
    if (text === null) { if (lenient) continue; return null; }
    out[key] = text;
  }
  for (const key of ["showSteps", "showPayNames"] as const) {
    if (value[key] === undefined) continue;
    if (typeof value[key] !== "boolean") { if (lenient) continue; return null; }
    out[key] = value[key] as boolean;
  }
  return out;
}

export function normalizeQrCard(value: unknown): QrCardSettings {
  return qrCardFields(value, true) ?? { ...DEFAULT_QR_CARD };
}
// --- end rst-t6 ---

/** CG-KP (D-473): a branch's printing till. */
export interface PrintTill {
  locationId: string;
  registerId: string;
}

export const RESTAURANT_BOUNDS = {
  noKitchenCategories: { max: 500 },
  printTills: { max: 500 },
  // CG-47 (D-500).
  courses: { max: 10, name: 30 },
} as const;

/** CG-47 (D-500): the courses' built-in keys, said in the screens' language. */
export const BUILT_IN_COURSES = ["starter", "main", "dessert"] as const;

export const DEFAULT_RESTAURANT_SETTINGS: RestaurantSettings = {
  enabled: false,
  tillStart: "tables",
  askGuests: true,
  clearTables: false,
  counterTickets: true,
  noKitchenCategories: [],
  qrOrders: "confirm",
  receiptOrderNumber: true,
  printTills: [],
  kitchenAccept: false,
  kitchenLateMinutes: KITCHEN_LATE_MINUTES.default,
  courses: [...BUILT_IN_COURSES],
  tapOpensOrder: false,
  menuView: "auto",
  // --- rst-t3 ---
  serviceChargePercent: 0,
  serviceChargeOn: ["table", "dine_in"],
  serviceChargeTaxed: false,
  tipPresets: [5, 10, 15],
  // --- rst-t4 ---
  tableOrderNumber: false,
  onlineStatus: "live",
  onlineBusyMinutes: ONLINE_BUSY_MINUTES.default,
  onlineAutoAccept: false,
  ...DEFAULT_RST_T5_SETTINGS, // rst-t5
  // --- rst-t6 ---
  qrCard: { headline: "Scan to order", subline: "", showSteps: true, showPayNames: true },
};

/** CG-47 (D-500): the courses as kept: trimmed names, each once, within the bounds; null when the value is no such list. */
function coursesOf(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > RESTAURANT_BOUNDS.courses.max) return null;
  const names: string[] = [];
  for (const entry of value) {
    const name = typeof entry === "string" ? entry.trim() : "";
    if (!name || name.length > RESTAURANT_BOUNDS.courses.name) return null;
    if (names.some((kept) => kept.toLowerCase() === name.toLowerCase())) return null;
    names.push(name);
  }
  return names;
}

function isMenuView(value: unknown): value is RestaurantMenuView {
  return typeof value === "string" && (RESTAURANT_MENU_VIEWS as readonly string[]).includes(value);
}

/** CG-47 (D-500): a course's number (1 is the first) as the business's list names it; null beyond the list. */
export function courseName(settings: Pick<RestaurantSettings, "courses">, course: number | null | undefined): string | null {
  if (typeof course !== "number" || !Number.isInteger(course) || course < 1) return null;
  return settings.courses[course - 1] ?? null;
}

const ID = /^[0-9a-f]{24}$/;

/**
 * CG-KP (D-473): the branches' printing tills as kept: both ids, one entry per branch (the last named wins, so a branch's
 * till is changed by naming it again); null when the value is not such a list within the bound.
 */
function printTillsOf(value: unknown): PrintTill[] | null {
  if (!Array.isArray(value) || value.length > RESTAURANT_BOUNDS.printTills.max) return null;
  const byBranch = new Map<string, string>();
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const locationId = typeof entry.locationId === "string" ? entry.locationId.trim().toLowerCase() : "";
    const registerId = typeof entry.registerId === "string" ? entry.registerId.trim().toLowerCase() : "";
    if (!ID.test(locationId) || !ID.test(registerId)) return null;
    byBranch.delete(locationId);
    byBranch.set(locationId, registerId);
  }
  return [...byBranch].map(([locationId, registerId]) => ({ locationId, registerId }));
}

/** CG-KP (D-473): the register that prints a branch's unprinted kitchen tickets, or null. */
export function printTillOf(settings: Partial<Pick<RestaurantSettings, "printTills">>, locationId: string): string | null {
  const tills = Array.isArray(settings.printTills) ? settings.printTills : [];
  return tills.find((entry) => entry.locationId === String(locationId).toLowerCase())?.registerId ?? null;
}

function isQrOrderIntake(value: unknown): value is QrOrderIntake {
  return typeof value === "string" && (QR_ORDER_INTAKES as readonly string[]).includes(value);
}

/** A category's id as this app keeps it: 24 hex characters. */
function isCategoryId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}

/** The ids once each, in the order given; null when the value is not a list of category ids within the bound. */
function categoryIdsOf(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > RESTAURANT_BOUNDS.noKitchenCategories.max || !value.every(isCategoryId)) return null;
  return [...new Set(value)];
}

function isTillStart(value: unknown): value is RestaurantTillStart {
  return typeof value === "string" && (RESTAURANT_TILL_STARTS as readonly string[]).includes(value);
}

export function normalizeRestaurantSettings(raw: unknown): RestaurantSettings {
  const stored = isRecord(raw) ? raw : {};
  const d = DEFAULT_RESTAURANT_SETTINGS;
  return {
    enabled: readBoolean(stored.enabled, d.enabled),
    tillStart: isTillStart(stored.tillStart) ? stored.tillStart : d.tillStart,
    askGuests: readBoolean(stored.askGuests, d.askGuests),
    clearTables: readBoolean(stored.clearTables, d.clearTables),
    counterTickets: readBoolean(stored.counterTickets, d.counterTickets),
    // Stored values that are no category id are dropped rather than refused: the list is read at every sale.
    noKitchenCategories: Array.isArray(stored.noKitchenCategories)
      ? [...new Set(stored.noKitchenCategories.filter(isCategoryId))].slice(0, RESTAURANT_BOUNDS.noKitchenCategories.max)
      : [...d.noKitchenCategories],
    qrOrders: isQrOrderIntake(stored.qrOrders) ? stored.qrOrders : d.qrOrders,
    receiptOrderNumber: readBoolean(stored.receiptOrderNumber, d.receiptOrderNumber),
    // A stored list that is not one is read as none rather than refused: the till reads it at every start.
    printTills: printTillsOf(stored.printTills) ?? [...d.printTills],
    // CG-47 (D-500): a stored list that is not one reads as the defaults rather than being refused.
    kitchenAccept: readBoolean(stored.kitchenAccept, d.kitchenAccept),
    kitchenLateMinutes: readInteger(stored.kitchenLateMinutes, KITCHEN_LATE_MINUTES),
    courses: coursesOf(stored.courses) ?? [...d.courses],
    // D-541, D-548: settings saved before them read as the defaults; a bad stored value does too.
    tapOpensOrder: readBoolean(stored.tapOpensOrder, d.tapOpensOrder),
    menuView: isMenuView(stored.menuView) ? stored.menuView : d.menuView,
    // --- rst-t3 ---
    serviceChargePercent: percentOf(stored.serviceChargePercent) ?? d.serviceChargePercent,
    serviceChargeOn: Array.isArray(stored.serviceChargeOn) ? SERVICE_CHARGE_ORDERS.filter((order) => (stored.serviceChargeOn as unknown[]).includes(order)) : [...d.serviceChargeOn],
    serviceChargeTaxed: readBoolean(stored.serviceChargeTaxed, d.serviceChargeTaxed),
    tipPresets: tipPresetsOf(stored.tipPresets) ?? [...d.tipPresets],
    // --- rst-t4 ---
    tableOrderNumber: readBoolean(stored.tableOrderNumber, d.tableOrderNumber),
    onlineStatus: isOnlineStoreStatus(stored.onlineStatus) ? stored.onlineStatus : d.onlineStatus,
    onlineBusyMinutes: readInteger(stored.onlineBusyMinutes, ONLINE_BUSY_MINUTES),
    onlineAutoAccept: readBoolean(stored.onlineAutoAccept, d.onlineAutoAccept),
    ...normalizeRstT5(stored), // rst-t5
    // --- rst-t6 ---
    qrCard: normalizeQrCard(stored.qrCard),
  };
}

/** Whether the restaurant module is switched on (Settings → Restaurant → Restaurant). */
export function restaurantSwitchedOn(restaurant: unknown): boolean {
  return normalizeRestaurantSettings(restaurant).enabled;
}

/** Validates a Settings → Restaurant save in place. */
export function restaurantProblems(data: Record<string, unknown>): SectionProblems {
  const problems: SectionProblems = {};
  requireBoolean(data, "enabled", problems, "restaurant.enabled");
  if (has(data, "tillStart") && !isTillStart(data.tillStart)) addProblem(problems, "restaurant.tillStart", "Choose the tables or the counter");
  requireBoolean(data, "askGuests", problems, "restaurant.askGuests");
  requireBoolean(data, "clearTables", problems, "restaurant.clearTables");
  requireBoolean(data, "counterTickets", problems, "restaurant.counterTickets");
  if (has(data, "noKitchenCategories")) {
    const ids = categoryIdsOf(data.noKitchenCategories);
    if (ids === null) addProblem(problems, "restaurant.noKitchenCategories", `Choose categories from the list (at most ${RESTAURANT_BOUNDS.noKitchenCategories.max})`);
    else data.noKitchenCategories = ids;
  }
  if (has(data, "qrOrders") && !isQrOrderIntake(data.qrOrders)) addProblem(problems, "restaurant.qrOrders", "Choose confirm or kitchen");
  // CG-KP (D-473).
  requireBoolean(data, "receiptOrderNumber", problems, "restaurant.receiptOrderNumber");
  if (has(data, "printTills")) {
    const tills = printTillsOf(data.printTills);
    if (tills === null) addProblem(problems, "restaurant.printTills", "Choose a branch and one of its registers");
    else data.printTills = tills;
  }
  // CG-47 (D-500).
  requireBoolean(data, "kitchenAccept", problems, "restaurant.kitchenAccept");
  requireInteger(data, "kitchenLateMinutes", KITCHEN_LATE_MINUTES, problems, "restaurant.kitchenLateMinutes");
  if (has(data, "courses")) {
    const courses = coursesOf(data.courses);
    if (courses === null) addProblem(problems, "restaurant.courses", `Name at most ${RESTAURANT_BOUNDS.courses.max} courses, each once, ${RESTAURANT_BOUNDS.courses.name} characters at most`);
    else data.courses = courses;
  }
  // D-541, D-548.
  requireBoolean(data, "tapOpensOrder", problems, "restaurant.tapOpensOrder");
  if (has(data, "menuView") && !isMenuView(data.menuView)) addProblem(problems, "restaurant.menuView", "Choose auto, photos or compact");
  // --- rst-t3 ---
  if (has(data, "serviceChargePercent")) {
    const percent = percentOf(data.serviceChargePercent);
    if (percent === null) addProblem(problems, "restaurant.serviceChargePercent", "The service charge is 0 to 30 percent, with at most two decimals");
    else data.serviceChargePercent = percent;
  }
  if (has(data, "serviceChargeOn")) {
    const value = data.serviceChargeOn;
    if (!Array.isArray(value) || !value.every(isServiceChargeOrder)) addProblem(problems, "restaurant.serviceChargeOn", "Choose table, dine-in or pickup orders");
    else data.serviceChargeOn = SERVICE_CHARGE_ORDERS.filter((order) => value.includes(order));
  }
  requireBoolean(data, "serviceChargeTaxed", problems, "restaurant.serviceChargeTaxed");
  if (has(data, "tipPresets")) {
    const presets = tipPresetsOf(data.tipPresets);
    if (presets === null) addProblem(problems, "restaurant.tipPresets", "Give 1 to 4 tip percentages, each above 0 and at most 100, smallest first, each once");
    else data.tipPresets = presets;
  }
  // --- rst-t4 ---
  requireBoolean(data, "tableOrderNumber", problems, "restaurant.tableOrderNumber");
  if (has(data, "onlineStatus") && !isOnlineStoreStatus(data.onlineStatus)) addProblem(problems, "restaurant.onlineStatus", "Choose live, paused or busy");
  requireInteger(data, "onlineBusyMinutes", ONLINE_BUSY_MINUTES, problems, "restaurant.onlineBusyMinutes");
  requireBoolean(data, "onlineAutoAccept", problems, "restaurant.onlineAutoAccept");
  rstT5Problems(data, problems); // rst-t5
  // --- rst-t6 ---
  if (has(data, "qrCard")) {
    const card = qrCardFields(data.qrCard, false);
    if (card === null) addProblem(problems, "restaurant.qrCard", `The card takes a headline of at most ${QR_CARD_BOUNDS.headline} characters, a subline of at most ${QR_CARD_BOUNDS.subline} and two switches`);
    else data.qrCard = card;
  }
  return problems;
}
