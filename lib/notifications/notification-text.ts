import { createTranslator, type AbstractIntlMessages } from "next-intl";
import { getLocaleDirection, type Locale } from "@/config/i18n.config";
import { messagesFor, resolveLocale } from "@/lib/i18n/messages";

/**
 * Words for someone who is not the one making the request: a notification,
 * an email or a text is written in its recipient's language (their profile's,
 * else the business's default), from the same locale files as the screens.
 *
 * `t(key, fallback, values)` returns the English fallback, filled in, for a
 * key a locale lacks, so a message is never a raw key; `tests/notification-
 * templates.test.ts` checks every template's keys compile in all 18 locales.
 */
export type NotificationValues = Record<string, string | number>;
export type NotificationTranslator = ((key: string, fallback: string, values?: NotificationValues) => string) & {
  locale: Locale;
  direction: "ltr" | "rtl";
};

function fill(template: string, values: NotificationValues = {}): string {
  return template.replace(/\{(\w+)\}/g, (token, name: string) =>
    Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : token,
  );
}

const cache = new Map<Locale, NotificationTranslator>();

export function notificationTranslator(requested: string | null | undefined): NotificationTranslator {
  const locale = resolveLocale(requested);
  const cached = cache.get(locale);
  if (cached) return cached;

  const t = createTranslator({
    locale,
    messages: messagesFor(locale) as AbstractIntlMessages,
    // A missing key falls back below; nothing to log per message.
    onError: () => undefined,
    getMessageFallback: ({ key }) => key,
  });
  const translate = ((key: string, fallback: string, values?: NotificationValues) => {
    if (!t.has(key as never)) return fill(fallback, values);
    try {
      const text = t(key as never, values as never);
      return text && text !== key ? text : fill(fallback, values);
    } catch {
      return fill(fallback, values);
    }
  }) as NotificationTranslator;
  translate.locale = locale;
  translate.direction = getLocaleDirection(locale);
  cache.set(locale, translate);
  return translate;
}
