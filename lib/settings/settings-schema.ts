import {
  DEFAULT_ACCENT_COLOR,
  DEFAULT_CURRENCY,
  DEFAULT_LANGUAGE,
  DEFAULT_PRESET_COLOR,
  DEFAULT_PRIMARY_COLOR,
  DEFAULT_SECONDARY_COLOR,
  DEFAULT_STORE_NAME,
  DEFAULT_THEME_MODE,
} from "@/config/branding.config";
import {
  DEFAULT_LOCKOUT_MINUTES,
  DEFAULT_MAX_LOGIN_ATTEMPTS,
  DEFAULT_SESSION_MAX_AGE_DAYS,
} from "@/lib/security-limits";
import { SUPPORTED_UPLOAD_MIME_TYPES } from "@/lib/storage/types";
import { TAX_EXEMPT_PERMISSION_MODES, TAX_ROUNDING_MODES } from "@/lib/tax/tax-constants";
import { DEFAULT_NUMBER_PREFIX, NUMBERED_DOCUMENTS, NUMBER_PADDING } from "@/lib/settings/sections/numbering";
import { DEFAULT_RECEIPT_SETTINGS, RECEIPT_PAPER_WIDTHS } from "@/lib/settings/sections/receipt";
import { CASH_ROUNDING_MODES, DEFAULT_TENDER_SETTINGS, TENDER_KINDS } from "@/lib/settings/sections/tenders";
import {
  DEFAULT_POS_SETTINGS,
  KIOSK_EXPIRY_MINUTES,
  KIOSK_HANDOVER_MODES,
  KIOSK_IDLE_SECONDS,
  KIOSK_MAX_OPEN_PER_KIOSK,
  KIOSK_TICKET_FOOTER_MAX_LENGTH,
  OVERSELL_POLICIES,
  SALESPERSON_MODES,
  SCALE_BARCODE_MODES,
} from "@/lib/settings/sections/pos";
import { DEFAULT_INVENTORY_SETTINGS, NEGATIVE_STOCK_POLICIES } from "@/lib/settings/sections/inventory";
import {
  CUSTOMER_NOTICE_KEYS,
  DEFAULT_NOTIFICATION_SETTINGS,
  DUE_STEP_TEMPLATE_EVENTS,
  NOTIFICATION_EVENT_KEYS,
} from "@/lib/settings/sections/notifications";
import { DEFAULT_LOYALTY_SETTINGS, LOYALTY_ROUNDING_MODES } from "@/lib/settings/sections/loyalty";
import { BADGE_COLOURS, FEEDBACK_AUDIENCES } from "@/lib/marketing/marketing-values";
import { DEFAULT_GIFT_CARD_SETTINGS, GIFT_CARD_CHARSETS } from "@/lib/settings/sections/gift-cards";
import { DEFAULT_QUOTATION_SETTINGS, QUOTATION_BOUNDS, QUOTATION_CONVERT_PRICES } from "@/lib/settings/sections/quotations";
import { EMPLOYMENT_TYPES, PAY_FREQUENCIES } from "@/lib/hr/hr-values";
import {
  DEFAULT_HR_FEATURE_SETTINGS as HF,
  DEFAULT_HR_SETTINGS,
  HR_CLAIM_PAY_VIA,
  HR_GRATUITY_PARTIAL_YEAR,
  HR_GRATUITY_UNITS,
  HR_LATE_MODES,
  HR_LEAVE_SECOND_STEPS,
  HR_LEAVE_YEARS,
  HR_OPEN_SHIFT_ASSIGN,
  HR_PF_BASES,
  HR_PF_ELIGIBILITY,
  HR_PF_HELD_BY,
  HR_PRORATE_BY,
} from "@/lib/settings/sections/hr";
import { DEFAULT_MARKETING_SETTINGS, MARKETING_OPT_OUT_LOCALES } from "@/lib/settings/sections/marketing";
import { DEFAULT_RESTAURANT_SETTINGS, NO_SHOW_DEPOSITS, ONLINE_STORE_STATUSES, QR_ORDER_INTAKES, RESTAURANT_MENU_VIEWS, RESTAURANT_TILL_STARTS } from "@/lib/settings/sections/restaurant";
import { RATE_LIMIT_PRESETS, SMS_PROVIDERS, SETTINGS_SECTIONS, type SettingsSection } from "@/lib/settings/settings-types";
// BT port wave 5: Appointments' policies, levels and booking pages.
import { APPOINTMENT_BOUNDS, DEFAULT_APPOINTMENT_SETTINGS, DEFAULT_DEPOSIT_KINDS, LATE_ACTIONS, MESSAGE_CHANNELS } from "@/lib/appointments/appointment-settings";

/**
 * What the settings' MongoDB schema (models/settings.model.ts) did for its
 * data, without MongoDB: each section's paths, their defaults, how a value
 * written to one is cast, and the checks it must pass. The settings store
 * (lib/settings/settings-store.ts) reads through `withDefaults` and writes
 * through `castSettingsPath` + `settingsPathProblems`, so a value stored on
 * PostgreSQL is what the same write stored on MongoDB.
 *
 * - A section, and every block inside it, is always there: a section added
 *   later reads as its defaults, as Mongoose's `default: () => ({})` made it.
 * - A path with no default stays absent until written.
 * - A write is cast the way Mongoose cast it ("58" → 58, "yes" → true,
 *   12345 → "12345", one value → a list of one); a key the schema does not
 *   know is dropped; `trim` and `lowercase` apply.
 * - `enum`, `min`, `max`, `maxlength` and `required` refuse a write with
 *   Mongoose's messages, so the API answers as it did.
 *
 * Numbers carry no min/max where the MongoDB schema had none: the API refuses
 * a bad new value (lib/settings/section-validation.ts) and every reader falls
 * back to the default on one already stored.
 *
 * Client-safe: no database, no server-only module.
 */

type Primitive = "string" | "number" | "boolean" | "date";

interface LeafSpec {
  kind: "leaf";
  type: Primitive;
  /** A value or a maker; absent: the path stays unset until written. */
  default?: unknown;
  enum?: readonly (string | number)[];
  min?: number;
  max?: number;
  maxlength?: number;
  trim?: boolean;
  lowercase?: boolean;
  required?: boolean;
}

interface ListSpec {
  kind: "list";
  of: Primitive;
  enum?: readonly string[];
  /** A maker; `undefined` leaves the list unset (Mongoose's `default: undefined`). */
  default?: (() => unknown[]) | undefined;
}

interface BlockSpec {
  kind: "block";
  fields: Shape;
}

interface BlockListSpec {
  kind: "blockList";
  fields: Shape;
  default: () => Array<Record<string, unknown>>;
}

type Spec = LeafSpec | ListSpec | BlockSpec | BlockListSpec;
type Shape = Record<string, Spec>;

// ── The little language the schema is written in ─────────────────────────────

type LeafOptions = Omit<LeafSpec, "kind" | "type">;

const str = (options: LeafOptions = {}): LeafSpec => ({ kind: "leaf", type: "string", ...options });
const num = (options: LeafOptions = {}): LeafSpec => ({ kind: "leaf", type: "number", ...options });
const bool = (defaultValue?: boolean): LeafSpec =>
  defaultValue === undefined ? { kind: "leaf", type: "boolean" } : { kind: "leaf", type: "boolean", default: defaultValue };
const date = (): LeafSpec => ({ kind: "leaf", type: "date" });
/** `[String]` / `[Number]`: an empty list unless said otherwise, as Mongoose defaults arrays. */
const list = (of: Primitive, options: { enum?: readonly string[]; default?: (() => unknown[]) | undefined } = {}): ListSpec => ({
  kind: "list",
  of,
  ...(options.enum ? { enum: options.enum } : {}),
  default: "default" in options ? options.default : () => [],
});
const block = (fields: Shape): BlockSpec => ({ kind: "block", fields });
const blockList = (fields: Shape, defaultValue: () => Array<Record<string, unknown>> = () => []): BlockListSpec => ({
  kind: "blockList",
  fields,
  default: defaultValue,
});

