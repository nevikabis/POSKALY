import { NextRequest, NextResponse } from "next/server";
import createMiddleware from "next-intl/middleware";
import { resolveFaviconUrl } from "@/config/branding.config";
import { defaultLocale, locales, type Locale } from "@/config/i18n.config";
import {
  buildLocalePath,
  LOCALE_COOKIE_NAME,
  resolveLocaleRouting,
  splitLocalePath,
  type LocaleRouting,
} from "@/lib/i18n/locale-prefix";
import { databaseProblemOf } from "@/lib/install/database-problem";
import { isInstallLocked, isNeverSetUp } from "@/lib/install/payload";
import { REQUEST_PATH_HEADER } from "@/lib/auth/return-path";
import { CLIENT_IP_HEADER, stampClientIp } from "@/lib/api/client-ip";
import {
  buildMaintenanceHtml,
  isAllowedMaintenanceIp,
  MAINTENANCE_CODE,
  normalizeMaintenanceSettings,
} from "@/lib/maintenance";
import { readInstallLockFacts } from "@/lib/settings/install-lock";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { settingsGeneration } from "@/lib/settings/settings-generation";

/**
 * The business's default language owns the unprefixed URLs (`/sales`), every
 * other enabled language keeps its prefix (`/bn/sales`) — next-intl's
 * `as-needed` mode. A business with one language therefore serves no locale
 * prefix at all.
 *
 * `locales` is the ENABLED set rather than the build's 18, so language
 * detection can only ever resolve to a language the business actually serves,
 * and a disabled language's prefix is recognised as the stale link it is
 * (handled in `routeLocalizedPage` below).
 *
 * Instances are memoised because the middleware is built from settings that
 * change once in a blue moon, and building one per request would re-parse the
 * routing config on every page view.
 */
const intlProxies = new Map<string, ReturnType<typeof createMiddleware>>();

function getIntlProxy(routing: LocaleRouting, localeDetection: boolean) {
  const key = `${routing.storeDefault}|${routing.enabled.join(",")}|${localeDetection}`;
  let intlProxy = intlProxies.get(key);

  if (!intlProxy) {
    // A running deployment uses two or three variants; anything beyond that
    // is a settings change, so the old entries are dead weight.
    if (intlProxies.size > 8) intlProxies.clear();

    intlProxy = createMiddleware({
      locales: routing.enabled,
      defaultLocale: routing.storeDefault,
      localePrefix: "as-needed",
      localeDetection,
      localeCookie: { name: LOCALE_COOKIE_NAME },
    });
    intlProxies.set(key, intlProxy);
  }

  return intlProxy;
}

/**
 * How requests are routed when settings cannot be read (a cold process with an
 * unreachable database). Every build locale stays servable: guessing a
 * narrower set here would redirect the business's real languages away while
 * its database is down.
 */
const FALLBACK_PROXY_ROUTING: LocaleRouting = {
  enabled: [...locales],
  storeDefault: defaultLocale,
};

const STATIC_FILE_PATTERN = /\.[^/]+$/;
const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/**
 * Pages that stay reachable under maintenance: signing in (so an
 * administrator can get to Settings and switch it off), the password flow,
 * the installer, the refusal page, and Settings itself — its pages are
 * permission-guarded, so a cashier who reaches them is sent to /forbidden.
 */
const PAGE_BYPASS_PREFIXES = [
  "/login",
  "/forgot-password",
  "/reset-password",
  "/install",
  "/forbidden",
  "/settings",
  // CRM P17: an offer's unsubscribe link works whatever the shop is doing.
  "/unsubscribe",
  // CRM 2 P45, P46: the customer's own page and the feedback page, from a message they hold.
  "/c",
  "/f",
];
/** API writes that stay allowed under maintenance: the same surfaces as above. */
const API_BYPASS_PREFIXES = [
  "/api/auth",
  "/api/install",
  "/api/settings",
  "/api/monitoring",
  "/api/unsubscribe",
  "/api/portal",
  "/api/feedback",
];
const MAINTENANCE_SETTINGS_TTL_MS = 15_000;

type MaintenanceSnapshot = {
  maintenance: ReturnType<typeof normalizeMaintenanceSettings>;
  storeName?: string;
  storeEmail?: string;
  logoUrl?: string;
  faviconUrl?: string;
  routing: LocaleRouting;
};

let maintenanceSnapshotCache:
  | {
      expiresAt: number;
      value: MaintenanceSnapshot;
    }
  | undefined;
let maintenanceSnapshotRefresh: Promise<MaintenanceSnapshot> | undefined;
/**
 * Which business the snapshot belongs to. Bumped once, when this process first
 * sees the app installed (`isAppInstalled`): a read that started before then
 * describes the settings as they were before the install and must not be
 * cached after it.
 */
