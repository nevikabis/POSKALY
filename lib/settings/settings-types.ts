import type { AppointmentSettings } from "@/lib/appointments/appointment-settings";
/**
 * The shape of the business's settings: one row (lib/pg/schema/identity.ts
 * `settings`), grouped into sections, each a JSONB column. The defaults,
 * casting and validation that MongoDB's schema gave them are in
 * lib/settings/settings-schema.ts; the reads and writes in
 * lib/settings/settings-store.ts.
 *
 * To add a section (BRIEF seam): declare its interface here, add it to
 * `SettingsData` and to the schema (lib/settings/settings-schema.ts), give it
 * a JSONB column in the settings table (a migration), list its writable keys
 * in `lib/settings/section-registry.ts`, its credential paths (if any) in
 * `lib/settings/credential-fields.ts`, and the permission `settings.<section>`
 * in `config/permissions.config.ts`.
 *
 * Types only: safe to import anywhere.
 */

import type { ThemeMode } from "@/config/branding.config";
import type { TaxExemptPermissionMode, TaxRoundingMode } from "@/lib/tax/tax-constants";
import type { NumberingSettings } from "@/lib/settings/sections/numbering";
import type { ReceiptSettings } from "@/lib/settings/sections/receipt";
import type { TenderSettings } from "@/lib/settings/sections/tenders";
import type { PosSettings } from "@/lib/settings/sections/pos";
import type { InventorySettings } from "@/lib/settings/sections/inventory";
import type { AccountingSettings } from "@/lib/settings/sections/accounting";
import type { NotificationSettings } from "@/lib/settings/sections/notifications";
import type { LoyaltySettings } from "@/lib/settings/sections/loyalty";
import type { GiftCardSettings } from "@/lib/settings/sections/gift-cards";
import type { QuotationSettings } from "@/lib/settings/sections/quotations";
import type { HrSettings } from "@/lib/settings/sections/hr";
import type { MarketingSettings } from "@/lib/settings/sections/marketing";
import type { RestaurantSettings } from "@/lib/settings/sections/restaurant";

/** The one settings row's `key`; the unique key and a CHECK allow no other. */
export const SETTINGS_SINGLETON_KEY = "singleton";

// ============================================
// General
// ============================================

/** The first day of the financial year, as a month (1–12) and a day of it. */
export interface IFiscalYearStart {
  month: number;
  day: number;
}

export interface IGeneralSettings {
  /** The business's name: the one thing every screen, receipt and email prints. */
  storeName: string;
  storeDescription?: string;
  storeEmail: string;
  storePhone?: string;
  storeAddress?: string;
  logoUrl?: string;
  darkModeLogoUrl?: string;
  faviconUrl?: string;
  /** The sanitized SVG of each picture above when it was uploaded as one (lib/storage/vector-url.ts); the picture stays a PNG. */
  logoVectorUrl?: string;
  darkModeLogoVectorUrl?: string;
  faviconVectorUrl?: string;
  /** The sign-in page's slides: picture addresses, shown in this order. */
  loginSlides?: string[];
  /** How long each sign-in slide stays, in seconds (2–60). */
  loginSlideSeconds?: number;
  /** How the next sign-in slide comes in. */
  loginSlideTransition?: "slide" | "fade";
  defaultLanguage: string;
  defaultCurrency: string;
  supportedLanguages: string[];
  /** IANA zone every date on a report and a receipt is rendered in. */
  timezone: string;
  fiscalYearStart: IFiscalYearStart;
  /** Whether catalogue prices are entered and shown with tax included. */
  pricesIncludeTax: boolean;
}

// ============================================
// Appearance
// ============================================

/** A colour preset saved from the Branding tab's colour picker. */
interface ICustomColorPreset {
  id: string;
  name: string;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
}