function rateLimitPreset(): LeafSpec {
  return str({ enum: RATE_LIMIT_PRESETS, default: "default" });
}

function numberingBlock(prefix: string): BlockSpec {
  return block({ prefix: str({ default: prefix }), padding: num({ default: NUMBER_PADDING.default }) });
}

function storageBlock(extra: Shape = {}): BlockSpec {
  return block({
    ...extra,
    bucketName: str(),
    privateBucketName: str(),
    accessKeyId: str(),
    secretAccessKey: str(),
    publicUrl: str(),
  });
}

function channels(names: readonly string[], on: Record<string, boolean>): BlockSpec {
  return block(Object.fromEntries(names.map((name) => [name, bool(on[name] ?? false)])));
}

// ── The schema ───────────────────────────────────────────────────────────────

export const SETTINGS_SCHEMA = {
  general: block({
    storeName: str({ required: true, default: DEFAULT_STORE_NAME }),
    storeDescription: str(),
    storeEmail: str({ required: true, default: "store@example.com" }),
    storePhone: str(),
    storeAddress: str(),
    logoUrl: str(),
    darkModeLogoUrl: str(),
    faviconUrl: str(),
    // SVG logos (RC-4): the sanitized vector of each picture above, when it was uploaded as an SVG (lib/storage/vector-url.ts).
    // The picture's own address stays the PNG every reader takes; a page uses the vector only while both name one upload.
    logoVectorUrl: str(),
    darkModeLogoVectorUrl: str(),
    faviconVectorUrl: str(),
    // The sign-in page's slides: pictures drawn one after another in the panel beside the form, each for
    // `loginSlideSeconds`, moving in by `loginSlideTransition` (lib/settings/sections/general.ts).
    loginSlides: list("string"),
    loginSlideSeconds: num({ min: 2, max: 60, default: 5 }),
    loginSlideTransition: str({ enum: ["slide", "fade"], default: "slide" }),
    defaultLanguage: str({ default: DEFAULT_LANGUAGE }),
    defaultCurrency: str({ default: DEFAULT_CURRENCY }),
    supportedLanguages: list("string", { default: () => [DEFAULT_LANGUAGE] }),
    timezone: str({ default: "UTC" }),
    fiscalYearStart: block({
      month: num({ min: 1, max: 12, default: 1 }),
      day: num({ min: 1, max: 31, default: 1 }),
    }),
    pricesIncludeTax: bool(false),
  }),

  appearance: block({
    primaryColor: str({ default: DEFAULT_PRIMARY_COLOR }),
    secondaryColor: str({ default: DEFAULT_SECONDARY_COLOR }),
    accentColor: str({ default: DEFAULT_ACCENT_COLOR }),
    skeletonColor: str({ default: "" }),
    chartColor4: str({ default: "" }),
    chartColor5: str({ default: "" }),
    chartColor6: str({ default: "" }),
    // The branding editor's colours beyond the brand colour (`primaryColor`); empty is "the app's" (lib/branding/look.ts).
    actionColor: str({ default: "" }),
    actionColorDark: str({ default: "" }),
    brandColorDark: str({ default: "" }),
    headerColor: str({ default: "" }),
    theme: str({ enum: ["light", "dark"], default: DEFAULT_THEME_MODE }),
    presetColor: str({ enum: ["default", "cyan", "purple", "blue", "orange", "red"], default: DEFAULT_PRESET_COLOR }),
    customPresets: blockList({
      id: str({ required: true }),
      name: str({ default: "" }),
      primaryColor: str({ default: "" }),
      secondaryColor: str({ default: "" }),
      accentColor: str({ default: "" }),
    }),
  }),

  email: block({
    enabled: bool(false),
    smtp: block({
      host: str(),
      port: num({ default: 587 }),
      user: str(),
      password: str(),
      secure: bool(false),
    }),
    fromEmail: str(),
    fromName: str(),
    replyTo: str(),
    logRetentionDays: num({ enum: [7, 30, 90], default: 30 }),
  }),

  sms: block({
    enabled: bool(false),
    provider: str({ enum: SMS_PROVIDERS, default: "twilio" }),
    http: block({
      url: str(),
      method: str({ enum: ["POST", "GET"], default: "POST" }),
      encoding: str({ enum: ["json", "form"], default: "json" }),
      authHeaderName: str(),
      authHeaderValue: str(),
      bodyTemplate: str({ maxlength: 2000 }),
      from: str(),
      messageIdPath: str(),
    }),
    authDailyCap: num({ min: 0, max: 10000, default: 50 }),
    twilio: block({
      accountSid: str(),
      authToken: str(),
      messagingServiceSid: str(),
      fromNumber: str(),
    }),
    defaultCountry: str(),
    includeLinks: bool(true),
    logRetentionDays: num({ enum: [7, 30, 90], default: 30 }),
    verifiedAt: date(),
    verificationFingerprint: str(),
  }),

  maintenance: block({
    enabled: bool(false),
    // Empty by default: lib/maintenance.ts words the page from the business's
    // name at render time, so a renamed business never shows a stale title.
    title: str({ default: "" }),
    message: str({ default: "" }),
    backgroundImageUrl: str(),
    countdownEnabled: bool(false),
    countdownEndsAt: str(),
    allowedIPs: list("string"),
  }),

  security: block({
    smtpVerifiedAt: date(),
    smtpVerificationFingerprint: str(),
    twoFactorEnabled: bool(false),
    // No min/max on these four, deliberately: the settings API refuses a new
    // bad value, and each consumer clamps what it reads
    // (`normalizeSessionMaxAgeDays`, `normalizePasswordPolicy`,
    // `normalizeLockoutPolicy`), so a business already holding an
    // out-of-range value can still open the one screen that corrects it.
    sessionMaxAgeDays: num({ default: DEFAULT_SESSION_MAX_AGE_DAYS }),
    maxLoginAttempts: num({ default: DEFAULT_MAX_LOGIN_ATTEMPTS }),
    lockoutDurationMinutes: num({ default: DEFAULT_LOCKOUT_MINUTES }),
    rateLimiting: block({
      enabled: bool(true),
      ipPreset: rateLimitPreset(),
      userPreset: rateLimitPreset(),
      authPreset: rateLimitPreset(),
    }),
    minPasswordLength: num({ default: 8 }),
    requireUppercase: bool(false),
    requireLowercase: bool(false),
    requireNumbers: bool(false),
    requireSpecialChars: bool(false),
    passwordResetBySms: bool(false),
    smsRecoveryCountries: list("string", { default: undefined }),
  }),

  storage: block({
    provider: str({ enum: ["cloudflare_r2", "s3", "minio", "digitalocean"], default: "cloudflare_r2" }),
    r2: storageBlock({ accountId: str() }),
    s3: storageBlock({ region: str({ default: "us-east-1" }) }),
    minio: storageBlock({ endpoint: str(), region: str({ default: "us-east-1" }) }),
    digitalocean: storageBlock({ region: str({ default: "nyc3" }) }),
    maxFileSizeMB: num({ default: 20 }),
    maxImageSizeMB: num({ default: 20 }),
    maxVideoSizeMB: num({ default: 1024 }),
    // The owner narrows this list from the Storage tab; the settings API
    // refuses anything outside it. Kept in one place so the default and the
    // ceiling cannot drift apart.
    allowedMimeTypes: list("string", { default: () => [...SUPPORTED_UPLOAD_MIME_TYPES] }),
    pathPrefix: str({ default: "uploads/" }),
  }),

  tax: block({
    defaultTaxGroupId: str({ default: null }),
    rounding: str({ enum: TAX_ROUNDING_MODES, default: "document" }),
    exemptReasons: list("string"),
    // G1: the business's own tax registration, printed on its receipts and invoices when set.
    registrationLabel: str({ default: "" }),
    registrationNumber: str({ default: "" }),
    // G6: who may sell tax-free at the till, and whether only the listed reasons are taken.
    exemptPermission: str({ enum: TAX_EXEMPT_PERMISSION_MODES, default: "discount" }),
    exemptReasonsOnly: bool(false),
  }),

  numbering: block({
    ...Object.fromEntries(NUMBERED_DOCUMENTS.map((kind) => [kind, numberingBlock(DEFAULT_NUMBER_PREFIX[kind])])),
    // The branch's code after the prefix (lib/settings/sections/numbering.ts `numberingUsesBranchCode`).
    branchCode: bool(false),
  }),

  receipt: block({
    paperWidth: num({ enum: RECEIPT_PAPER_WIDTHS, default: DEFAULT_RECEIPT_SETTINGS.paperWidth }),
    showLogo: bool(DEFAULT_RECEIPT_SETTINGS.showLogo),
    logoUrl: str({ default: "" }),
    header: str({ default: "" }),
    footer: str({ default: "" }),
    showTaxBreakdown: bool(DEFAULT_RECEIPT_SETTINGS.showTaxBreakdown),
    showTaxNumbers: bool(DEFAULT_RECEIPT_SETTINGS.showTaxNumbers),
    showTaxByRate: bool(DEFAULT_RECEIPT_SETTINGS.showTaxByRate),
    showLoyaltyBalance: bool(DEFAULT_RECEIPT_SETTINGS.showLoyaltyBalance),
    // v1.1 (W5-T2): without it here a save of `receipt.showTableNumber` answered 200 and was dropped (an unknown dot path).
    showTableNumber: bool(DEFAULT_RECEIPT_SETTINGS.showTableNumber),
  }),

  tenders: block({
    enabled: list("string", { enum: TENDER_KINDS, default: () => [...DEFAULT_TENDER_SETTINGS.enabled] }),
    cashRounding: block({
      increment: num({ default: 0 }),
      mode: str({ enum: CASH_ROUNDING_MODES, default: "nearest" }),
    }),
    allowDeposits: bool(DEFAULT_TENDER_SETTINGS.allowDeposits),
    // No default: unset, the value once saved on Settings → Loyalty still applies (storeCreditExpiryDaysOf).
    storeCreditExpiryDays: num({ min: 0 }),
    tradeInCap: num({ min: 0, default: 0 }),
    roomCharge: bool(DEFAULT_TENDER_SETTINGS.roomCharge),
  }),

  pos: block({
    requireOpenRegister: bool(DEFAULT_POS_SETTINGS.requireOpenRegister),
    quickKeys: list("string"),
    openCashDrawer: bool(DEFAULT_POS_SETTINGS.openCashDrawer),
    discountCapPercent: num({ default: DEFAULT_POS_SETTINGS.discountCapPercent }),
    gridProducts: num({ default: DEFAULT_POS_SETTINGS.gridProducts }),
    offlineHours: num({ default: DEFAULT_POS_SETTINGS.offlineHours }),
    sounds: block({
      enabled: bool(true),
      volume: num({ default: DEFAULT_POS_SETTINGS.sounds.volume }),
      addToCart: bool(true),
      payment: bool(true),
      orderComplete: bool(true),
      error: bool(true),
    }),
    oversellPolicy: str({ enum: OVERSELL_POLICIES, default: DEFAULT_POS_SETTINGS.oversellPolicy }),
    salespersonMode: str({ enum: SALESPERSON_MODES, default: DEFAULT_POS_SETTINGS.salespersonMode }),
    idleLockMinutes: num({ default: DEFAULT_POS_SETTINGS.idleLockMinutes }),
    receiptSending: block({
      email: bool(DEFAULT_POS_SETTINGS.receiptSending.email),
      sms: bool(DEFAULT_POS_SETTINGS.receiptSending.sms),
    }),
    printedReceipts: bool(DEFAULT_POS_SETTINGS.printedReceipts),
    // Shift R2: the notes and coins a drawer is counted in; empty is the currency's built-in list.
    denominations: list("number"),
    // Shift R4: a blind closing count, and the variance past which a close needs approval (0: none).
    blindClose: bool(DEFAULT_POS_SETTINGS.blindClose),
    // BT port wave 0: shared-feature switches, off until a type default or the owner turns them on.
    weighingTare: bool(DEFAULT_POS_SETTINGS.weighingTare),
    giftReceipts: bool(DEFAULT_POS_SETTINGS.giftReceipts),
    warrantyCards: bool(DEFAULT_POS_SETTINGS.warrantyCards),
    crossSell: bool(DEFAULT_POS_SETTINGS.crossSell),
    serviceJobs: bool(DEFAULT_POS_SETTINGS.serviceJobs),
    installments: bool(DEFAULT_POS_SETTINGS.installments),
    priceFloor: bool(DEFAULT_POS_SETTINGS.priceFloor),
    priceLists: bool(DEFAULT_POS_SETTINGS.priceLists),
    b2bPortal: bool(DEFAULT_POS_SETTINGS.b2bPortal),
    memberships: bool(DEFAULT_POS_SETTINGS.memberships),
    tradeTypes: bool(DEFAULT_POS_SETTINGS.tradeTypes),
    creditHold: bool(DEFAULT_POS_SETTINGS.creditHold),
    creditNotes: bool(DEFAULT_POS_SETTINGS.creditNotes),
    creditHoldDays: num({ min: 1, default: DEFAULT_POS_SETTINGS.creditHoldDays }),
    varianceApprovalLimit: num({ min: 0, default: DEFAULT_POS_SETTINGS.varianceApprovalLimit }),
    // Shift R6: the float a shift starts from by default, and the most it opens with without a note (0: none).
    defaultFloat: num({ min: 0, default: DEFAULT_POS_SETTINGS.defaultFloat }),
    maxFloat: num({ min: 0, default: DEFAULT_POS_SETTINGS.maxFloat }),
    // The Aisle layout's promotion banners, turning over the till's totals, in order; empty shows none.
    adImages: list("string"),
    // CRM 2 P43: read through normalizeScaleBarcodes.
    scaleBarcodes: block({
      enabled: bool(DEFAULT_POS_SETTINGS.scaleBarcodes.enabled),
      prefixes: list("string", { default: () => [...DEFAULT_POS_SETTINGS.scaleBarcodes.prefixes] }),
      itemDigits: num({ default: DEFAULT_POS_SETTINGS.scaleBarcodes.itemDigits }),
      valueDigits: num({ default: DEFAULT_POS_SETTINGS.scaleBarcodes.valueDigits }),
      mode: str({ enum: SCALE_BARCODE_MODES, default: DEFAULT_POS_SETTINGS.scaleBarcodes.mode }),
      decimals: num({ default: DEFAULT_POS_SETTINGS.scaleBarcodes.decimals }),
    }),
    kiosk: block({
      enabled: bool(DEFAULT_POS_SETTINGS.kiosk.enabled),
      expiryMinutes: num({ min: KIOSK_EXPIRY_MINUTES.min, max: KIOSK_EXPIRY_MINUTES.max, default: DEFAULT_POS_SETTINGS.kiosk.expiryMinutes }),
      maxOpenPerKiosk: num({ min: KIOSK_MAX_OPEN_PER_KIOSK.min, max: KIOSK_MAX_OPEN_PER_KIOSK.max, default: DEFAULT_POS_SETTINGS.kiosk.maxOpenPerKiosk }),
      handover: str({ enum: KIOSK_HANDOVER_MODES, default: DEFAULT_POS_SETTINGS.kiosk.handover }),
      printTicket: bool(DEFAULT_POS_SETTINGS.kiosk.printTicket),
      idleSeconds: num({ min: KIOSK_IDLE_SECONDS.min, max: KIOSK_IDLE_SECONDS.max, default: DEFAULT_POS_SETTINGS.kiosk.idleSeconds }),
      ticketFooter: str({ trim: true, maxlength: KIOSK_TICKET_FOOTER_MAX_LENGTH, default: DEFAULT_POS_SETTINGS.kiosk.ticketFooter }),
    }),
  }),

  inventory: block({
    negativeStock: str({ enum: NEGATIVE_STOCK_POLICIES, default: DEFAULT_INVENTORY_SETTINGS.negativeStock }),
    lowStockThreshold: num({ default: DEFAULT_INVENTORY_SETTINGS.lowStockThreshold }),
    adjustmentApproval: bool(DEFAULT_INVENTORY_SETTINGS.adjustmentApproval),
    countApproval: bool(DEFAULT_INVENTORY_SETTINGS.countApproval),
    separateApprover: bool(DEFAULT_INVENTORY_SETTINGS.separateApprover),
    // BT port wave 0: shared-feature switches, off until a type default or the owner turns them on.
    collections: bool(DEFAULT_INVENTORY_SETTINGS.collections),
    rfid: bool(DEFAULT_INVENTORY_SETTINGS.rfid),
    serialNumbers: bool(DEFAULT_INVENTORY_SETTINGS.serialNumbers),
    warrantyClaims: bool(DEFAULT_INVENTORY_SETTINGS.warrantyClaims),
    deviceModels: bool(DEFAULT_INVENTORY_SETTINGS.deviceModels),
    specifications: bool(DEFAULT_INVENTORY_SETTINGS.specifications),
    invoiceCharges: bool(DEFAULT_INVENTORY_SETTINGS.invoiceCharges),
    customerProjects: bool(DEFAULT_INVENTORY_SETTINGS.customerProjects),
    deliveryVehicles: bool(DEFAULT_INVENTORY_SETTINGS.deliveryVehicles),
    maxStock: bool(DEFAULT_INVENTORY_SETTINGS.maxStock),
    salesOrders: bool(DEFAULT_INVENTORY_SETTINGS.salesOrders),
    digitalGoods: bool(DEFAULT_INVENTORY_SETTINGS.digitalGoods),
    customerMoq: bool(DEFAULT_INVENTORY_SETTINGS.customerMoq),
    requisitions: bool(DEFAULT_INVENTORY_SETTINGS.requisitions),
    tags: bool(DEFAULT_INVENTORY_SETTINGS.tags),
    assetMaintenance: bool(DEFAULT_INVENTORY_SETTINGS.assetMaintenance),
  }),

  loyalty: block({
    enabled: bool(DEFAULT_LOYALTY_SETTINGS.enabled),
    // No default (2026-10-19): unset, the share the points per unit below give back applies (normalizeLoyaltySettings).
    earnPercent: num({ min: 0, max: 100 }),
    pointsPerUnit: num({ default: DEFAULT_LOYALTY_SETTINGS.pointsPerUnit }),
    rounding: str({ enum: LOYALTY_ROUNDING_MODES, default: DEFAULT_LOYALTY_SETTINGS.rounding }),
    valuePerPoint: num({ default: DEFAULT_LOYALTY_SETTINGS.valuePerPoint }),
    minRedeemPoints: num({ default: DEFAULT_LOYALTY_SETTINGS.minRedeemPoints }),
    maxRedeemPercent: num({ default: DEFAULT_LOYALTY_SETTINGS.maxRedeemPercent }),
    earnOnServices: bool(DEFAULT_LOYALTY_SETTINGS.earnOnServices),
    tiers: blockList(
      {
        name: str({ required: true, trim: true, maxlength: 40 }),
        threshold: num({ required: true, min: 0 }),
        multiplier: num({ default: 1, min: 0 }),
        // CRM P8: the badge colour; none reads the default tier's of the same name (lib/loyalty/tier-view.ts).
        colour: str({ enum: BADGE_COLOURS }),
      },
      () => DEFAULT_LOYALTY_SETTINGS.tiers.map((tier) => ({ ...tier })),
    ),
    // Legacy (G16): read only while `tenders.storeCreditExpiryDays` is unset (storeCreditExpiryDaysOf).
    storeCreditExpiryDays: num({ default: 0 }),
    // CRM 2 P30–P33: null is off. `pointsExpirySince` is written by the save, never by the form.
    pointsExpireAfterMonths: num({ default: null }),
    pointsExpiryNoticeDays: num({ default: DEFAULT_LOYALTY_SETTINGS.pointsExpiryNoticeDays }),
    pointsExpirySince: date(),
  }),

  giftCards: block({
    // 2026-10-27: the whole feature, and when it went off (written by the save, not the form).
    featureEnabled: bool(DEFAULT_GIFT_CARD_SETTINGS.featureEnabled),
    pausedSince: date(),
    enabled: bool(DEFAULT_GIFT_CARD_SETTINGS.enabled),
    acceptRedemption: bool(DEFAULT_GIFT_CARD_SETTINGS.acceptRedemption),
    codeFormat: block({
      charset: str({ enum: GIFT_CARD_CHARSETS, default: DEFAULT_GIFT_CARD_SETTINGS.codeFormat.charset }),
      length: num({ default: DEFAULT_GIFT_CARD_SETTINGS.codeFormat.length }),
      groupSize: num({ default: DEFAULT_GIFT_CARD_SETTINGS.codeFormat.groupSize }),
      prefix: str({ default: DEFAULT_GIFT_CARD_SETTINGS.codeFormat.prefix, trim: true, maxlength: 6 }),
    }),
    minValue: num({ default: DEFAULT_GIFT_CARD_SETTINGS.minValue }),
    maxValue: num({ default: DEFAULT_GIFT_CARD_SETTINGS.maxValue }),
    defaultExpiryDays: num({ default: DEFAULT_GIFT_CARD_SETTINGS.defaultExpiryDays }),
    refundExtensionDays: num({ default: DEFAULT_GIFT_CARD_SETTINGS.refundExtensionDays }),
    pinRequired: bool(DEFAULT_GIFT_CARD_SETTINGS.pinRequired),
    // R12 (G17): a new card's PIN length, read through normalizeGiftCardSettings.
    pinLength: num({ default: DEFAULT_GIFT_CARD_SETTINGS.pinLength }),
    // R7: read through normalizeGiftCardSettings, as the rest.
    reloadExtendsExpiry: bool(DEFAULT_GIFT_CARD_SETTINGS.reloadExtendsExpiry),
    expiryReminderDays: num({ default: DEFAULT_GIFT_CARD_SETTINGS.expiryReminderDays }),
    breakageOnExpiry: bool(DEFAULT_GIFT_CARD_SETTINGS.breakageOnExpiry),
  }),

  accounting: block({
    // A branch named here cannot be deleted (lib/locations/references.ts reads it).
    branchCashAccounts: blockList({
      locationId: str({ required: true, trim: true, maxlength: 24 }),
      accountId: str({ required: true, trim: true, maxlength: 24 }),
    }),
    defaultBankAccountId: str({ default: null, trim: true, maxlength: 24 }),
    tenderAccounts: block({
      card: str({ default: null, trim: true, maxlength: 24 }),
      bank: str({ default: null, trim: true, maxlength: 24 }),
      manual: str({ default: null, trim: true, maxlength: 24 }),
    }),
    // Whether the menu offers the accountant's pages (lib/settings/sections/accounting.ts).
    accountantTools: bool(true),
  }),

  notifications: block({
    events: block(
      Object.fromEntries(
        NOTIFICATION_EVENT_KEYS.map((key) => [key, channels(["inApp", "email", "sms"], DEFAULT_NOTIFICATION_SETTINGS.events[key])]),
      ),
    ),
    customers: block(
      Object.fromEntries(
        CUSTOMER_NOTICE_KEYS.map((key) => [key, channels(["email", "sms"], DEFAULT_NOTIFICATION_SETTINGS.customers[key])]),
      ),
    ),
    billDueDays: num({ default: DEFAULT_NOTIFICATION_SETTINGS.billDueDays }),
    customerDueAfterDays: num({ default: DEFAULT_NOTIFICATION_SETTINGS.customerDueAfterDays }),
    customerDueRepeatDays: num({ default: DEFAULT_NOTIFICATION_SETTINGS.customerDueRepeatDays }),
    // CRM 2 P24: no default list: never saved, normalizeNotificationSettings makes the one step from
    // `customerDueAfterDays` above, so a business's reminders stay as they were.
    customerDueSteps: blockList({
      afterDays: num({ required: true }),
      templateEvent: str({ required: true, enum: DUE_STEP_TEMPLATE_EVENTS }),
    }),
    customerDueMinAmount: num({ default: DEFAULT_NOTIFICATION_SETTINGS.customerDueMinAmount }),
    customerDueFollowUpTask: bool(DEFAULT_NOTIFICATION_SETTINGS.customerDueFollowUpTask),
    storeCreditNoticeDays: num({ default: DEFAULT_NOTIFICATION_SETTINGS.storeCreditNoticeDays }),
    batchExpiryNoticeDays: num({ default: DEFAULT_NOTIFICATION_SETTINGS.batchExpiryNoticeDays }),
    memberAbsentDays: num({ default: DEFAULT_NOTIFICATION_SETTINGS.memberAbsentDays }),
    registerCloseTime: str({ default: DEFAULT_NOTIFICATION_SETTINGS.registerCloseTime }),
    digestHour: num({ default: DEFAULT_NOTIFICATION_SETTINGS.digestHour }),
  }),

  // docs/QUOTATION_PLAN.md P15: read through normalizeQuotationSettings, as the others.
  quotations: block({
    enabled: bool(DEFAULT_QUOTATION_SETTINGS.enabled),
    validityDays: num({ default: DEFAULT_QUOTATION_SETTINGS.validityDays }),
    terms: str({ default: DEFAULT_QUOTATION_SETTINGS.terms, trim: true, maxlength: QUOTATION_BOUNDS.terms }),
    convertPrice: str({ enum: QUOTATION_CONVERT_PRICES, default: DEFAULT_QUOTATION_SETTINGS.convertPrice }),
  }),
  // HRM (docs/HRM_PLAN.md §4.15): read through normalizeHrSettings, as the others. A rule
  // that is off is null, so those numbers have no default.
  hr: block({
    featureEnabled: bool(DEFAULT_HR_SETTINGS.featureEnabled),
    weekStartsOn: num({ default: DEFAULT_HR_SETTINGS.weekStartsOn }),
    workDays: list("number", { default: () => [...DEFAULT_HR_SETTINGS.workDays] }),
    weeklyHours: num({ default: DEFAULT_HR_SETTINGS.weeklyHours }),
    clockAnyBranch: bool(DEFAULT_HR_SETTINGS.clockAnyBranch),
    missingClockOutHours: num({ default: DEFAULT_HR_SETTINGS.missingClockOutHours }),
    graceMinutes: num({ default: DEFAULT_HR_SETTINGS.graceMinutes }),
    roundingMinutes: num({ default: DEFAULT_HR_SETTINGS.roundingMinutes }),
    paidBreakMinutes: num({ default: DEFAULT_HR_SETTINGS.paidBreakMinutes }),
    autoBreak: block({
      enabled: bool(DEFAULT_HR_SETTINGS.autoBreak.enabled),
      afterHours: num({ default: DEFAULT_HR_SETTINGS.autoBreak.afterHours }),
      minutes: num({ default: DEFAULT_HR_SETTINGS.autoBreak.minutes }),
    }),
    leaveYear: str({ enum: HR_LEAVE_YEARS, default: DEFAULT_HR_SETTINGS.leaveYear }),
    leaveYearStartMonth: num({ default: DEFAULT_HR_SETTINGS.leaveYearStartMonth }),
    defaultPayFrequency: str({ enum: PAY_FREQUENCIES, default: DEFAULT_HR_SETTINGS.defaultPayFrequency }),
    monthlyPeriodStartDay: num({ default: DEFAULT_HR_SETTINGS.monthlyPeriodStartDay }),
    weeklyPeriodStart: str({ default: null, trim: true, maxlength: 10 }),
    prorateBy: str({ enum: HR_PRORATE_BY, default: DEFAULT_HR_SETTINGS.prorateBy }),
    deductAbsence: bool(DEFAULT_HR_SETTINGS.deductAbsence),
    overtime: block({
      dailyAfterHours: num({ default: null }),
      weeklyAfterHours: num({ default: null }),
      multiplier: num({ default: DEFAULT_HR_SETTINGS.overtime.multiplier }),
      holidayMultiplier: num({ default: DEFAULT_HR_SETTINGS.overtime.holidayMultiplier }),
    }),
    salaryExpenseAccountId: str({ default: null, trim: true, maxlength: 24 }),
    payslipEmail: bool(DEFAULT_HR_SETTINGS.payslipEmail),
    payslipShowEmployer: bool(DEFAULT_HR_SETTINGS.payslipShowEmployer),
    rosterSms: bool(DEFAULT_HR_SETTINGS.rosterSms),
    rosterEmail: bool(DEFAULT_HR_SETTINGS.rosterEmail),
    documentExpiryNoticeDays: num({ default: DEFAULT_HR_SETTINGS.documentExpiryNoticeDays }),
    onboardingChecklist: list("string"),
    offboardingChecklist: list("string"),
    labourRules: block({
      maxDailyHours: num({ default: null }),
      maxWeeklyHours: num({ default: null }),
      minRestHours: num({ default: null }),
      breakRequiredAfterHours: num({ default: null }),
      minimumHourlyWage: num({ default: null }),
      minorMaxDailyHours: num({ default: null }),
    }),
    eraseAfterYears: num({ default: null }),
    // HRM2 (docs/HRM2_PLAN.md §4.2): one block per feature, each off by default (E6).
    lateRule: block({
      enabled: bool(false),
      mode: str({ enum: HR_LATE_MODES, default: HF.lateRule.mode }),
      latesPerDeduction: num({ default: HF.lateRule.latesPerDeduction }),
      deductDays: num({ default: HF.lateRule.deductDays }),
      fixedAmount: num({ default: null }),
      tiers: blockList({ fromMinutes: num({ required: true }), toMinutes: num({ default: null }), days: num({ required: true }) }),
      freeLates: num({ default: HF.lateRule.freeLates }),
      maxDaysPerPeriod: num({ default: null }),
      includeEarly: bool(HF.lateRule.includeEarly),
      autoApply: bool(HF.lateRule.autoApply),
      exemptDepartmentIds: list("string"),
      exemptEmploymentTypes: list("string", { enum: EMPLOYMENT_TYPES }),
    }),
    approvals: block({
      payRun: block({
        enabled: bool(false),
        separateApprover: bool(HF.approvals.payRun.separateApprover),
        separatePayer: bool(HF.approvals.payRun.separatePayer),
        ownerAbove: num({ default: null }),
        noOwnLine: bool(HF.approvals.payRun.noOwnLine),
      }),
      leave: block({
        enabled: bool(false),
        managerStep: bool(HF.approvals.leave.managerStep),
        secondStep: str({ enum: HR_LEAVE_SECOND_STEPS, default: HF.approvals.leave.secondStep }),
        overDays: num({ default: HF.approvals.leave.overDays }),
        typeIds: list("string"),
      }),
      payChange: block({ enabled: bool(false) }),
      claim: block({ enabled: bool(false), secondStepAbove: num({ default: null }) }),
      remindAfterDays: num({ default: HF.approvals.remindAfterDays }),
      escalateAfterDays: num({ default: HF.approvals.escalateAfterDays }),
    }),
    bonus: block({ enabled: bool(false) }),
    variablePay: block({ enabled: bool(false) }),
    tax: block({ enabled: bool(false), roundTo: num({ default: HF.tax.roundTo }), showOnPayslip: bool(HF.tax.showOnPayslip) }),
    pf: block({
      enabled: bool(false),
      employeePercent: num({ default: null }),
      employerPercent: num({ default: null }),
      base: str({ enum: HR_PF_BASES, default: HF.pf.base }),
      eligible: str({ enum: HR_PF_ELIGIBILITY, default: HF.pf.eligible }),
      afterMonths: num({ default: HF.pf.afterMonths }),
      heldBy: str({ enum: HR_PF_HELD_BY, default: HF.pf.heldBy }),
      vesting: blockList({ years: num({ required: true }), percent: num({ required: true }) }),
    }),
    gratuity: block({
      enabled: bool(false),
      unit: str({ enum: HR_GRATUITY_UNITS, default: HF.gratuity.unit }),
      perYear: num({ default: HF.gratuity.perYear }),
      minYears: num({ default: HF.gratuity.minYears }),
      partialYear: str({ enum: HR_GRATUITY_PARTIAL_YEAR, default: HF.gratuity.partialYear }),
      provision: bool(HF.gratuity.provision),
    }),
    probation: block({
      enabled: bool(false),
      defaultMonths: num({ default: HF.probation.defaultMonths }),
      noticeDays: num({ default: HF.probation.noticeDays }),
      leaveDuring: bool(HF.probation.leaveDuring),
      bonusDuring: bool(HF.probation.bonusDuring),
    }),
    payChanges: block({ enabled: bool(false) }),
    letters: block({ enabled: bool(false) }),
    appraisal: block({ enabled: bool(false), bands: blockList({ min: num({ required: true }), percent: num({ required: true }) }) }),
    training: block({ enabled: bool(false), expiryNoticeDays: num({ default: HF.training.expiryNoticeDays }) }),
    recruitment: block({
      enabled: bool(false),
      stages: list("string", { default: () => [...HF.recruitment.stages] }),
      eraseAfterMonths: num({ default: null }),
    }),
    openShifts: block({ enabled: bool(false), assign: str({ enum: HR_OPEN_SHIFT_ASSIGN, default: HF.openShifts.assign }) }),
    availability: block({ enabled: bool(false), needsApproval: bool(HF.availability.needsApproval) }),
    staffing: block({
      enabled: bool(false),
      salesPerPersonHour: num({ default: null }),
      billsPerPersonHour: num({ default: null }),
      minimumPeople: num({ default: HF.staffing.minimumPeople }),
      weeks: num({ default: HF.staffing.weeks }),
    }),
    claims: block({
      enabled: bool(false),
      maxPerClaim: num({ default: null }),
      payVia: str({ enum: HR_CLAIM_PAY_VIA, default: HF.claims.payVia }),
    }),
  }),


  // CRM (docs/CRM_PLAN.md §4.9): read through normalizeMarketingSettings, as the others.
  marketing: block({
    quietHours: block({
      start: str({ default: DEFAULT_MARKETING_SETTINGS.quietHours.start, trim: true }),
      end: str({ default: DEFAULT_MARKETING_SETTINGS.quietHours.end, trim: true }),
    }),
    frequencyCap: block({
      count: num({ default: DEFAULT_MARKETING_SETTINGS.frequencyCap.count }),
      days: num({ default: DEFAULT_MARKETING_SETTINGS.frequencyCap.days }),
    }),
    dailySmsCap: num({ default: DEFAULT_MARKETING_SETTINGS.dailySmsCap }),
    // By locale; a locale left out reads the translation of the default line.
    smsOptOutLine: block(Object.fromEntries(MARKETING_OPT_OUT_LOCALES.map((locale) => [locale, str({ trim: true, maxlength: 60 })]))),
    historyMonths: num({ default: DEFAULT_MARKETING_SETTINGS.historyMonths }),
    returnWindowDays: num({ default: DEFAULT_MARKETING_SETTINGS.returnWindowDays }),
    couponsEnabled: bool(DEFAULT_MARKETING_SETTINGS.couponsEnabled),
    // CRM 2 P42, P46.
    promotionsEnabled: bool(DEFAULT_MARKETING_SETTINGS.promotionsEnabled),
    feedbackEnabled: bool(DEFAULT_MARKETING_SETTINGS.feedbackEnabled),
    feedbackAudience: str({ enum: FEEDBACK_AUDIENCES, default: DEFAULT_MARKETING_SETTINGS.feedbackAudience }),
  }),

  // Restaurant (docs/port-v1.1/PLAN.md D10): read through normalizeRestaurantSettings, as the others.
  restaurant: block({
    enabled: bool(DEFAULT_RESTAURANT_SETTINGS.enabled),
    tillStart: str({ enum: RESTAURANT_TILL_STARTS, default: DEFAULT_RESTAURANT_SETTINGS.tillStart }),
    askGuests: bool(DEFAULT_RESTAURANT_SETTINGS.askGuests),
    clearTables: bool(DEFAULT_RESTAURANT_SETTINGS.clearTables),
    counterTickets: bool(DEFAULT_RESTAURANT_SETTINGS.counterTickets),
    noKitchenCategories: list("string"),
    qrOrders: str({ enum: QR_ORDER_INTAKES, default: DEFAULT_RESTAURANT_SETTINGS.qrOrders }),
    receiptOrderNumber: bool(DEFAULT_RESTAURANT_SETTINGS.receiptOrderNumber),
    printTills: blockList({ locationId: str({ required: true }), registerId: str({ required: true }) }),
    kitchenAccept: bool(DEFAULT_RESTAURANT_SETTINGS.kitchenAccept),
    kitchenLateMinutes: num({ default: DEFAULT_RESTAURANT_SETTINGS.kitchenLateMinutes }),
    courses: list("string", { default: () => [...DEFAULT_RESTAURANT_SETTINGS.courses] }),
    tapOpensOrder: bool(DEFAULT_RESTAURANT_SETTINGS.tapOpensOrder),
    menuView: str({ enum: RESTAURANT_MENU_VIEWS, default: DEFAULT_RESTAURANT_SETTINGS.menuView }),
    // --- rst-t4 ---
    tableOrderNumber: bool(DEFAULT_RESTAURANT_SETTINGS.tableOrderNumber),
    onlineStatus: str({ enum: ONLINE_STORE_STATUSES, default: DEFAULT_RESTAURANT_SETTINGS.onlineStatus }),
    onlineBusyMinutes: num({ default: DEFAULT_RESTAURANT_SETTINGS.onlineBusyMinutes }),
    onlineAutoAccept: bool(DEFAULT_RESTAURANT_SETTINGS.onlineAutoAccept),
    // --- rst-t5 ---
    holdBeforeBookingMinutes: num({ default: DEFAULT_RESTAURANT_SETTINGS.holdBeforeBookingMinutes }),
    noShowDeposit: str({ enum: NO_SHOW_DEPOSITS, default: DEFAULT_RESTAURANT_SETTINGS.noShowDeposit }),
    depositNoticeHours: num({ default: DEFAULT_RESTAURANT_SETTINGS.depositNoticeHours }),
    servicePeriods: blockList({
      key: str({ required: true, trim: true, lowercase: true, maxlength: 30 }),
      name: str({ trim: true, maxlength: 30 }),
      start: str({ required: true, trim: true, maxlength: 5 }),
      end: str({ required: true, trim: true, maxlength: 5 }),
    }, () => DEFAULT_RESTAURANT_SETTINGS.servicePeriods.map((period) => ({ ...period }))),
    // --- end rst-t5 ---
    // --- rst-t6 --- the table's QR card.
    qrCard: block({
      headline: str({ default: DEFAULT_RESTAURANT_SETTINGS.qrCard.headline }),
      subline: str({ default: "" }),
      showSteps: bool(true),
      showPayNames: bool(true),
    }),
    // Posmic D-854: a restaurant's catering add-on, the Owner's switch (lib/business-type/addons.ts, POST /api/business/addons);
    // a settings save never writes it.
    catering: bool(false),
    // --- rst-t3 ---
    serviceChargePercent: num({ min: 0, max: 30, default: DEFAULT_RESTAURANT_SETTINGS.serviceChargePercent }),
    serviceChargeOn: list("string", { default: () => [...DEFAULT_RESTAURANT_SETTINGS.serviceChargeOn] }),
    serviceChargeTaxed: bool(DEFAULT_RESTAURANT_SETTINGS.serviceChargeTaxed),
    tipPresets: list("number", { default: () => [...DEFAULT_RESTAURANT_SETTINGS.tipPresets] }),
  }),
  // CG3 (W3-T3, D-524): Appointments' policies, staff levels and booking pages (core/appointments/appointment-settings.ts).
  appointments: block({
    enabled: bool(true),
    minNoticeHours: num({ min: APPOINTMENT_BOUNDS.minNoticeHours.min, max: APPOINTMENT_BOUNDS.minNoticeHours.max, default: DEFAULT_APPOINTMENT_SETTINGS.minNoticeHours }),
    maxAheadDays: num({ min: APPOINTMENT_BOUNDS.maxAheadDays.min, max: APPOINTMENT_BOUNDS.maxAheadDays.max, default: DEFAULT_APPOINTMENT_SETTINGS.maxAheadDays }),
    stepMinutes: num({ min: APPOINTMENT_BOUNDS.stepMinutes.min, max: APPOINTMENT_BOUNDS.stepMinutes.max, default: DEFAULT_APPOINTMENT_SETTINGS.stepMinutes }),
    freeCancelHours: num({ min: APPOINTMENT_BOUNDS.freeCancelHours.min, max: APPOINTMENT_BOUNDS.freeCancelHours.max, default: DEFAULT_APPOINTMENT_SETTINGS.freeCancelHours }),
    lateCancel: block({ action: str({ enum: LATE_ACTIONS, default: DEFAULT_APPOINTMENT_SETTINGS.lateCancel.action }), fee: num({ min: APPOINTMENT_BOUNDS.fee.min, max: APPOINTMENT_BOUNDS.fee.max, default: DEFAULT_APPOINTMENT_SETTINGS.lateCancel.fee }) }),
    noShow: block({ action: str({ enum: LATE_ACTIONS, default: DEFAULT_APPOINTMENT_SETTINGS.noShow.action }), fee: num({ min: APPOINTMENT_BOUNDS.fee.min, max: APPOINTMENT_BOUNDS.fee.max, default: DEFAULT_APPOINTMENT_SETTINGS.noShow.fee }) }),
    defaultDepositKind: str({ enum: DEFAULT_DEPOSIT_KINDS, default: DEFAULT_APPOINTMENT_SETTINGS.defaultDepositKind }),
    defaultDepositValue: num({ default: null }),
    noDepositForPackageHolders: bool(DEFAULT_APPOINTMENT_SETTINGS.noDepositForPackageHolders),
    unpaidDepositReleaseMinutes: num({ min: APPOINTMENT_BOUNDS.unpaidDepositReleaseMinutes.min, max: APPOINTMENT_BOUNDS.unpaidDepositReleaseMinutes.max, default: DEFAULT_APPOINTMENT_SETTINGS.unpaidDepositReleaseMinutes }),
    requestsEnabled: bool(DEFAULT_APPOINTMENT_SETTINGS.requestsEnabled),
    requestAnswerHours: num({ min: APPOINTMENT_BOUNDS.requestAnswerHours.min, max: APPOINTMENT_BOUNDS.requestAnswerHours.max, default: DEFAULT_APPOINTMENT_SETTINGS.requestAnswerHours }),
    waitlistEnabled: bool(DEFAULT_APPOINTMENT_SETTINGS.waitlistEnabled),
    waitlistHoldMinutes: num({ min: APPOINTMENT_BOUNDS.waitlistHoldMinutes.min, max: APPOINTMENT_BOUNDS.waitlistHoldMinutes.max, default: DEFAULT_APPOINTMENT_SETTINGS.waitlistHoldMinutes }),
    confirmation: block({ on: bool(DEFAULT_APPOINTMENT_SETTINGS.confirmation.on), channels: list("string", { enum: MESSAGE_CHANNELS, default: () => [...DEFAULT_APPOINTMENT_SETTINGS.confirmation.channels] }) }),
    reminder24: block({ on: bool(DEFAULT_APPOINTMENT_SETTINGS.reminder24.on), channels: list("string", { enum: MESSAGE_CHANNELS, default: () => [...DEFAULT_APPOINTMENT_SETTINGS.reminder24.channels] }) }),
    reminder2: block({ on: bool(DEFAULT_APPOINTMENT_SETTINGS.reminder2.on), channels: list("string", { enum: MESSAGE_CHANNELS, default: () => [...DEFAULT_APPOINTMENT_SETTINGS.reminder2.channels] }) }),
    moved: block({ on: bool(DEFAULT_APPOINTMENT_SETTINGS.moved.on), channels: list("string", { enum: MESSAGE_CHANNELS, default: () => [...DEFAULT_APPOINTMENT_SETTINGS.moved.channels] }) }),
    levels: blockList({ id: str({ required: true, trim: true, lowercase: true, maxlength: 24 }), name: str({ required: true, trim: true, maxlength: APPOINTMENT_BOUNDS.levels.name }) }),
    // BT T2 Clinic (D-755): doctors' profiles on Staff and skills (a clinic's type default).
    doctorProfiles: bool(DEFAULT_APPOINTMENT_SETTINGS.doctorProfiles),
  }),
} satisfies Record<SettingsSection, BlockSpec>;