let snapshotGeneration = 0;
/** `settingsGeneration()` when the snapshot was last checked against it. */
let seenSettingsGeneration = settingsGeneration();

function stripLocalePrefix(pathname: string) {
  const { rest } = splitLocalePath(pathname);
  return rest === "/" ? "/" : rest.replace(/\/+$/, "") || "/";
}

/**
 * The locale a request is being served in. An unprefixed URL is the business
 * default's — which is the owner's choice, not the build's `en`, so the caller
 * passes it in.
 */
function getLocaleFromPathname(pathname: string, storeDefault: Locale) {
  return splitLocalePath(pathname).locale ?? storeDefault;
}

/**
 * Routes a page request through the next-intl proxy.
 *
 * Two things happen here that next-intl cannot decide on its own:
 *
 * 1. A prefix that is no longer served — the default's own (its pages live at
 *    the bare path now) or a language the owner turned off — is a stale link,
 *    not a 404. It is redirected PERMANENTLY to the bare path. next-intl
 *    redirects the default locale's prefix too, but only with a 307.
 * 2. First-time visitors honour the configured default language: a
 *    locale-less URL with no locale cookie resolves to it rather than to
 *    `Accept-Language`. Returning visitors keep their own choice, which the
 *    locale cookie carries — written by the app before every page it
 *    requests (`rememberLocale`, hooks/use-locale-navigation.ts) and by
 *    next-intl on a direct page load.
 */
function routeLocalizedPage(request: NextRequest, routing: LocaleRouting) {
  const { pathname } = request.nextUrl;
  const { locale: pathLocale, rest } = splitLocalePath(pathname);

  const staleLocalePrefix =
    pathLocale !== null &&
    (pathLocale === routing.storeDefault ||
      !routing.enabled.includes(pathLocale));

  if (staleLocalePrefix) {
    const url = request.nextUrl.clone();
    // Always the bare path: the default is the one language that has no
    // prefix, so it is also the one a retired prefix falls back to.
    url.pathname = buildLocalePath(
      routing.storeDefault,
      rest,
      routing.storeDefault,
    );
    const response = NextResponse.redirect(url, 308);

    // The default's own prefix still names a language — every link printed
    // before this mode, and the emailed links that keep the prefix, ask for
    // it. The bare path is served in the cookie's language, so it is recorded
    // here, as next-intl records it on its own redirect of this prefix;
    // otherwise a cookie naming another language sends the visitor straight
    // on to that one.
    if (pathLocale === routing.storeDefault) {
      response.cookies.set(LOCALE_COOKIE_NAME, routing.storeDefault, {
        path: "/",
        sameSite: "lax",
      });
    }
    return response;
  }

  // Detection covers the locale cookie AND `Accept-Language`, and it is
  // all-or-nothing in next-intl — so it is turned off in the one case where
  // the owner's choice has to win over the browser's: a first visit, to a URL
  // that names no language, at a business whose default is not the build's.
  // A business that runs on `en` keeps honouring `Accept-Language`. With a
  // locale in the path, or a cookie naming a language that is served, the
  // visitor has already chosen. A cookie naming one since turned off is no
  // choice: next-intl ignores its value, and counting it would hand the
  // visitor to `Accept-Language` instead of the default.
  const cookieLocale = request.cookies.get(LOCALE_COOKIE_NAME)?.value;
  const hasChosen =
    pathLocale !== null ||
    routing.enabled.some((locale) => locale === cookieLocale);
  const firstVisitToStoreDefault =
    !hasChosen && routing.storeDefault !== defaultLocale;

  return getIntlProxy(routing, !firstVisitToStoreDefault)(request);
}

/**
 * Whether this app has been set up, remembered for the life of the process.
 *
 * The flag is STICKY because the state it tracks is: a business that has an
 * owner can never go back to being installable (the wizard 404s from then
 * on), so once this is true the check is never paid again. Before that it
 * runs live on every page request rather than riding the 15-second settings
 * snapshot: the only traffic in that window is the buyer setting it up, and a
 * stale `false` would send them from their finished dashboard to a wizard
 * that answers 404.
 *
 * Both signals of the lock are read, exactly as `lib/install/status.ts`
 * reads them, so an app set up from the command line (`pnpm create-admin`,
 * `pnpm db:seed`) is recognized as installed too.
 *
 * The moment this process first sees the app installed, it forgets the
 * settings snapshot. The buyer's own visit to /install warmed it with the
 * PRE-install settings (English only, the default name), and serving those
 * for another 15 s — or once more after expiry, stale-while-revalidate —
 * would send a Bengali business's first sign-in to English.
 */
let installLocked = false;

async function isAppInstalled(): Promise<boolean> {
  if (installLocked) return true;

  // Two narrow reads that create nothing: this runs on every page request
  // until the app is set up.
  const locked = isInstallLocked(await readInstallLockFacts());
  // Only ever false → true: a slower read that started before the install
  // must not flip a process that has already seen it back.
  if (locked && !installLocked) {
    installLocked = true;
    forgetSnapshot();
  }
  return locked;
}

