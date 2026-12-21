/**
 * A template's language from anything a caller hands over: a known locale
 * as it is, anything else the app's default.
 *
 * Client-safe.
 */
import { defaultLocale } from "@/config/i18n.config";
import { isTemplateLocale, type TemplateLocale } from "./types";

export function resolveTemplateLocale(value: string | null | undefined): TemplateLocale {
  return isTemplateLocale(value) ? value : defaultLocale;
}