// ── Defaults ─────────────────────────────────────────────────────────────────

function leafDefault(spec: LeafSpec): unknown {
  return typeof spec.default === "function" ? (spec.default as () => unknown)() : spec.default;
}

function blockDefaults(fields: Shape): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(fields)) {
    const value = specDefault(spec);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function specDefault(spec: Spec): unknown {
  switch (spec.kind) {
    case "leaf":
      return leafDefault(spec);
    case "list":
      return spec.default ? spec.default() : undefined;
    case "block":
      return blockDefaults(spec.fields);
    case "blockList":
      return spec.default().map((entry) => fillBlock(spec.fields, entry));
  }
}

/** A section as a brand-new business has it. */
export function sectionDefaults(section: SettingsSection): Record<string, unknown> {
  return blockDefaults(SETTINGS_SCHEMA[section].fields);
}

/** Every section as a brand-new business has it: what Mongoose's defaults gave a new settings document. */
export function settingsDefaults(): Record<SettingsSection, Record<string, unknown>> {
  return Object.fromEntries(SETTINGS_SECTIONS.map((section) => [section, sectionDefaults(section)])) as Record<
    SettingsSection,
    Record<string, unknown>
  >;
}

// ── Reading: stored data with the defaults filled in ─────────────────────────

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);

/** A stored block with its defaults under it: what a hydrated Mongoose sub-document read as. */
function fillBlock(fields: Shape, stored: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(fields)) {
    const value = stored[key];
    if (value === undefined) {
      const fallback = specDefault(spec);
      if (fallback !== undefined) out[key] = fallback;
      continue;
    }
    out[key] = fillValue(spec, value);
  }
  // A stored key the schema does not name stays, as a lean read returned it.
  for (const [key, value] of Object.entries(stored)) {
    if (!(key in fields) && value !== undefined) out[key] = value;
  }
  return out;
}