export interface IAppearanceSettings {
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  /** Loading placeholders. Empty keeps a neutral grey. */
  skeletonColor?: string;
  /** Charts' fourth to sixth series, after the three brand colours. Empty keeps the default. */
  chartColor4?: string;
  chartColor5?: string;
  chartColor6?: string;
  /**
   * The branding editor's other colours (lib/branding/look.ts); empty is "the app's". The accent the back office and the web
   * till wear instead of `primaryColor`, its dark twin, the brand colour's dark twin (customer pages), and the header colour.
   */
  actionColor?: string;
  actionColorDark?: string;
  brandColorDark?: string;
  headerColor?: string;
  /** The default light/dark every viewer starts on; never the OS preference. */
  theme: ThemeMode;
  presetColor: "default" | "cyan" | "purple" | "blue" | "orange" | "red";
  customPresets?: ICustomColorPreset[];
}

// ============================================
// Email / SMS
// ============================================

interface ISMTPSettings {
  host?: string;
  port: number;
  user?: string;
  password?: string;
  secure: boolean;
}

export interface IEmailSettings {
  enabled: boolean;
  smtp: ISMTPSettings;
  fromEmail?: string;
  fromName?: string;
  replyTo?: string;
  logRetentionDays?: 7 | 30 | 90;
}

/** Which service texts go through. Absent on settings saved before there was a choice: Twilio. */
export const SMS_PROVIDERS = ["twilio", "http"] as const;
export type SmsProviderId = (typeof SMS_PROVIDERS)[number];

/**
 * G8: any SMS service with an HTTP API — the local gateway a business already
 * pays for, wherever it is. The URL and body are templates: `{{to}}` (E.164),
 * `{{to_digits}}` (no plus), `{{from}}` and `{{body}}` are filled in per text.
 */
export interface ISmsHttpGateway {
  /** https only; for GET the placeholders go in the query string. */
  url?: string;
  method?: "POST" | "GET";
  /** How a POST body is sent. */
  encoding?: "json" | "form";
  /** e.g. "Authorization" or "X-API-Key"; its value is a credential. */
  authHeaderName?: string;
  authHeaderValue?: string;
  /** JSON (with placeholders inside strings) or `a=b&c=d`. */
  bodyTemplate?: string;
  /** The sender the gateway expects: a number or a sender ID. */
  from?: string;
  /** Dot path to the message id in a JSON answer, e.g. "data.id". */
  messageIdPath?: string;
}

export interface ISmsSettings {
  /** Master switch. `.env` credentials alone never send a text. */
  enabled: boolean;
  provider?: SmsProviderId;
  http?: ISmsHttpGateway;
  /**
   * G8: at most this many sign-in and recovery codes are texted a day, so a
   * flood of requests cannot run up the bill. 0 turns codes by text off.
   */
  authDailyCap?: number;
  twilio: {
    accountSid?: string;
    authToken?: string;
    /** Preferred sender — Twilio then picks a number from the service. */
    messagingServiceSid?: string;
    /** A Twilio number (E.164) or an alphanumeric sender ID. */
    fromNumber?: string;
  };
  /** ISO-2 country for numbers typed without a country code. */
  defaultCountry?: string;
  /** Append the relevant page link — useful, but often a second segment. */
  includeLinks: boolean;
  logRetentionDays?: 7 | 30 | 90;
  /**
   * N1: when a test text last went out through the current sender, and that
   * sender's fingerprint. Written by the test route only, never by the form;
   * no text but the test goes out without it (lib/sms/sms-verification.ts).
   */
  verifiedAt?: Date;
  verificationFingerprint?: string;
}

// ============================================
// Maintenance
// ============================================

export interface IMaintenanceSettings {
  enabled: boolean;
  title?: string;
  message?: string;
  backgroundImageUrl?: string;
  countdownEnabled?: boolean;
  countdownEndsAt?: string;
  allowedIPs?: string[];
}

// ============================================
// Security
// ============================================

export const RATE_LIMIT_PRESETS = ["default", "lenient", "moderate", "strict"] as const;

type RateLimitPresetSetting = (typeof RATE_LIMIT_PRESETS)[number];

export interface IRateLimitingSettings {
  enabled: boolean;
  ipPreset: RateLimitPresetSetting;
  userPreset: RateLimitPresetSetting;
  authPreset: RateLimitPresetSetting;
}

export interface ISecuritySettings {
  /** The email test's proof that the current SMTP configuration delivers. */
  smtpVerifiedAt?: Date;
  smtpVerificationFingerprint?: string;

