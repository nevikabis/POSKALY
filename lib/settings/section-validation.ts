import { isSupportedCountry, type CountryCode } from "libphonenumber-js";
import { ValidationError } from "@/lib/api/errors";
import {
  MAX_LOCKOUT_MINUTES,
  MAX_LOGIN_ATTEMPTS,
  MAX_SESSION_MAX_AGE_DAYS,
  MIN_LOCKOUT_MINUTES,
  MIN_LOGIN_ATTEMPTS,
  MIN_SESSION_MAX_AGE_DAYS,
} from "@/lib/security-limits";
import {
  MAX_ALLOWED_PASSWORD_LENGTH,
  MIN_ALLOWED_PASSWORD_LENGTH,
} from "@/lib/auth/password-policy";
import { MAX_UPLOAD_SIZE_MB, isSupportedUploadMimeType } from "@/lib/storage/types";
import { isPlainObject } from "@/lib/utils";
import type { SettingsSectionKey } from "@/lib/settings/section-registry";
import { validateSmsSettings } from "@/lib/sms/sms-settings";
import { validateTaxSettings } from "@/lib/tax/tax-settings";
import { isThemeMode } from "@/config/branding.config";
import { ACCENT_REFUSED_MESSAGE, BRAND_REFUSED_MESSAGE, accentRefused, brandRefused } from "@/lib/branding/look-contrast";
import { parseColour } from "@/lib/branding/look";
import { inventoryProblems } from "@/lib/settings/sections/inventory";
import { notificationProblems } from "@/lib/settings/sections/notifications";
import { accountingProblems } from "@/lib/settings/sections/accounting";
import { generalProblems, type GeneralValidationContext } from "@/lib/settings/sections/general";
import { giftCardProblems } from "@/lib/settings/sections/gift-cards";
import { hrProblems } from "@/lib/settings/sections/hr";
import { loyaltyProblems } from "@/lib/settings/sections/loyalty";
import { marketingProblems } from "@/lib/settings/sections/marketing";
import { appointmentSettingsProblems } from "@/lib/appointments/appointment-settings";
import { numberingProblems } from "@/lib/settings/sections/numbering";
import { posProblems } from "@/lib/settings/sections/pos";
import { quotationProblems } from "@/lib/settings/sections/quotations";
import { receiptProblems } from "@/lib/settings/sections/receipt";
import { restaurantProblems } from "@/lib/settings/sections/restaurant";
import type { SectionProblems } from "@/lib/settings/sections/shared";
import { tenderProblems } from "@/lib/settings/sections/tenders";
import { RATE_LIMIT_PRESETS } from "@/lib/settings/settings-types";

/**
 * The checks a settings save runs on each section it writes, after the
 * registry's allow-list (lib/settings/section-registry.ts) and before the
 * credential markers. A section whose values need checking beyond the
 * settings schema (lib/settings/settings-schema.ts) gets its validator here. Each takes the allow-listed
 * payload and may normalise it in place; a problem throws a ValidationError.
 */

function requireBooleanKeys(data: Record<string, unknown>, keys: readonly string[]) {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(data, key) && typeof data[key] !== "boolean") {
      throw new ValidationError(`${key} must be true or false`);
    }
  }
}

function requireIntegerInRange(
  data: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
) {
  if (!Object.prototype.hasOwnProperty.call(data, key)) return;
  const value = data[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new ValidationError(`${key} must be a whole number between ${min} and ${max}`);
  }
}

// ---------------------------------------------------------------------------
// Per-section validators. Each takes the allow-listed payload and may
// normalise it in place.
// ---------------------------------------------------------------------------

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const COLOR_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