function fillValue(spec: Spec, value: unknown): unknown {
  switch (spec.kind) {
    case "leaf":
      return spec.type === "date" ? reviveDate(value) : value;
    case "list":
      return Array.isArray(value) ? [...value] : value;
    case "block":
      return isPlainRecord(value) ? fillBlock(spec.fields, value) : value;
    case "blockList":
      return Array.isArray(value) ? value.map((entry) => (isPlainRecord(entry) ? fillBlock(spec.fields, entry) : entry)) : value;
  }
}

/** JSON keeps a date as its ISO text; the readers get the `Date` Mongo gave them. */
function reviveDate(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed;
}

/** A stored section with its defaults filled in; a missing or broken one reads as its defaults. */
export function withDefaults(section: SettingsSection, stored: unknown): Record<string, unknown> {
  return fillBlock(SETTINGS_SCHEMA[section].fields, isPlainRecord(stored) ? stored : {});
}

// ── Writing: casting a value as Mongoose did ─────────────────────────────────

/** A value Mongoose would have refused to cast; `settingsPathProblems` reports it. */
export class SettingsCastError extends Error {
  constructor(
    readonly path: string,
    readonly type: string,
    readonly value: unknown,
  ) {
    const shown = typeof value === "string" ? `"${value}"` : JSON.stringify(value) ?? String(value);
    const kind = Array.isArray(value) ? "Array" : value === null ? "null" : typeof value;
    super(`Cast to ${type} failed for value ${shown} (type ${kind}) at path "${path.split(".").pop()}" for model "Settings"`);
    this.name = "CastError";
  }
}