/**
 * Drop the snapshot, and orphan any refresh that is still reading the old
 * settings: on the install, and after a settings write in this process.
 */
function forgetSnapshot() {
  snapshotGeneration += 1;
  maintenanceSnapshotCache = undefined;
  maintenanceSnapshotRefresh = undefined;
}

/**
 * Send a pre-install visitor to the wizard instead of a sign-in page nobody
 * can sign in to.
 *
 * Returns null (carry on) for the installer itself and whenever the check
 * cannot be made, so a database that is down shows up as the page's own
 * error, never as a redirect loop or a live business's cashiers sent to the
 * installer. A database that was never set up (`isNeverSetUp`) is the
 * exception: there is no business yet, a sign-in page that looks fine would
 * hide the problem, and the wizard's system check names the fix.
 */
async function routeUninstalled(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (stripLocalePrefix(pathname) === "/install") return null;

  try {
    if (await isAppInstalled()) return null;
  } catch (error) {
    if (!isNeverSetUp(databaseProblemOf(error))) return null;
  }

  // No settings to read yet, so the locale can only come from the URL: a
  // visitor already on a prefixed path keeps it, everyone else gets the
  // unprefixed installer and next-intl resolves the language for it.
  const { locale: pathLocale } = splitLocalePath(pathname);
  const url = request.nextUrl.clone();
  url.pathname = pathLocale ? `/${pathLocale}/install` : "/install";
  url.search = "";
  return NextResponse.redirect(url);
}

/** The address stampClientIp recorded at the top of the proxy. */
function getClientIp(request: NextRequest) {
  return request.headers.get(CLIENT_IP_HEADER);
}