function validateAppearanceSettings(data: Record<string, unknown>, context: GeneralValidationContext = {}) {
  for (const key of ["primaryColor", "secondaryColor", "accentColor"]) {
    if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
    const value = data[key];
    if (typeof value !== "string" || !COLOR_PATTERN.test(value.trim())) {
      throw new ValidationError(`${key} must be a hex colour`);
    }
    data[key] = value.trim();
  }
  // The brand colour is the email button's fill, so white words must read on it (lib/branding/look-contrast.ts). One a 1.0
  // business already holds saves as it is; only a changed one is held to the rule.
  if (typeof data.primaryColor === "string") {
    const next = parseColour(data.primaryColor);
    const stored = parseColour(context.currentPrimaryColor);
    const kept = next.kind === "colour" && stored.kind === "colour" && stored.digits === next.digits;
    if (next.kind === "colour" && !kept && brandRefused(next.digits)) throw new ValidationError(`primaryColor: ${BRAND_REFUSED_MESSAGE}`);
  }
  // A colour the business may leave empty: loading placeholders, and the charts' series after the brand's three.
  for (const key of ["skeletonColor", "chartColor4", "chartColor5", "chartColor6"]) {
    if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
    const value = data[key];
    if (value !== "" && (typeof value !== "string" || !COLOR_PATTERN.test(value.trim()))) {
      throw new ValidationError(`${key} must be a hex colour or empty`);
    }
    data[key] = typeof value === "string" ? value.trim() : value;
  }
  // The branding editor's other colours (lib/branding/look.ts). All new, so none can hold an old value the rules would
  // refuse: the accent must be readable under white or dark words, the brand colour's dark twin under white ones.
  for (const [key, rule] of [
    ["actionColor", "accent"],
    ["actionColorDark", "accent"],
    ["brandColorDark", "brand"],
    ["headerColor", null],
  ] as const) {
    if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
    const value = data[key];
    if (value === "") continue;
    const parsed = typeof value === "string" ? parseColour(value) : null;
    if (parsed?.kind !== "colour") throw new ValidationError(`${key} must be a hex colour or empty`);
    if (rule === "accent" && accentRefused(parsed.digits)) throw new ValidationError(`${key}: ${ACCENT_REFUSED_MESSAGE}`);
    if (rule === "brand" && brandRefused(parsed.digits)) throw new ValidationError(`${key}: ${BRAND_REFUSED_MESSAGE}`);
    data[key] = `#${parsed.digits.toLowerCase()}`;
  }
  if (Object.prototype.hasOwnProperty.call(data, "theme") && !isThemeMode(data.theme)) {
    throw new ValidationError('theme must be "light" or "dark"');
  }
}

function validateSecuritySettings(data: Record<string, unknown>) {
  requireIntegerInRange(data, "sessionMaxAgeDays", MIN_SESSION_MAX_AGE_DAYS, MAX_SESSION_MAX_AGE_DAYS);
  requireIntegerInRange(data, "maxLoginAttempts", MIN_LOGIN_ATTEMPTS, MAX_LOGIN_ATTEMPTS);
  requireIntegerInRange(data, "lockoutDurationMinutes", MIN_LOCKOUT_MINUTES, MAX_LOCKOUT_MINUTES);
  requireIntegerInRange(data, "minPasswordLength", MIN_ALLOWED_PASSWORD_LENGTH, MAX_ALLOWED_PASSWORD_LENGTH);
  requireBooleanKeys(data, [
    "twoFactorEnabled",
    "requireUppercase",
    "requireLowercase",
    "requireNumbers",
    "requireSpecialChars",
    "passwordResetBySms",
  ]);
  // G8: where a recovery code may be texted. ISO-2 codes the phone parser knows.
  if (data.smsRecoveryCountries !== undefined) {
    if (!Array.isArray(data.smsRecoveryCountries) || data.smsRecoveryCountries.length > 250) {
      throw new ValidationError("The countries for recovery codes must be a list");
    }
    const codes = data.smsRecoveryCountries.map((code) => (typeof code === "string" ? code.trim().toUpperCase() : ""));
    const unknown = codes.find((code) => !/^[A-Z]{2}$/.test(code) || !isSupportedCountry(code as CountryCode));
    if (unknown !== undefined) throw new ValidationError(`"${unknown}" is not a country code the phone check knows`);
    data.smsRecoveryCountries = [...new Set(codes)];
  }

  if (!Object.prototype.hasOwnProperty.call(data, "rateLimiting")) return;
  if (!isPlainObject(data.rateLimiting)) {
    throw new ValidationError("Rate limiting settings are invalid");
  }

  const rateLimiting = data.rateLimiting;
  if (
    Object.prototype.hasOwnProperty.call(rateLimiting, "enabled") &&
    typeof rateLimiting.enabled !== "boolean"
  ) {
    throw new ValidationError("Rate limiting must be switched on or off");
  }

  const allowedPresets = new Set<string>(RATE_LIMIT_PRESETS);
  for (const [key, value] of Object.entries(rateLimiting)) {
    if (key === "enabled") continue;
    if (!["ipPreset", "userPreset", "authPreset"].includes(key)) {
      throw new ValidationError(`Invalid rate limiting setting: ${key}`);
    }
    if (typeof value !== "string" || !allowedPresets.has(value)) {
      throw new ValidationError(`${key} must be one of: ${RATE_LIMIT_PRESETS.join(", ")}`);
    }
  }
}