const TRUE_VALUES = new Set<unknown>([true, "true", 1, "1", "yes"]);
const FALSE_VALUES = new Set<unknown>([false, "false", 0, "0", "no"]);

function castLeaf(spec: LeafSpec, value: unknown, path: string): unknown {
  if (value === null || value === undefined) return value;
  switch (spec.type) {
    case "string": {
      let text: string;
      if (typeof value === "string") text = value;
      else if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") text = String(value);
      else if (value instanceof Date) text = String(value);
      else throw new SettingsCastError(path, "string", value);
      if (spec.trim) text = text.trim();
      if (spec.lowercase) text = text.toLowerCase();
      return text;
    }
    case "number": {
      if (value === "") return null;
      const number = typeof value === "string" || typeof value === "boolean" ? Number(value) : value;
      if (typeof number !== "number" || Number.isNaN(number)) throw new SettingsCastError(path, "Number", value);
      return number;
    }
    case "boolean": {
      if (TRUE_VALUES.has(value)) return true;
      if (FALSE_VALUES.has(value)) return false;
      throw new SettingsCastError(path, "Boolean", value);
    }
    case "date": {
      const parsed =
        value instanceof Date
          ? value
          : typeof value === "number"
            ? new Date(value)
            : typeof value === "string"
              ? new Date(/^-?\d+$/.test(value) ? Number(value) : value)
              : null;
      if (!parsed || Number.isNaN(parsed.getTime())) throw new SettingsCastError(path, "date", value);
      return parsed;
    }
  }
}

