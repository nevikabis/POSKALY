import * as z from "zod";
import { ValidationError } from "@/lib/api/errors";
import {
  credentialPathsForSection,
  deleteCredentialPath,
  readCredentialPath,
  setCredentialPath,
} from "@/lib/settings/credential-fields";

/**
 * The settings sections a user may write, and the keys each accepts.
 *
 * One zod object per section is the single source the PUT route validates
 * against, the sanitiser lists sections from, and the client type mirrors.
 * Keys are `unknown` at this level on purpose: the per-section validators and
 * the Mongoose schema decide values, this decides *shape* — an unknown key is
 * dropped (never rejected, so a stale browser tab posting an old field is
 * ignored), a non-object payload is refused. Tighten a key to a real type
 * here when its validator moves out of the route.
 *
 * A session adding a section adds it here, with its permission
 * `settings.<section>` in config/permissions.config.ts.
 */
function section<const K extends readonly string[]>(keys: K) {
  return z.object(
    Object.fromEntries(keys.map((key) => [key, z.unknown().optional()])) as {
      [Key in K[number]]: z.ZodOptional<z.ZodUnknown>;
    },
  );
}

export const SETTINGS_SECTION_SCHEMAS = {
  general: section([
    "storeName",
    "storeDescription",
    "storeEmail",
    "storePhone",
    "storeAddress",
    "logoUrl",
    "darkModeLogoUrl",
    "faviconUrl",
    "logoVectorUrl",
    "darkModeLogoVectorUrl",
    "faviconVectorUrl",
    "loginSlides",
    "loginSlideSeconds",
    "loginSlideTransition",
    "defaultLanguage",
    "defaultCurrency",
    "supportedLanguages",
    "timezone",
    "fiscalYearStart",
    "pricesIncludeTax",
  ] as const),
  appearance: section([
    "primaryColor",
    "secondaryColor",
    "accentColor",
    "skeletonColor",
    "chartColor4",
    "chartColor5",
    "chartColor6",
    "actionColor",
    "actionColorDark",
    "brandColorDark",
    "headerColor",
    "theme",
    "presetColor",
    "customPresets",
  ] as const),
  email: section([
    "enabled",
    "smtp",
    "fromEmail",
    "fromName",
    "replyTo",
    "logRetentionDays",
  ] as const),
  sms: section([
    "enabled",
    "provider",
    "http",
    "authDailyCap",
    "twilio",
    "defaultCountry",
    "includeLinks",
    "logRetentionDays",
  ] as const),
  maintenance: section([
    "enabled",
    "title",
    "message",
    "backgroundImageUrl",
    "countdownEnabled",
    "countdownEndsAt",
    "allowedIPs",
  ] as const),
  // `smtpVerifiedAt` / `smtpVerificationFingerprint` are deliberately absent:
  // the email test writes them, never the form.
  security: section([
    "twoFactorEnabled",
    "sessionMaxAgeDays",
    "maxLoginAttempts",
    "lockoutDurationMinutes",
    "rateLimiting",
    "minPasswordLength",
    "requireUppercase",
    "requireLowercase",
    "requireNumbers",
    "requireSpecialChars",
    "passwordResetBySms",
    "smsRecoveryCountries",
  ] as const),
  storage: section([
    "provider",
    "r2",
    "s3",
    "minio",
    "digitalocean",
    "maxFileSizeMB",
    "maxImageSizeMB",
    "maxVideoSizeMB",
    "allowedMimeTypes",
    "pathPrefix",
  ] as const),
  tax: section([
    "defaultTaxGroupId",
    "rounding",
    "exemptReasons",
    "registrationLabel",
    "registrationNumber",
    "exemptPermission",
    "exemptReasonsOnly",
  ] as const),
  // M2: the selling sections. Their values are checked by
  // lib/settings/sections/{numbering,receipt,tenders,pos}.ts.
  numbering: section([
    "sale",
    "return",
    "receipt",
    "po",
    "grn",
    "bill",
    "payment",
    "journal",
    "transfer",
    "adjustment",
    "count",
    "giftCard",
    "purchaseReturn",
    // docs/QUOTATION_PLAN.md §4.2.
    "quotation",
    // HRM P3: the HR documents.
    "employee",
    "payRun",
    "employeeAdvance",
    "payrollLiabilityPayment",
    "branchCode",
  ] as const),
  receipt: section([
    "paperWidth",
    "showLogo",
    "logoUrl",
    "header",
    "footer",
    "showTaxBreakdown",
    "showTaxNumbers",
    "showTaxByRate",
    "showLoyaltyBalance",
    // v1.1 (W5-T2): a restaurant sale's table on the receipt.
    "showTableNumber",
  ] as const),
  // G16 (loyalty audit): store credit's expiry on returns is Payments', not Loyalty's.
  // posify-cloud (CG-44, D-497): + tradeInCap.
  tenders: section(["enabled", "cashRounding", "allowDeposits", "storeCreditExpiryDays", "tradeInCap", "roomCharge"] as const),
  pos: section([
    "requireOpenRegister",
    "quickKeys",
    "openCashDrawer",
    "discountCapPercent",
    "gridProducts",
    "offlineHours",
    "sounds",
    "oversellPolicy",
    "idleLockMinutes",
    "receiptSending",
    "printedReceipts",
    "denominations",
    "blindClose",
    "varianceApprovalLimit",
    "defaultFloat",
    "maxFloat",
    "adImages",
    // CRM 2 P43: the scale's label barcodes.
    "scaleBarcodes",
    "kiosk",
  ] as const),
  // I1: the stock ledger's policies, checked by lib/settings/sections/inventory.ts.
  inventory: section([
    "negativeStock",
    "lowStockThreshold",
    "adjustmentApproval",
    "countApproval",
    "separateApprover",
  ] as const),
  // L1: loyalty and gift cards, checked by lib/settings/sections/{loyalty,gift-cards}.ts.
  // The store credit expiry once saved here is `tenders.storeCreditExpiryDays` now (G16).
  loyalty: section([
    "enabled",
    // The rate as a share of value (2026-10-19); points per unit only from a save made before.
    "earnPercent",
    "pointsPerUnit",
    "rounding",
    "valuePerPoint",
    "minRedeemPoints",
    "maxRedeemPercent",
    "earnOnServices",
    "tiers",
    // CRM 2 P30, P33. `pointsExpirySince` is the save's own (lib/settings/settings-save.ts).
    "pointsExpireAfterMonths",
    "pointsExpiryNoticeDays",
  ] as const),
  giftCards: section([
    // 2026-10-27: gift cards at all. `pausedSince` is the save's own (lib/gift-cards/gift-card-switch.ts).
    "featureEnabled",
    "enabled",
    // R4: taking cards as payment, apart from selling them.
    "acceptRedemption",
    "codeFormat",
    "minValue",
    "maxValue",
    "defaultExpiryDays",
    "refundExtensionDays",
    "pinRequired",
    // R12 (G17): a new card's PIN, 4 to 8 digits.
    "pinLength",
    // R7: a reload's date, the reminder, breakage.
    "reloadExtendsExpiry",
    "expiryReminderDays",
    "breakageOnExpiry",
  ] as const),
  // G1: which accounts the posting rules use for a branch's cash and the
  // bank (lib/settings/sections/accounting.ts; ids checked against the chart),
  // and whether the menu offers the accountant's pages.
  accounting: section(["branchCashAccounts", "defaultBankAccountId", "tenderAccounts", "accountantTools"] as const),
  // N1: which events reach whom, on which channels; checked by
  // lib/settings/sections/notifications.ts.
  notifications: section([
    "events",
    "customers",
    "billDueDays",
    "customerDueAfterDays",
    "customerDueRepeatDays",
    // CRM 2 P24–P26: the due reminder's steps, the smallest due, the task past the last step.
    "customerDueSteps",
    "customerDueMinAmount",
    "customerDueFollowUpTask",
    "storeCreditNoticeDays",
    "registerCloseTime",
    "digestHour",
  ] as const),
  // docs/QUOTATION_PLAN.md P15: the one switch, the days a new quotation runs for, its terms, the
  // prices a sale from one takes; checked by lib/settings/sections/quotations.ts.
  quotations: section(["enabled", "validityDays", "terms", "convertPrice"] as const),
  // HRM: the HR switch and every rule HR runs by; checked by lib/settings/sections/hr.ts.
  // Its page is Settings → HR (docs/HRM_PLAN.md §4.15).
  hr: section([
    "featureEnabled",
    "weekStartsOn",
    "workDays",
    "weeklyHours",
    "clockAnyBranch",
    "missingClockOutHours",
    "graceMinutes",
    "roundingMinutes",
    "paidBreakMinutes",
    "autoBreak",
    "leaveYear",
    "leaveYearStartMonth",
    "defaultPayFrequency",
    "monthlyPeriodStartDay",
    "weeklyPeriodStart",
    "prorateBy",
    "deductAbsence",
    "overtime",
    "salaryExpenseAccountId",
    "payslipEmail",
    "payslipShowEmployer",
    "rosterSms",
    "rosterEmail",
    "documentExpiryNoticeDays",
    "onboardingChecklist",
    "offboardingChecklist",
    "labourRules",
    "eraseAfterYears",
  ] as const),
  // CRM: the offer limits, the message history and the Coupons switch; checked by
  // lib/settings/sections/marketing.ts. Its page is Settings → Marketing (docs/CRM_PLAN.md §4.9).
  marketing: section([
    "quietHours",
    "frequencyCap",
    "dailySmsCap",
    "smsOptOutLine",
    "historyMonths",
    "returnWindowDays",
    "couponsEnabled",
    // CRM 2 P42, P46: the Promotions switch, and asking for feedback and of whom.
    "promotionsEnabled",
    "feedbackEnabled",
    "feedbackAudience",
  ] as const),
  // Restaurant (docs/port-v1.1/PLAN.md D10): the module's switch and its rules; checked by
  // lib/settings/sections/restaurant.ts. Its page is Settings → Restaurant.
  restaurant: section([
    "enabled",
    "tillStart",
    "askGuests",
    "clearTables",
    "counterTickets",
    "noKitchenCategories",
    "qrOrders",
    "receiptOrderNumber",
    "printTills",
    "kitchenAccept",
    "kitchenLateMinutes",
    "courses",
    "tapOpensOrder",
    "menuView",
    // --- rst-t4 ---
    "tableOrderNumber",
    "onlineStatus",
    "onlineBusyMinutes",
    "onlineAutoAccept",
    // --- rst-t5 ---
    "holdBeforeBookingMinutes",
    "noShowDeposit",
    "depositNoticeHours",
    "servicePeriods",
    // --- rst-t6 ---
    "qrCard",
  ] as const),
  // CG3 (W3-T3, D-524): Appointments → Policies and reminders and the booking pages (core/appointments/appointment-settings.ts); its
  // write permission is `appointments.settings`, not `settings.appointments`.
  appointments: section(["enabled", 
    "minNoticeHours",
    "maxAheadDays",
    "stepMinutes",
    "freeCancelHours",
    "lateCancel",
    "noShow",
    "defaultDepositKind",
    "defaultDepositValue",
    "noDepositForPackageHolders",
    "unpaidDepositReleaseMinutes",
    "requestsEnabled",
    "requestAnswerHours",
    "waitlistEnabled",
    "waitlistHoldMinutes",
    "confirmation",
    "reminder24",
    "reminder2",
    "moved",
    "levels",
    // BT T2 Clinic (D-755).
    "doctorProfiles",
  ] as const),
} as const;

