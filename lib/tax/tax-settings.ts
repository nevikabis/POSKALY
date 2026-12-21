import { ValidationError } from "@/lib/api/errors";
import {
  TAX_EXEMPT_PERMISSION_MODES,
  TAX_ROUNDING_MODES,
  type TaxExemptPermissionMode,
  type TaxRoundingMode,
} from "@/lib/tax/tax-constants";

/** Settings → Tax: the settings' `tax` section, as lib/settings stores it. */
export interface TaxSettings {
  /** The group a product falls back to when nothing on its path sets one. Unset: tax-free. */
  defaultTaxGroupId?: string | null;
  rounding: TaxRoundingMode;
  /** The reasons a cashier picks from when selling tax-free. */
  exemptReasons: string[];
  /** G1: what the business's tax number is called ("VAT No.", "GSTIN"); empty: the receipt's own word. */
  registrationLabel: string;
  /** G1: the business's tax registration number; empty prints none. */
  registrationNumber: string;
  /** G6: who may sell tax-free on request: whoever may discount (the default), or only `pos.tax_exempt`. */
  exemptPermission: TaxExemptPermissionMode;
  /** G6: only a reason from `exemptReasons` is taken (when it holds any). */
  exemptReasonsOnly: boolean;
}

/** The most exemption reasons the list keeps, and the longest one. */
export const MAX_EXEMPT_REASONS = 20;
export const MAX_EXEMPT_REASON_LENGTH = 100;
/** G1: the longest tax number label, and number. */
export const MAX_REGISTRATION_LABEL_LENGTH = 40;
export const MAX_REGISTRATION_NUMBER_LENGTH = 50;

const OBJECT_ID = /^[a-f0-9]{24}$/i;

/**
 * Checks and tidies Settings → Tax as the settings API receives it (after the
 * registry's allow-list), in place: the default group is an id or null, the
 * rounding mode one of the known ones, the reasons a short de-duplicated list
 * of trimmed lines. A wrong value is refused, never stored.
 */
export function validateTaxSettings(data: Record<string, unknown>): void {
  const errors: Record<string, string[]> = {};

  if (Object.prototype.hasOwnProperty.call(data, "defaultTaxGroupId")) {
    const value = data.defaultTaxGroupId;
    if (value === null || value === "") {
      data.defaultTaxGroupId = null;
    } else if (typeof value === "string" && OBJECT_ID.test(value.trim())) {
      data.defaultTaxGroupId = value.trim();
    } else {
      errors.defaultTaxGroupId = ["Choose a tax group"];
    }
  }

  if (Object.prototype.hasOwnProperty.call(data, "rounding")) {
    if (!(TAX_ROUNDING_MODES as readonly unknown[]).includes(data.rounding)) {
      errors.rounding = ["Choose how tax is rounded"];
    }
  }

  if (Object.prototype.hasOwnProperty.call(data, "exemptReasons")) {
    const list = data.exemptReasons;
    if (!Array.isArray(list)) {
      errors.exemptReasons = ["Exemption reasons must be a list"];
    } else {
      const seen = new Set<string>();
      const reasons: string[] = [];
      for (const entry of list) {
        const reason = typeof entry === "string" ? entry.trim() : "";
        if (!reason) continue;
        if (reason.length > MAX_EXEMPT_REASON_LENGTH) {
          errors.exemptReasons = [`A reason can be at most ${MAX_EXEMPT_REASON_LENGTH} characters`];
          break;
        }
        const key = reason.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        reasons.push(reason);
      }
      if (reasons.length > MAX_EXEMPT_REASONS) {
        errors.exemptReasons = [`Keep at most ${MAX_EXEMPT_REASONS} reasons`];
      }
      if (!errors.exemptReasons) data.exemptReasons = reasons;
    }
  }

  for (const [key, max] of [
    ["registrationLabel", MAX_REGISTRATION_LABEL_LENGTH],
    ["registrationNumber", MAX_REGISTRATION_NUMBER_LENGTH],
  ] as const) {
    if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
    const value = data[key];
    if (value === null || value === undefined) {
      data[key] = "";
    } else if (typeof value !== "string" || value.trim().length > max) {
      errors[key] = [`At most ${max} characters`];
    } else {
      data[key] = value.trim();
    }
  }

  if (Object.prototype.hasOwnProperty.call(data, "exemptPermission")) {
    if (!(TAX_EXEMPT_PERMISSION_MODES as readonly unknown[]).includes(data.exemptPermission)) {
      errors.exemptPermission = ["Choose who may sell tax-free"];
    }
  }

  if (Object.prototype.hasOwnProperty.call(data, "exemptReasonsOnly") && typeof data.exemptReasonsOnly !== "boolean") {
    errors.exemptReasonsOnly = ["Choose on or off"];
  }

  if (Object.keys(errors).length > 0) throw new ValidationError(errors);
}

/** Settings → Tax with every default filled in, from a stored (possibly partial) section. */
export function readTaxSettings(stored: Partial<TaxSettings> | null | undefined): TaxSettings {
  const rounding: TaxRoundingMode = (TAX_ROUNDING_MODES as readonly unknown[]).includes(stored?.rounding)
    ? (stored!.rounding as TaxRoundingMode)
    : "document";
  const id = typeof stored?.defaultTaxGroupId === "string" ? stored.defaultTaxGroupId.trim() : "";
  return {
    defaultTaxGroupId: OBJECT_ID.test(id) ? id : null,
    rounding,
    exemptReasons: Array.isArray(stored?.exemptReasons)
      ? stored.exemptReasons.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
      : [],
    registrationLabel: typeof stored?.registrationLabel === "string" ? stored.registrationLabel.trim().slice(0, MAX_REGISTRATION_LABEL_LENGTH) : "",
    registrationNumber: typeof stored?.registrationNumber === "string" ? stored.registrationNumber.trim().slice(0, MAX_REGISTRATION_NUMBER_LENGTH) : "",
    exemptPermission: stored?.exemptPermission === "own" ? "own" : "discount",
    exemptReasonsOnly: stored?.exemptReasonsOnly === true,
  };
}