function castBlock(fields: Shape, value: unknown, path: string): unknown {
  if (value === null || value === undefined) return value;
  if (!isPlainRecord(value)) throw new SettingsCastError(path, "Embedded", value);
  const out: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(fields)) {
    const given = value[key];
    if (given === undefined) {
      const fallback = specDefault(spec);
      if (fallback !== undefined) out[key] = fallback;
      continue;
    }
    out[key] = castSpec(spec, given, `${path}.${key}`);
  }
  return out;
}

function castSpec(spec: Spec, value: unknown, path: string): unknown {
  switch (spec.kind) {
    case "leaf":
      return castLeaf(spec, value, path);
    case "list": {
      if (value === null || value === undefined) return value;
      const items = Array.isArray(value) ? value : [value];
      return items.map((item, index) => castLeaf({ kind: "leaf", type: spec.of }, item, `${path}.${index}`));
    }
    case "block":
      return castBlock(spec.fields, value, path);
    case "blockList": {
      if (value === null || value === undefined) return value;
      const items = Array.isArray(value) ? value : [value];
      return items.map((item, index) => castBlock(spec.fields, item, `${path}.${index}`));
    }
  }
}

/** The schema of a dotted path (`"numbering.sale.prefix"`), or null when the schema does not know it. */
export function settingsSpecAt(path: string): Spec | null {
  const [section, ...rest] = path.split(".");
  let spec: Spec | undefined = (SETTINGS_SCHEMA as Record<string, BlockSpec>)[section ?? ""];
  for (const key of rest) {
    if (!spec || spec.kind !== "block") return null;
    spec = spec.fields[key];
  }
  return spec ?? null;
}