function matchesPrefix(pathname: string, prefixes: string[]) {
  return prefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function shouldBypassMaintenanceApi(pathname: string, method: string) {
  return (
    !MUTATION_METHODS.has(method) || matchesPrefix(pathname, API_BYPASS_PREFIXES)
  );
}

function createMaintenanceHeaders(retryAfter?: number) {
  const headers = new Headers({
    "Cache-Control": "no-store, no-cache, must-revalidate",
    Pragma: "no-cache",
    Expires: "0",
    "X-Robots-Tag": "noindex, nofollow",
    Vary: "x-forwarded-for, x-real-ip, cf-connecting-ip",
  });

  if (retryAfter) {
    headers.set("Retry-After", String(retryAfter));
  }

  return headers;
}

async function loadMaintenanceSnapshot(): Promise<MaintenanceSnapshot> {
  const settings = await getSettingsLean();
  return {
    maintenance: normalizeMaintenanceSettings(
      settings.maintenance,
      settings.general?.storeName,
    ),
    storeName: settings.general?.storeName,
    storeEmail: settings.general?.storeEmail,
    logoUrl: settings.general?.logoUrl,
    faviconUrl: resolveFaviconUrl(settings.general?.faviconUrl),
    routing: resolveLocaleRouting(settings.general),
  };
}

/**
 * Single-flight refresh: concurrent callers share one settings fetch instead
 * of stampeding the database when the TTL lapses (React `cache()` inside
 * `getSettingsLean` can't dedupe here — the proxy runs outside a request scope).
 */
function refreshMaintenanceSnapshot() {
  if (!maintenanceSnapshotRefresh) {
    const generation = snapshotGeneration;
    const refresh: Promise<MaintenanceSnapshot> = loadMaintenanceSnapshot()
      .then((value) => {
        // Read before the install was seen: answer the request that asked,
        // but never cache the settings that no longer exist.
        if (generation === snapshotGeneration) {
          maintenanceSnapshotCache = {
            expiresAt: Date.now() + MAINTENANCE_SETTINGS_TTL_MS,
            value,
          };
        }
        return value;
      })
      .finally(() => {
        if (maintenanceSnapshotRefresh === refresh) {
          maintenanceSnapshotRefresh = undefined;
        }
      });
    maintenanceSnapshotRefresh = refresh;
  }

  return maintenanceSnapshotRefresh;
}

/**
 * Stale-while-revalidate: once warm, requests are served from the snapshot
 * synchronously — an expired entry answers immediately while one background
 * refresh runs, so the database round trip never sits in a visitor's request
 * path. Only a cold process (or a failed first fetch) awaits the database;
 * a refresh failure keeps the last known snapshot and retries on the next
 * request, matching the proxy's fail-open catch below.
 */
async function getMaintenanceSnapshot() {
  // Settings were written since the snapshot was taken: a saved language or
  // maintenance switch routes the next page, not the one 15 seconds on.
  const written = settingsGeneration();
  if (written !== seenSettingsGeneration) {
    seenSettingsGeneration = written;
    forgetSnapshot();
  }
  const cached = maintenanceSnapshotCache;
  if (cached) {
    if (cached.expiresAt <= Date.now()) {
      refreshMaintenanceSnapshot().catch(() => {});
    }
    return cached.value;
  }

  return refreshMaintenanceSnapshot();
}

/**
 * A bare `NextResponse.next()` hands the route the *original* request —
 * including any client-sent x-request-path — because header mutations only
 * reach handlers when re-attached via the `request` option (next-intl does
 * this internally for the page paths). Every pass-through goes here so the
 * stamped value is the one downstream code sees, on API routes too.
 */
function passThrough(request: NextRequest) {
  return NextResponse.next({ request: { headers: request.headers } });
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Stamp the URL the visitor asked for so server-side auth guards can send
  // them back here after login. `set` also overwrites any client-supplied
  // value; passThrough/next-intl forward the mutated headers downstream.
  request.headers.set(
    REQUEST_PATH_HEADER,
    `${pathname}${request.nextUrl.search}`,
  );
  // The client's address, read from the right of the proxy chain. Better Auth
  // takes it from this header (its sign-in limit keys on it), and the
  // maintenance allow-list below checks it; a client-sent value is replaced.
  stampClientIp(request.headers);

  if (
    pathname.startsWith("/_next/") ||
    STATIC_FILE_PATTERN.test(pathname) ||
    pathname === "/robots.txt" ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/favicon.ico"
  ) {
    return passThrough(request);
  }

  if (
    pathname.startsWith("/api/") &&
    shouldBypassMaintenanceApi(pathname, request.method)
  ) {
    return passThrough(request);
  }

  // Before maintenance: an unconfigured app has default settings, so the
  // maintenance flag there says nothing about intent. APIs are untouched —
  // /api/install/* is how the wizard finishes.
  if (!pathname.startsWith("/api/")) {
    const toInstaller = await routeUninstalled(request);
    if (toInstaller) return toInstaller;
  }

  try {
    const snapshot = await getMaintenanceSnapshot();
    const maintenance = snapshot.maintenance;

    if (!maintenance.enabled) {
      return pathname.startsWith("/api/")
        ? passThrough(request)
        : routeLocalizedPage(request, snapshot.routing);
    }

    if (isAllowedMaintenanceIp(getClientIp(request), maintenance.allowedIPs)) {
      return pathname.startsWith("/api/")
        ? passThrough(request)
        : routeLocalizedPage(request, snapshot.routing);
    }

    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        {
          success: false,
          code: MAINTENANCE_CODE,
          message: maintenance.message,
          data: {
            title: maintenance.title,
            message: maintenance.message,
            backgroundImageUrl: maintenance.backgroundImageUrl,
            countdownEnabled: maintenance.countdownEnabled,
            countdownEndsAt: maintenance.countdownEndsAt,
          },
        },
        {
          status: 503,
          headers: createMaintenanceHeaders(maintenance.retryAfterSeconds),
        },
      );
    }

    const normalizedPath = stripLocalePrefix(pathname);
    if (matchesPrefix(normalizedPath, PAGE_BYPASS_PREFIXES)) {
      return routeLocalizedPage(request, snapshot.routing);
    }

    const html = buildMaintenanceHtml({
      lang: getLocaleFromPathname(pathname, snapshot.routing.storeDefault),
      storeName: snapshot.storeName,
      storeEmail: snapshot.storeEmail,
      logoUrl: snapshot.logoUrl,
      faviconUrl: snapshot.faviconUrl,
      backgroundImageUrl: maintenance.backgroundImageUrl,
      title: maintenance.title,
      message: maintenance.message,
      countdownEndsAt: maintenance.countdownEnabled
        ? maintenance.countdownEndsAt
        : undefined,
    });

    const headers = createMaintenanceHeaders(maintenance.retryAfterSeconds);
    headers.set("Content-Type", "text/html; charset=utf-8");

    return new NextResponse(html, {
      status: 503,
      headers,
    });
  } catch {
    return pathname.startsWith("/api/")
      ? passThrough(request)
      : routeLocalizedPage(request, FALLBACK_PROXY_ROUTING);
  }
}

export const config = {
  // /api/upload is excluded: the proxy does nothing for it (uploads bypass the
  // maintenance check), but requests matched here get their body capped at
  // Next's proxyClientMaxBodySize default of 10MB — which would truncate
  // larger uploads and surface as "Failed to parse body as FormData".
  //
  // /api/auth is listed on its own because the first pattern skips any path
  // with a dot in it, and Better Auth believes CLIENT_IP_HEADER only because
  // every auth request comes through here to have a client-sent one replaced.
  matcher: [
    "/((?!_next|api/upload|.*\\..*).*)",
    "/",
    "/api/auth/:path*",
  ],
};
