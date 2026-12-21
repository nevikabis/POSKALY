import { getRequestConfig } from "next-intl/server";
import { locales, defaultLocale, type Locale } from "@/config/i18n.config";
import { messages } from "@/lib/i18n/messages";

export default getRequestConfig(async ({ locale: explicitLocale, requestLocale }) => {
  // An explicit locale — `getTranslations({ locale })` from a route handler,
  // where no `[locale]` segment was matched — wins over the request's own.
  const requested = explicitLocale ?? (await requestLocale);
  const locale: Locale = locales.includes(requested as Locale)
    ? (requested as Locale)
    : defaultLocale;

  return {
    locale,
    messages: messages[locale],
  };
});