/**
 * A value for a dotted path, cast as Mongoose cast it on `doc.set(path, value)`.
 * `undefined` for a path the schema does not know: Mongoose dropped those.
 * Throws {@link SettingsCastError} for a value Mongoose refused.
 */
export function castSettingsPath(path: string, value: unknown): { known: boolean; value: unknown } {
  const spec = settingsSpecAt(path);
  if (!spec) return { known: false, value: undefined };
  return { known: true, value: castSpec(spec, value, path) };
}

// ── Checks: the schema's validators ──────────────────────────────────────────

function local(path: string): string {
  return path.split(".").slice(-1)[0] ?? path;
}

function shownValue(value: unknown): string {
  return value instanceof Date ? value.toString() : String(value);
}

function leafProblems(spec: LeafSpec, value: unknown, path: string, name: string, out: Record<string, string[]>) {
  const empty = value === null || value === undefined || (spec.type === "string" && value === "");
  if (spec.required && empty) {
    out[path] = [`Path \`${name}\` is required.`];
    return;
  }
  if (value === null || value === undefined) return;
  if (spec.enum && !spec.enum.includes(value as string | number)) {
    out[path] = [`\`${shownValue(value)}\` is not a valid enum value for path \`${name}\`.`];
    return;
  }
  if (typeof value === "number") {
    if (spec.min !== undefined && value < spec.min) {
      out[path] = [`Path \`${name}\` (${value}) is less than minimum allowed value (${spec.min}).`];
      return;
    }
    if (spec.max !== undefined && value > spec.max) {
      out[path] = [`Path \`${name}\` (${value}) is more than maximum allowed value (${spec.max}).`];
      return;
    }
  }
  if (typeof value === "string" && spec.maxlength !== undefined && value.length > spec.maxlength) {
    out[path] = [
      `Path \`${name}\` (\`${value}\`, length ${value.length}) is longer than the maximum allowed length (${spec.maxlength}).`,
    ];
  }
}