export type SettingsSectionKey = keyof typeof SETTINGS_SECTION_SCHEMAS;

export const SETTINGS_SECTION_KEYS = Object.keys(
  SETTINGS_SECTION_SCHEMAS,
) as SettingsSectionKey[];

export function isSettingsSection(value: unknown): value is SettingsSectionKey {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(SETTINGS_SECTION_SCHEMAS, value)
  );
}

/** Which permission a section's write needs. `appearance` rides with `general`. */
export function settingsSectionPermission(section: SettingsSectionKey): string {
  if (section === "appearance") return "settings.general";
  // L1: permission keys are snake_case (PLAN §4.3-ক).
  if (section === "giftCards") return "settings.gift_cards";
  // CRM P21: Settings → Marketing is the marketing managers', not a settings key of its own.
  if (section === "marketing") return "marketing.manage";
  // BT port wave 5: Appointments' own key.
  if (section === "appointments") return "appointments.settings";
  return `settings.${section}`;
}

/**
 * What a settings page shows from a section it does not change: Notifications
 * greys out email while email is off, Loyalty and Gift cards say whether the
 * till offers them as a way to pay, Registers shows the sale numbering,
 * Payments and Numbering leave gift cards out while they are switched off,
 * and Numbering quotations. The restaurant's screens are not a settings page:
 * the till's tables and the kitchen display read the switch, the till's first
 * screen and the late limit, so whoever takes table orders or works the kitchen
 * reads that section though only the owner may change it.
 */