function validateEmailSettings(data: Record<string, unknown>) {
  const enabled = data.enabled === true;
  const smtp = isPlainObject(data.smtp) ? data.smtp : {};
  const host = typeof smtp.host === "string" ? smtp.host.trim() : "";
  const user = typeof smtp.user === "string" ? smtp.user.trim() : "";
  const password = typeof smtp.password === "string" ? smtp.password : undefined;
  const port = Number(smtp.port);
  const fromEmail = typeof data.fromEmail === "string" ? data.fromEmail.trim() : "";

  if (enabled && !host) throw new ValidationError("SMTP host is required");
  if (host && (!/^[a-z0-9.-]+$/i.test(host) || host.includes(".."))) {
    throw new ValidationError("SMTP host is invalid");
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ValidationError("SMTP port must be between 1 and 65535");
  }
  if (enabled && !user) throw new ValidationError("SMTP username is required");
  if (user && (/\s/.test(user) || user.length > 320)) {
    throw new ValidationError("SMTP username is invalid");
  }
  if (fromEmail && !EMAIL_PATTERN.test(fromEmail)) {
    throw new ValidationError("From email must be a valid email address");
  }
  if (password !== undefined && password.length > 0 && password.trim().length === 0) {
    throw new ValidationError("SMTP password cannot contain only spaces");
  }
  if (
    Object.prototype.hasOwnProperty.call(data, "logRetentionDays") &&
    ![7, 30, 90].includes(Number(data.logRetentionDays))
  ) {
    throw new ValidationError("Log retention must be 7, 30 or 90 days");
  }

  smtp.host = host;
  smtp.user = user;
  smtp.port = port;
  // Retained in storage for backwards compatibility; runtime TLS is port-derived.
  smtp.secure = port === 465;
  data.smtp = smtp;
  if (fromEmail) data.fromEmail = fromEmail;
}

function validateMaintenanceSettings(data: Record<string, unknown>) {
  requireBooleanKeys(data, ["enabled", "countdownEnabled"]);
  for (const key of ["title", "message", "backgroundImageUrl", "countdownEndsAt"]) {
    if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
    const value = data[key];
    if (value !== undefined && value !== null && typeof value !== "string") {
      throw new ValidationError(`${key} must be text`);
    }
    if (typeof value === "string" && value.length > 2000) {
      throw new ValidationError(`${key} is too long`);
    }
  }
  if (
    typeof data.countdownEndsAt === "string" &&
    data.countdownEndsAt &&
    !Number.isFinite(new Date(data.countdownEndsAt).getTime())
  ) {
    throw new ValidationError("countdownEndsAt must be a date");
  }
  if (Object.prototype.hasOwnProperty.call(data, "allowedIPs")) {
    if (!Array.isArray(data.allowedIPs) || data.allowedIPs.some((ip) => typeof ip !== "string")) {
      throw new ValidationError("allowedIPs must be a list of addresses");
    }
    data.allowedIPs = [...new Set(data.allowedIPs.map((ip) => String(ip).trim()).filter(Boolean))];
  }
}

/**
 * The path prefix is a free-text field, and every object key is built by
 * concatenating it — so a value without its trailing slash fuses the prefix
 * onto the date folder ("media" + "2026/08/…" = "media2026/08/…"). Cleaned on
 * the way in so the stored value is the one the key builders expect.
 */
function normalizePathPrefix(value: string): string {
  const trimmed = value.trim().replace(/^\/+/, "").replace(/\/+$/, "");
  return trimmed ? `${trimmed}/` : "";
}

function normalizeStorageSettings(data: Record<string, unknown>) {
  if (!Object.prototype.hasOwnProperty.call(data, "pathPrefix")) return;
  if (typeof data.pathPrefix !== "string") {
    delete data.pathPrefix;
    return;
  }
  data.pathPrefix = normalizePathPrefix(data.pathPrefix) || "uploads/";
}