  /** Two-factor sign-in offered to accounts (opt-in, never forced). */
  twoFactorEnabled: boolean;

  // Session security
  sessionMaxAgeDays: number;
  maxLoginAttempts: number;
  lockoutDurationMinutes: number;

  rateLimiting?: IRateLimitingSettings;

  // Password policy
  minPasswordLength: number;
  requireUppercase: boolean;
  requireLowercase: boolean;
  requireNumbers: boolean;
  requireSpecialChars: boolean;

  /**
   * G8: "Forgot password?" also offers a code by text, to a number the
   * account holder verified. Needs SMS set up and tested.
   */
  passwordResetBySms?: boolean;
  /** G8: ISO-2 countries a recovery code may be texted to; empty is the business's own country only. */
  smsRecoveryCountries?: string[];
}

// ============================================
// Storage
// ============================================

interface IStorageCredentialsBase {
  bucketName?: string;
  /**
   * A second bucket, with no public access, for the files only the business
   * may open — expense receipts, exports. Same account and keys as
   * `bucketName`. Unset, they share the public bucket.
   */
  privateBucketName?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  publicUrl?: string;
}

/** Cloudflare R2: one region ("auto"); the endpoint derives from `accountId`. */
export interface IR2StorageCredentials extends IStorageCredentialsBase {
  accountId?: string;
}

/** Amazon S3 proper. No endpoint — the SDK builds it from the region. */
export interface IS3StorageCredentials extends IStorageCredentialsBase {
  region?: string;
}

/** Self-hosted MinIO: the endpoint can be any host, so it is typed in full. */
export interface IMinioStorageCredentials extends IStorageCredentialsBase {
  endpoint?: string;
  region?: string;
}

/** DigitalOcean Spaces: the region slug IS the endpoint (`<region>.digitaloceanspaces.com`). */
export interface IDigitalOceanStorageCredentials extends IStorageCredentialsBase {
  region?: string;
}

export interface IStorageSettings {
  provider: "cloudflare_r2" | "s3" | "minio" | "digitalocean";
  /**
   * One credential block per provider, so configuring one never overwrites
   * another's keys: a provider can be tested (or migrated away from) without
   * retyping the one that is live.
   */
  r2: IR2StorageCredentials;
  s3: IS3StorageCredentials;
  minio: IMinioStorageCredentials;
  digitalocean: IDigitalOceanStorageCredentials;
  maxFileSizeMB: number;
  /** Per-media-type limits; the server picks the type's own when present. */
  maxImageSizeMB?: number;
  maxVideoSizeMB?: number;
  allowedMimeTypes: string[];
  pathPrefix?: string;
}

// ============================================
// Tax (M1)
// ============================================

/**
 * The business's tax defaults. Whether catalogue prices include tax is
 * `general.pricesIncludeTax` (set by the install wizard); the Tax tab shows
 * and saves it beside these. A branch's own default group is M2's, read
 * through `branchDefaultTaxGroupId` (lib/tax/tax-data.ts).
 */
export interface ITaxSettings {
  /** The group a product falls back to when nothing on its path sets one. Unset: tax-free. */
  defaultTaxGroupId?: string | null;
  rounding: TaxRoundingMode;
  /** The reasons a cashier picks from when selling tax-free. */
  exemptReasons: string[];
  /** G1: what the business's tax number is called ("VAT No.", "GSTIN", "ABN"); empty prints "Tax ID". */
  registrationLabel?: string;
  /** G1: the business's tax registration number; empty prints none. */
  registrationNumber?: string;
  /** G6: who may sell tax-free on request: whoever may discount (default), or only `pos.tax_exempt`. */
  exemptPermission?: TaxExemptPermissionMode;
  /** G6: only the listed reasons are taken (when the list has any). */
  exemptReasonsOnly?: boolean;
}

// ============================================
// Numbering, receipt, tenders, POS, inventory, loyalty, gift cards,
// accounting, notifications
// ============================================
//
// The shapes, defaults, validators and readers live in lib/settings/sections/*,
// which the settings tabs, the API and the till share. Numbers carry no
// min/max in the schema: the API refuses a bad new value and every reader
// falls back to the default on one already stored.