const READ_ALSO: Readonly<Record<string, readonly SettingsSectionKey[]>> = {
  // HRM: the HR events are listed only while HR is on.
  "settings.notifications": ["email", "hr"],
  "settings.loyalty": ["tenders"],
  "settings.gift_cards": ["tenders"],
  "settings.registers": ["numbering"],
  "settings.tenders": ["giftCards"],
  // Quotations and HRM: and the quotation numbers while quotations are off, the HR documents while HR is.
  "settings.numbering": ["giftCards", "quotations", "hr"],
  // Restaurant: a waiter or cashier (the till's Tables tab, its first screen) and the kitchen (its late limit).
  "restaurant.tables": ["restaurant"],
  "restaurant.kitchen": ["restaurant"],
  // --- rst-t4 ---
  "restaurant.deliver": ["restaurant"],
  // BT port wave 5: the appointment screens read their own section (staff levels, doctor profiles) with the calendar.
  "appointments.view": ["appointments"],
};

/**
 * The sections an account reads through the settings API: the ones it may
 * change, what those pages show beside them (READ_ALSO), and General and
 * Appearance, which every screen shows anyway (`/api/settings/public`).
 * Anything else — the security policy, the storage buckets, who is told
 * what — stays with the people who look after it.
 */
export function readableSettingsSections(permissions: readonly string[]): SettingsSectionKey[] {
  const readable = new Set<SettingsSectionKey>(["general", "appearance"]);
  for (const section of SETTINGS_SECTION_KEYS) {
    if (permissions.includes(settingsSectionPermission(section))) readable.add(section);
  }
  for (const [permission, sections] of Object.entries(READ_ALSO)) {
    if (permissions.includes(permission)) for (const section of sections) readable.add(section);
  }
  return SETTINGS_SECTION_KEYS.filter((section) => readable.has(section));
}

/**
 * Applies a section's shape to an incoming payload: refuses anything that is
 * not an object, drops keys the section does not know, returns a fresh object
 * (the caller's payload is never mutated).
 */
export function applySectionAllowList(
  section: string,
  data: unknown,
): Record<string, unknown> {
  if (!isSettingsSection(section)) {
    throw new ValidationError(`Invalid section: ${section}`);
  }
  const parsed = SETTINGS_SECTION_SCHEMAS[section].safeParse(data);
  if (!parsed.success) {
    throw new ValidationError(`Invalid payload for section "${section}"`);
  }
  return parsed.data as Record<string, unknown>;
}

/**
 * How the settings form talks about secrets it never receives back: an empty
 * string means "leave the stored value alone" (the key is removed from the
 * update), `null` means "clear it" (the key stays, set to `undefined`, which
 * the dot-path writer turns into an unset). Anything else is a new value.
 */
export function applyCredentialUpdateMarkers(
  section: string,
  data: Record<string, unknown>,
): Record<string, unknown> {
  for (const path of credentialPathsForSection(section)) {
    const value = readCredentialPath(data, path);
    if (value === "") deleteCredentialPath(data, path);
    else if (value === null) setCredentialPath(data, path, undefined);
  }
  return data;
}