/**
 * Guard the two storage fields that decide what the server will accept.
 *
 * `allowedMimeTypes` is the entire content-type gate on upload, and it comes
 * straight from a settings save — so a request adding `text/html` would turn
 * the public bucket into a host for attacker-supplied pages served from the
 * business's own media domain. The owner may only narrow
 * `SUPPORTED_UPLOAD_MIME_TYPES`. The size limits are bounded for the duller
 * reason that a mistyped one asks the server to buffer an absurd upload.
 */
function validateStorageSettings(data: Record<string, unknown>) {
  const errors: Record<string, string[]> = {};

  if (
    Object.prototype.hasOwnProperty.call(data, "provider") &&
    !["cloudflare_r2", "s3", "minio", "digitalocean"].includes(String(data.provider))
  ) {
    errors["storage.provider"] = ["Unknown storage provider"];
  }

  for (const key of ["maxFileSizeMB", "maxImageSizeMB", "maxVideoSizeMB"] as const) {
    if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
    const value = data[key];
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < 1 ||
      value > MAX_UPLOAD_SIZE_MB
    ) {
      errors[`storage.${key}`] = [
        `Must be a whole number of megabytes between 1 and ${MAX_UPLOAD_SIZE_MB}`,
      ];
    }
  }

  if (Object.prototype.hasOwnProperty.call(data, "allowedMimeTypes")) {
    if (!Array.isArray(data.allowedMimeTypes)) {
      errors["storage.allowedMimeTypes"] = ["Allowed file types must be a list"];
    } else {
      const cleaned: string[] = [];
      const seen = new Set<string>();
      for (const entry of data.allowedMimeTypes) {
        if (!isSupportedUploadMimeType(entry)) {
          errors["storage.allowedMimeTypes"] = [`Unsupported file type: ${String(entry)}`];
          break;
        }
        const normalized = entry.trim().toLowerCase();
        if (seen.has(normalized)) continue;
        seen.add(normalized);
        cleaned.push(normalized);
      }
      // An empty list disables the gate entirely, which is the opposite of
      // what emptying the field looks like it does.
      if (!errors["storage.allowedMimeTypes"] && cleaned.length === 0) {
        errors["storage.allowedMimeTypes"] = ["Select at least one file type"];
      }
      if (!errors["storage.allowedMimeTypes"]) {
        data.allowedMimeTypes = cleaned;
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    throw new ValidationError(errors);
  }
}

/** The M2 sections validate through their shared modules; a problem list refuses the save. */
function refuseProblems(problems: SectionProblems) {
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
}

export function validateSection(
  section: SettingsSectionKey,
  data: Record<string, unknown>,
  context: GeneralValidationContext,
) {
  switch (section) {
    case "general":
      return refuseProblems(generalProblems(data, context));
    case "appearance":
      return validateAppearanceSettings(data, context);
    case "security":
      return validateSecuritySettings(data);
    case "email":
      return validateEmailSettings(data);
    case "sms":
      return validateSmsSettings(data);
    case "maintenance":
      return validateMaintenanceSettings(data);
    case "storage":
      normalizeStorageSettings(data);
      return validateStorageSettings(data);
    case "tax":
      return validateTaxSettings(data);
    case "numbering":
      return refuseProblems(numberingProblems(data));
    case "receipt":
      return refuseProblems(receiptProblems(data));
    case "tenders":
      return refuseProblems(tenderProblems(data));
    case "pos":
      return refuseProblems(posProblems(data));
    case "inventory":
      return refuseProblems(inventoryProblems(data));
    case "loyalty":
      return refuseProblems(loyaltyProblems(data));
    case "giftCards":
      return refuseProblems(giftCardProblems(data));
    case "accounting":
      return refuseProblems(accountingProblems(data));
    case "notifications":
      return refuseProblems(notificationProblems(data));
    case "quotations":
      return refuseProblems(quotationProblems(data));
    case "hr":
      return refuseProblems(hrProblems(data));
    case "marketing":
      return refuseProblems(marketingProblems(data));
    case "restaurant":
      return refuseProblems(restaurantProblems(data));
    // BT port wave 5: Appointments' policies, staff levels and booking pages.
    case "appointments":
      return refuseProblems(appointmentSettingsProblems(data));
  }
}
