import type { CredentialEnvSources } from "@/lib/settings/credentials";
import type { CredentialMetaMap } from "@/lib/settings/credential-fields";
import type { InventorySettings } from "@/lib/settings/sections/inventory";
import type { LoyaltySettings } from "@/lib/settings/sections/loyalty";
import type { GiftCardSettings } from "@/lib/settings/sections/gift-cards";
import type { QuotationSettings } from "@/lib/settings/sections/quotations";
import type { HrSettings } from "@/lib/settings/sections/hr";
import type { RestaurantSettings } from "@/lib/settings/sections/restaurant";
import type { MarketingSettings } from "@/lib/settings/sections/marketing";
import type { AccountingSettings } from "@/lib/settings/sections/accounting";
import type { BooksSettingsLocks } from "@/lib/settings/sections/general";
import type { NotificationSettings } from "@/lib/settings/sections/notifications";
import type { NumberingSettings } from "@/lib/settings/sections/numbering";
import type { PosSettings } from "@/lib/settings/sections/pos";
import type { ReceiptSettings } from "@/lib/settings/sections/receipt";
import type { TenderSettings } from "@/lib/settings/sections/tenders";

/** A colour preset saved from the Branding tab's colour picker. */
export interface CustomColorPreset {
  id: string;
  name: string;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
}

/**
 * One storage provider's credentials. The union of every provider's fields —
 * each backend uses the subset it needs (R2 has no region, S3 no endpoint).
 * Secrets never reach the browser; they arrive as masked hints in `_meta`.
 */
interface StorageProviderCredentials {
  accountId?: string;
  endpoint?: string;
  region?: string;
  bucketName?: string;
  privateBucketName?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  publicUrl?: string;
}

/**
 * The settings document as the settings pages hold it: what
 * `GET /api/settings` answers (`sanitizeSettings`), so every credential is a
 * `_meta.credentials` flag and never a value. Mirrors models/settings.model.ts
 * section for section.
 */
