"use client";

/**
 * Swaps the locale prefix of a localized pathname — the app's internal,
 * always-prefixed spelling (`usePathname` from hooks/use-locale-navigation).
 * This is the one sanctioned way to build the target URL when the visitor
 * picks another language; the router then drops the prefix again if the
 * target is the store default, and records the choice in the locale cookie.
 */
export function swapLocaleInPathname(
  pathname: string,
  currentLocale: string,
  nextLocale: string,
): string {
  if (pathname === `/${currentLocale}`) return `/${nextLocale}`;
  if (pathname.startsWith(`/${currentLocale}/`)) {
    return `/${nextLocale}${pathname.slice(currentLocale.length + 1)}`;
  }
  return `/${nextLocale}${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
}