export type INumberingSettings = NumberingSettings;
export type IReceiptSettings = ReceiptSettings;
/** The store credit expiry is unset until Settings → Payments saves it (G16; storeCreditExpiryDaysOf). */
export type ITenderSettings = Omit<TenderSettings, "storeCreditExpiryDays"> & { storeCreditExpiryDays?: number };
/** Quick keys are product ids, in the till's order. */
export type IPOSSettings = PosSettings;
export type IInventorySettings = InventorySettings;
/** `storeCreditExpiryDays`: legacy, Settings → Payments' since G16. */
export type ILoyaltySettings = LoyaltySettings & { storeCreditExpiryDays?: number };
export type IGiftCardSettings = GiftCardSettings;
export type IAccountingSettings = AccountingSettings;
export type INotificationSettings = NotificationSettings;
export type IQuotationSettings = QuotationSettings;
export type IHrSettings = HrSettings;
export type IMarketingSettings = MarketingSettings;
export type IRestaurantSettings = RestaurantSettings;

// ============================================
// The row
// ============================================

/** The business's settings as every reader gets them: each section, its defaults filled in. */
export interface SettingsData {
  _id: string;
  /** Always `SETTINGS_SINGLETON_KEY`. */
  key?: string;

  general: IGeneralSettings;
  appearance: IAppearanceSettings;
  email: IEmailSettings;
  sms: ISmsSettings;
  maintenance: IMaintenanceSettings;
  security: ISecuritySettings;
  storage: IStorageSettings;
  tax: ITaxSettings;
  numbering: INumberingSettings;
  receipt: IReceiptSettings;
  tenders: ITenderSettings;
  pos: IPOSSettings;
  inventory: IInventorySettings;
  loyalty: ILoyaltySettings;
  giftCards: IGiftCardSettings;
  accounting: IAccountingSettings;
  notifications: INotificationSettings;
  /** Settings → Quotations: the switch, the days, the terms, the prices a sale takes (docs/QUOTATION_PLAN.md P15). */
  quotations: IQuotationSettings;
  /** HRM: the HR switch and its rules (docs/HRM_PLAN.md §4.15). */
  hr: IHrSettings;
  /** CRM: the offer limits, the history kept, the Coupons switch (docs/CRM_PLAN.md §4.9). */
  marketing: IMarketingSettings;
  /** BT port wave 8: Settings → Restaurant. */
  restaurant: IRestaurantSettings;
  /** BT port wave 5: Appointments → Policies and reminders, staff levels (written with `appointments.settings`). */
  appointments: AppointmentSettings;

  /** Set once by the install wizard; its presence hard-locks /install. */
  installedAt?: Date;
  /** BT port wave 0: the shop's locked business type (lib/business-type/catalogue.ts); null before /install. */
  businessType?: string | null;
  /**
   * Short-lived lease held while a wizard run is creating the owner. The
   * lock itself is `installedAt`/an existing owner; this only stops two
   * concurrent runs from both getting through the check.
   */
  installClaimedAt?: Date | null;
  /**
   * How many times the settings API has saved each section. A save is
   * written only while the sections it writes still hold the count it read,
   * so of two saves of one section racing, the second is refused (409)
   * rather than silently undoing the first. Absent until a section's first
   * save. Machinery: never served, never in the PUT allow-list.
   */
  sectionRevisions?: Partial<Record<string, number>>;

  createdAt?: Date;
  updatedAt: Date;
  updatedBy?: string;
}

/** The settings' older name, kept so imports read the same. */
export type ISettingsData = SettingsData;

/** The sections, in the order the row holds them: one JSONB column each. */
export const SETTINGS_SECTIONS = [
  "general",
  "appearance",
  "email",
  "sms",
  "maintenance",
  "security",
  "storage",
  "tax",
  "numbering",
  "receipt",
  "tenders",
  "pos",
  "inventory",
  "loyalty",
  "giftCards",
  "accounting",
  "notifications",
  "quotations",
  "hr",
  "marketing",
  "restaurant",
  "appointments",
] as const satisfies ReadonlyArray<keyof SettingsData>;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