export interface Settings {
  general: {
    storeName: string;
    storeDescription?: string;
    storeEmail: string;
    storePhone?: string;
    storeAddress?: string;
    logoUrl?: string;
    darkModeLogoUrl?: string;
    faviconUrl?: string;
    logoVectorUrl?: string;
    darkModeLogoVectorUrl?: string;
    faviconVectorUrl?: string;
    loginSlides?: string[];
    loginSlideSeconds?: number;
    loginSlideTransition?: "slide" | "fade";
    defaultLanguage: string;
    defaultCurrency: string;
    supportedLanguages: string[];
    timezone?: string;
    fiscalYearStart?: { month?: number; day?: number };
    pricesIncludeTax?: boolean;
  };
  appearance: {
    primaryColor: string;
    secondaryColor: string;
    accentColor: string;
    /** Loading placeholders; empty keeps a neutral grey. */
    skeletonColor?: string;
    /** Charts' fourth to sixth series; empty keeps the default. */
    chartColor4?: string;
    chartColor5?: string;
    chartColor6?: string;
    /** The branding editor's other colours (lib/branding/look.ts); empty is "the app's". */
    actionColor?: string;
    actionColorDark?: string;
    brandColorDark?: string;
    headerColor?: string;
    theme: "light" | "dark";
    presetColor: "default" | "cyan" | "purple" | "blue" | "orange" | "red";
    customPresets?: CustomColorPreset[];
  };
  email: {
    enabled: boolean;
    smtp: {
      host?: string;
      port: number;
      user?: string;
      /** A typed value, `null` for a removal waiting for the save; the stored one never comes back. */
      password?: string | null;
      secure: boolean;
    };
    fromEmail?: string;
    fromName?: string;
    replyTo?: string;
    logRetentionDays?: 7 | 30 | 90;
  };
  sms: {
    enabled: boolean;
    /** G8: Twilio, or any provider through its HTTP API. Absent is Twilio. */
    provider?: "twilio" | "http";
    http?: {
      url?: string;
      method?: "POST" | "GET";
      encoding?: "json" | "form";
      authHeaderName?: string;
      /** A credential: never sent to the browser; presence is in `_meta.credentials`. */
      authHeaderValue?: string | null;
      bodyTemplate?: string;
      from?: string;
      messageIdPath?: string;
    };
    /** G8: sign-in and recovery codes texted a day, at most. */
    authDailyCap?: number;
    twilio?: {
      // The SID and token are never sent to the browser — presence is read
      // from `_meta.credentials`. The keys exist so an admin can type one.
      accountSid?: string | null;
      authToken?: string | null;
      messagingServiceSid?: string;
      fromNumber?: string;
    };
    /** ISO-2. */
    defaultCountry?: string;
    includeLinks?: boolean;
    logRetentionDays?: 7 | 30 | 90;
  };
  maintenance: {
    enabled: boolean;
    title?: string;
    message?: string;
    backgroundImageUrl?: string;
    countdownEnabled?: boolean;
    countdownEndsAt?: string;
    allowedIPs?: string[];
  };
  security: {
    twoFactorEnabled?: boolean;
    sessionMaxAgeDays?: number;
    maxLoginAttempts?: number;
    lockoutDurationMinutes?: number;
    rateLimiting?: {
      enabled?: boolean;
      ipPreset?: string;
      userPreset?: string;
      authPreset?: string;
    };
    minPasswordLength?: number;
    requireUppercase?: boolean;
    requireLowercase?: boolean;
    requireNumbers?: boolean;
    requireSpecialChars?: boolean;
    /** G8: "Forgot password?" also offers a code by text to a verified number. */
    passwordResetBySms?: boolean;
    /** G8: ISO-2 countries a recovery code may be texted to; empty is the business's own country. */
    smsRecoveryCountries?: string[];
    /** When the saved SMTP settings last passed a test; absent when never, or since a change. */
    smtpVerifiedAt?: string;
  };
  storage: {
    provider: "cloudflare_r2" | "s3" | "minio" | "digitalocean";
    r2?: StorageProviderCredentials;
    s3?: StorageProviderCredentials;
    minio?: StorageProviderCredentials;
    digitalocean?: StorageProviderCredentials;
    maxFileSizeMB?: number;
    maxImageSizeMB?: number;
    maxVideoSizeMB?: number;
    allowedMimeTypes?: string[];
    pathPrefix?: string;
  };
  /** M2's selling sections; their readers (lib/settings/sections/*) fill any gap. */
  numbering?: Partial<NumberingSettings>;
  receipt?: Partial<ReceiptSettings>;
  tenders?: Partial<TenderSettings>;
  pos?: Partial<PosSettings>;
  /** Settings → Restaurant (docs/port-v1.1/PLAN.md D10); normalizeRestaurantSettings fills any gap. */
  restaurant?: Partial<RestaurantSettings>;
  /** I1: the stock ledger's policies; normalizeInventorySettings fills any gap. */
  inventory?: Partial<InventorySettings>;
  /** L1: the loyalty programme (and store credit's expiry on returns); normalizeLoyaltySettings fills any gap. */
  loyalty?: Partial<LoyaltySettings>;
  /** L1: gift cards; normalizeGiftCardSettings fills any gap. */
  giftCards?: Partial<GiftCardSettings>;
  /** docs/QUOTATION_PLAN.md P15: Settings → Quotations; normalizeQuotationSettings fills any gap. */
  quotations?: Partial<QuotationSettings>;
  /** CRM §4.9: Settings → Marketing. */
  marketing?: Partial<MarketingSettings>;
  /** G1: the accounts a branch's cash and the bank post to; normalizeAccountingSettings fills any gap. */
  accounting?: Partial<AccountingSettings>;
  /** N1: which events reach whom, on which channels; normalizeNotificationSettings fills any gap. */
  notifications?: Partial<NotificationSettings>;
  /** HRM: the HR switch and its rules; normalizeHrSettings fills any gap. */
  hr?: Partial<HrSettings>;
  /**
   * Settings → Tax (M1). Whether prices include tax is `general.pricesIncludeTax`;
   * rates and groups live in their own collections (/api/tax/*).
   */
  tax?: {
    /** The group a product falls back to when nothing on its path sets one; null is tax-free. */
    defaultTaxGroupId?: string | null;
    /** `document` (default) rounds the document's tax once; `line` rounds each line's. */
    rounding?: "document" | "line";
    /** The reasons a cashier picks from when selling tax-free (at most 20, each up to 100 characters). */
    exemptReasons?: string[];
    /** G1: what the business's tax number is called, and the number; empty prints none. */
    registrationLabel?: string;
    registrationNumber?: string;
    /** G6: who may sell tax-free on request, and whether only the listed reasons are taken. */
    exemptPermission?: "discount" | "own";
    exemptReasonsOnly?: boolean;
  };
  _meta?: {
    /**
     * Masked preview + presence flag for every credential, keyed by settings
     * dot-path (e.g. "email.smtp.password"). The raw values are stripped
     * server-side, so these fields always read as empty in the form.
     */
    credentials?: CredentialMetaMap;
    demoMode?: {
      enabled?: boolean;
      message?: string;
    };
    envSources?: CredentialEnvSources;
    /** Per-section fingerprints handed back on save; a moved section is a 409. */
    sectionVersions?: Record<string, string>;
    /** N1: SMS on, a sender, and a test sent through exactly that sender. */
    smsReady?: boolean;
    /** The currency and time zone the books have fixed (General shows them locked). */
    booksLocks?: BooksSettingsLocks;
  };
}
