import "../dashboard.css";
import type { Viewport } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import localFont from "next/font/local";
import { NextIntlClientProvider } from "next-intl";
import { getMessages, setRequestLocale } from "next-intl/server";
import { getLocaleDirection, locales, type Locale } from "@/config/i18n.config";
import { LocaleCookieSync } from "@/components/language/locale-cookie-sync";
import { NavigationProgress } from "@/components/layout/navigation-progress";
import { PwaLifecycle } from "@/components/pwa/pwa-lifecycle";
import { AppProviders } from "@/providers/app-providers";

/**
 * The root layout. It lives inside `[locale]` so that `<html lang dir>` comes
 * from the route itself. Deliberately no `generateStaticParams`: with it,
 * `next build` would prerender every page under this layout for every
 * locale, and each of them would read the database (`pnpm check:build-db`).
 */

// Self-hosted (latin subset, variable weight, SIL OFL — see app/fonts/OFL-*.txt)
// so `next build` never reaches Google Fonts: an offline or firewalled build
// host would fail on a transient fetch.
const geistMono = localFont({
  src: "../fonts/geist-mono-latin.woff2",
  variable: "--font-geist-mono",
  weight: "100 900",
  display: "swap",
});

const inter = localFont({
  src: "../fonts/inter-latin.woff2",
  variable: "--font-inter",
  weight: "100 900",
  display: "swap",
});

export const viewport: Viewport = {
  themeColor: "#111111",
  // Light only. Declaring "light dark" would let the UA render native widgets
  // from the OS preference before hydration; the app never follows the OS.
  // ThemeProvider raises `style.color-scheme: dark` on <html> when dark is
  // explicitly chosen, which outranks this declaration.
  colorScheme: "light",
};

export default async function RootLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;

  if (!locales.includes(locale as Locale)) {
    notFound();
  }

  setRequestLocale(locale);

  const messages = await getMessages();
  const direction = getLocaleDirection(locale as Locale);

  return (
    <html lang={locale} dir={direction} suppressHydrationWarning>
      <body
        className={`${inter.className} ${inter.variable} ${geistMono.variable} antialiased`}
      >
        <AppProviders>
          <div lang={locale} dir={direction} className="min-h-screen">
            <LocaleCookieSync locale={locale} />
            {/* The service worker: the build's assets and the till's document, kept for an outage (T1). */}
            <PwaLifecycle />
            {/* useSearchParams: kept out of the page's own render path. */}
            <Suspense fallback={null}>
              <NavigationProgress />
            </Suspense>
            <NextIntlClientProvider messages={messages}>
              {children}
            </NextIntlClientProvider>
          </div>
        </AppProviders>
      </body>
    </html>
  );
}