function specProblems(spec: Spec, value: unknown, path: string, name: string, out: Record<string, string[]>) {
  switch (spec.kind) {
    case "leaf":
      leafProblems(spec, value, path, name, out);
      return;
    case "list":
      if (!Array.isArray(value) || !spec.enum) return;
      value.forEach((item, index) => {
        leafProblems({ kind: "leaf", type: spec.of, enum: spec.enum }, item, `${path}.${index}`, `${name}.${index}`, out);
      });
      return;
    case "block":
      if (!isPlainRecord(value)) return;
      for (const [key, field] of Object.entries(spec.fields)) specProblems(field, value[key], `${path}.${key}`, key, out);
      return;
    case "blockList":
      if (!Array.isArray(value)) return;
      value.forEach((entry, index) => {
        if (!isPlainRecord(entry)) return;
        for (const [key, field] of Object.entries(spec.fields)) {
          specProblems(field, entry[key], `${path}.${index}.${key}`, key, out);
        }
      });
  }
}

/**
 * The schema's checks on a value written to `path` (already cast), keyed by
 * the dotted path of each problem with Mongoose's message; empty when it
 * passes. Only what was written is checked, where saving a Mongoose document
 * checked it whole: a value stored before a rule existed does not hold up
 * the save of another.
 */
export function settingsPathProblems(path: string, value: unknown): Record<string, string[]> {
  const spec = settingsSpecAt(path);
  const out: Record<string, string[]> = {};
  if (spec) specProblems(spec, value, path, local(path), out);
  return out;
}

/**
 * A plain copy that drops empty objects, as Mongoose's `toObject()` did
 * (`minimize`): the settings form was never sent an empty credential block.
 */
export function minimizeSettings<T>(value: T): T {
  if (Array.isArray(value)) return value.map((entry) => minimizeSettings(entry)) as T;
  if (!isPlainRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    const copy = minimizeSettings(entry);
    if (isPlainRecord(copy) && Object.keys(copy).length === 0) continue;
    if (copy !== undefined) out[key] = copy;
  }
  return out as T;
}
