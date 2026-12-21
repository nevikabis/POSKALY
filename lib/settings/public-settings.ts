import "server-only";
import { unstable_cache } from "next/cache";
import { partyDefaultsFrom } from "@/lib/parties/party-settings";
import { getSettingsLean } from "@/lib/settings/settings-store";
import {
  DEFAULT_ACCENT_COLOR,
  DEFAULT_CURRENCY,
  DEFAULT_LANGUAGE,
  DEFAULT_PRESET_COLOR,
  DEFAULT_PRIMARY_COLOR,
  DEFAULT_SECONDARY_COLOR,
  DEFAULT_STORE_NAME,
  normalizeThemeMode,
  resolveFaviconUrl,
} from "@/config/branding.config";
import { CACHE_TAGS } from "@/lib/cache-invalidation";
import { vectorOfPicture } from "@/lib/storage/vector-url";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { LOGIN_SLIDE_SECONDS, MAX_LOGIN_SLIDES } from "@/lib/settings/login-slides";

/**
 * The settings every signed-in screen needs before it can draw — the name,
 * the logo, the languages, the colours — as `/api/settings/public` serves
 * them and the root layout seeds `AppSettingsProvider` with them.
 *
 * No secrets, no section a permission guards: everything here is what a
 * cashier sees on the sign-in page anyway. Cached on the settings tag, so a
 * save in Settings expires it (`invalidateSettingsCache`).
 */
export type PublicSettingsPayload = {
  success: true;
  data: {
    storeName: string;
    storeDescription?: string;
    storeEmail?: string;
    storePhone?: string;
    storeAddress?: string;
    defaultLanguage: string;
    supportedLanguages: string[];
    defaultCurrency: string;
    timezone: string;
    country: string | null;
    pricesIncludeTax: boolean;
    demoMode: boolean;
    logoUrl?: string;
    darkModeLogoUrl?: string;
    faviconUrl?: string;
    /**
     * SVG logos (RC-4): the sanitized SVG of each picture above, for a page's `<img>`, when the picture was uploaded as
     * an SVG. The three above stay PNG addresses: a receipt, an email, the PDF and the app icons read those.
     */
    logoVectorUrl?: string;
    darkModeLogoVectorUrl?: string;
    faviconVectorUrl?: string;
    /** The sign-in page's slides (Settings → Branding → Logos), in order, with how long each stays and how the next comes in. */
    loginSlides: string[];
    loginSlideSeconds: number;
    loginSlideTransition: "slide" | "fade";
    appearance: {
      primaryColor: string;
      secondaryColor: string;
      accentColor: string;
      skeletonColor?: string;
      chartColor4?: string;
      chartColor5?: string;
      chartColor6?: string;
      actionColor?: string;
      actionColorDark?: string;
      brandColorDark?: string;
      themeMode: "light" | "dark";
      presetColor: string;
    };
    security: { twoFactorEnabled: boolean };
    maintenance: {
      enabled: boolean;
      title?: string;
      message?: string;
      countdownEnabled: boolean;
      countdownEndsAt?: string;
    };
  };
};

function clampSlideSeconds(value: unknown): number {
  const seconds = Number(value);
  return Number.isFinite(seconds)
    ? Math.min(LOGIN_SLIDE_SECONDS.max, Math.max(LOGIN_SLIDE_SECONDS.min, Math.round(seconds)))
    : LOGIN_SLIDE_SECONDS.default;
}

async function readPublicSettings(): Promise<PublicSettingsPayload> {
  const settings = await getSettingsLean();
  const general = settings.general;
  const appearance = settings.appearance;

  return {
    success: true,
    data: {
      storeName: general?.storeName?.trim() || DEFAULT_STORE_NAME,
      storeDescription: general?.storeDescription,
      storeEmail: general?.storeEmail,
      storePhone: general?.storePhone,
      storeAddress: general?.storeAddress,
      defaultLanguage: general?.defaultLanguage || DEFAULT_LANGUAGE,
      supportedLanguages: Array.isArray(general?.supportedLanguages)
        ? general.supportedLanguages
        : [],
      defaultCurrency: general?.defaultCurrency || DEFAULT_CURRENCY,
      timezone: general?.timezone || "UTC",
      country: partyDefaultsFrom(settings).defaultCountry ?? (general?.defaultCurrency === "BDT" ? "BD" : null),
      pricesIncludeTax: Boolean(general?.pricesIncludeTax),
      // Env-derived, so it is constant for the life of the deployment and
      // safe to cache alongside the DB settings.
      demoMode: isDemoModeEnabled(),
      logoUrl: general?.logoUrl,
      darkModeLogoUrl: general?.darkModeLogoUrl,
      faviconUrl: resolveFaviconUrl(general?.faviconUrl),
      // Only while each still names the same upload as its picture (a logo changed by a screen that knows no vectors leaves one behind).
      logoVectorUrl: vectorOfPicture(general?.logoUrl, general?.logoVectorUrl) ?? undefined,
      darkModeLogoVectorUrl: vectorOfPicture(general?.darkModeLogoUrl, general?.darkModeLogoVectorUrl) ?? undefined,
      faviconVectorUrl: vectorOfPicture(general?.faviconUrl, general?.faviconVectorUrl) ?? undefined,
      loginSlides: Array.isArray(general?.loginSlides)
        ? general.loginSlides.filter((url): url is string => typeof url === "string" && url.trim() !== "").slice(0, MAX_LOGIN_SLIDES)
        : [],
      loginSlideSeconds: clampSlideSeconds(general?.loginSlideSeconds),
      loginSlideTransition: general?.loginSlideTransition === "fade" ? "fade" : "slide",
      appearance: {
        primaryColor: appearance?.primaryColor || DEFAULT_PRIMARY_COLOR,
        secondaryColor: appearance?.secondaryColor || DEFAULT_SECONDARY_COLOR,
        accentColor: appearance?.accentColor || DEFAULT_ACCENT_COLOR,
        skeletonColor: appearance?.skeletonColor || undefined,
        chartColor4: appearance?.chartColor4 || undefined,
        chartColor5: appearance?.chartColor5 || undefined,
        chartColor6: appearance?.chartColor6 || undefined,
        actionColor: appearance?.actionColor || undefined,
        actionColorDark: appearance?.actionColorDark || undefined,
        brandColorDark: appearance?.brandColorDark || undefined,
        themeMode: normalizeThemeMode(appearance?.theme),
        presetColor: appearance?.presetColor || DEFAULT_PRESET_COLOR,
      },
      security: {
        twoFactorEnabled: Boolean(settings.security?.twoFactorEnabled),
      },
      maintenance: {
        enabled: Boolean(settings.maintenance?.enabled),
        title: settings.maintenance?.title,
        message: settings.maintenance?.message,
        countdownEnabled: Boolean(settings.maintenance?.countdownEnabled),
        countdownEndsAt: settings.maintenance?.countdownEndsAt,
      },
    },
  };
}

export const getPublicSettingsPayload = unstable_cache(
  readPublicSettings,
  ["public-settings"],
  { revalidate: 60, tags: [CACHE_TAGS.settings] },
);
