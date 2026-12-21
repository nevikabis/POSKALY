import "server-only";

import { defaultLocale, isValidLocale } from "@/config/i18n.config";
import { formatCurrency } from "@/lib/intl/money";
import { LOCALE_COOKIE_NAME } from "@/lib/i18n/locale-prefix";
import type { CouponRefusedError } from "./coupon-rules";

type CookieSource = { cookies: { get(name: string): { value: string } | undefined } };

/**
 * A refused coupon in the language of the page that asked (`pos.coupon.refusal.*`),
 * as lib/api/rate-limit-message.ts words a refused request. The English
 * sentence when the catalogue cannot be read.
 */
export async function couponRefusalMessage(request: CookieSource, error: CouponRefusedError, currency: string): Promise<string> {
  const requested = request.cookies.get(LOCALE_COOKIE_NAME)?.value ?? "";
  const locale = isValidLocale(requested) ? requested : defaultLocale;
  try {
    const { getTranslations } = await import("next-intl/server");
    const t = await getTranslations({ locale, namespace: "pos.coupon.refusal" });
    return t(error.refusal, { amount: formatCurrency(error.facts.minSpend ?? 0, currency) });
  } catch {
    return error.message;
  }
}
