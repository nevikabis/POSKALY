"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  ReactNode,
} from "react";
import {
  DEFAULT_CURRENCY,
  DEFAULT_LANGUAGE,
  DEFAULT_STORE_NAME,
  resolveFaviconUrl,
} from "@/config/branding.config";
import { ownVectorUrl } from "@/lib/branding/brand-image";
import type { InitialAppearanceSettings } from "@/stores/app-settings";

/**
 * App Settings Context
 * The business's public settings — its name, logos, currency and languages —
 * for every client component, seeded by the root layout and re-read from
 * `/api/settings/public` after a save.
 */

interface AppSettingsContextValue {
  isLoading: boolean;
  /** The business's own name (Settings → General); never this app's. */
  storeName: string;
  storeEmail?: string;
  storePhone?: string;
  storeAddress?: string;
  defaultCurrency: string;
  country: string | null;
  timezone: string;
  defaultLanguage: string;
  /** Locale codes the business enabled for its language picker. */
  supportedLanguages: string[];
  logoUrl?: string;
  darkModeLogoUrl?: string;
  faviconUrl?: string;
  /**
   * SVG logos (RC-4): the sanitized vector of each picture above when it was uploaded as an SVG, on this app
   * (lib/branding/brand-image.ts `screenImage`). The three above stay pictures (PNG), which the image optimizer, the
   * till's offline cache and a favicon's fallback read.
   */
  logoVectorUrl?: string;
  darkModeLogoVectorUrl?: string;
  faviconVectorUrl?: string;
  /**
   * Re-reads `/api/settings/public` into this provider. Resolves true once
   * the new values are in, false when they could not be loaded (the provider
   * then keeps what it had). Never rejects.
   */
  refreshSettings: () => Promise<boolean>;
}

export type InitialAppSettings = Partial<
  Omit<AppSettingsContextValue, "refreshSettings">
> & {
  appearance?: InitialAppearanceSettings;
};

function resolveStoreName(value: unknown) {
  return typeof value === "string" && value.trim()
    ? value.trim()
    : DEFAULT_STORE_NAME;
}

const defaultAppSettings: AppSettingsContextValue = {
  isLoading: true,
  storeName: DEFAULT_STORE_NAME,
  storeEmail: undefined,
  storePhone: undefined,
  storeAddress: undefined,
  defaultCurrency: DEFAULT_CURRENCY,
  country: null,
  timezone: "UTC",
  defaultLanguage: DEFAULT_LANGUAGE,
  supportedLanguages: [],
  logoUrl: undefined,
  darkModeLogoUrl: undefined,
  faviconUrl: undefined,
  logoVectorUrl: undefined,
  darkModeLogoVectorUrl: undefined,
  faviconVectorUrl: undefined,
  // No provider, nothing to refresh.
  refreshSettings: async () => false,
};

const AppSettingsContext =
  createContext<AppSettingsContextValue>(defaultAppSettings);

interface AppSettingsProviderProps {
  children: ReactNode;
  initialSettings?: InitialAppSettings;
}

/** The shape `/api/settings/public` answers with. */
interface PublicSettingsPayload {
  success?: boolean;
  data?: {
    storeName?: unknown;
    storeEmail?: string;
    storePhone?: string;
    storeAddress?: string;
    defaultCurrency?: string;
    country?: string | null;
    timezone?: string;
    defaultLanguage?: string;
    supportedLanguages?: unknown;
    logoUrl?: string;
    darkModeLogoUrl?: string;
    faviconUrl?: string;
    logoVectorUrl?: unknown;
    darkModeLogoVectorUrl?: unknown;
    faviconVectorUrl?: unknown;
  };
}

export function AppSettingsProvider({
  children,
  initialSettings,
}: AppSettingsProviderProps) {
  const initialAppSettings = { ...(initialSettings ?? {}) };
  delete initialAppSettings.appearance;
  const [settings, setSettings] = useState<AppSettingsContextValue>({
    ...defaultAppSettings,
    ...initialAppSettings,
    storeName: resolveStoreName(initialSettings?.storeName),
    defaultCurrency: initialSettings?.defaultCurrency || DEFAULT_CURRENCY,
    defaultLanguage: initialSettings?.defaultLanguage || DEFAULT_LANGUAGE,
    supportedLanguages: initialSettings?.supportedLanguages ?? [],
    faviconUrl: resolveFaviconUrl(initialSettings?.faviconUrl),
    logoVectorUrl: ownVectorUrl(initialSettings?.logoVectorUrl),
    darkModeLogoVectorUrl: ownVectorUrl(initialSettings?.darkModeLogoVectorUrl),
    faviconVectorUrl: ownVectorUrl(initialSettings?.faviconVectorUrl),
    isLoading: !initialSettings,
  });

  const fetchSettings = useCallback(async (): Promise<boolean> => {
    try {
      const res = await fetch("/api/settings/public");
      if (res.ok) {
        const payload = (await res.json()) as PublicSettingsPayload;
        if (payload.success && payload.data) {
          const data = payload.data;
          setSettings({
            isLoading: false,
            storeName: resolveStoreName(data.storeName),
            storeEmail: data.storeEmail,
            storePhone: data.storePhone,
            storeAddress: data.storeAddress,
            defaultCurrency: data.defaultCurrency || DEFAULT_CURRENCY,
            country: data.country ?? null,
            timezone: data.timezone || "UTC",
            defaultLanguage: data.defaultLanguage || DEFAULT_LANGUAGE,
            supportedLanguages: Array.isArray(data.supportedLanguages)
              ? data.supportedLanguages.filter(
                  (code): code is string => typeof code === "string",
                )
              : [],
            logoUrl: data.logoUrl,
            darkModeLogoUrl: data.darkModeLogoUrl,
            faviconUrl: resolveFaviconUrl(data.faviconUrl),
            logoVectorUrl: ownVectorUrl(data.logoVectorUrl),
            darkModeLogoVectorUrl: ownVectorUrl(data.darkModeLogoVectorUrl),
            faviconVectorUrl: ownVectorUrl(data.faviconVectorUrl),
            refreshSettings: fetchSettings,
          });
          return true;
        }
      }
      return false;
    } catch (error) {
      console.error("Failed to fetch app settings:", error);
      setSettings((prev) => ({ ...prev, isLoading: false }));
      return false;
    }
  }, []);

  useEffect(() => {
    // Only fetch if we don't have initial settings
    if (!initialSettings) {
      fetchSettings();
    }
  }, [fetchSettings, initialSettings]);

  // The state above is seeded once, by `useState`. When the root layout
  // re-renders with a fresh server payload — which is what happens after a
  // save busts the `settings` cache tag — a seeded provider would otherwise
  // keep serving the values it was born with until a full reload. Keyed on
  // the serialized payload so an identical re-render is free.
  const initialSettingsKey = useMemo(
    () => (initialSettings ? JSON.stringify(initialSettings) : null),
    [initialSettings],
  );
  const isFirstSeed = useRef(true);
  useEffect(() => {
    if (!initialSettingsKey) return;
    if (isFirstSeed.current) {
      isFirstSeed.current = false;
      return;
    }
    void fetchSettings();
  }, [initialSettingsKey, fetchSettings]);

  useEffect(() => {
    if (typeof document === "undefined") return;

    const faviconHref = resolveFaviconUrl(settings.faviconUrl);
    const rels = ["icon", "shortcut icon", "apple-touch-icon"];
    // SVG logos (RC-4): an icon uploaded as an SVG gets a second `icon` link, typed, after the PNG's: a browser that
    // draws SVG icons takes it, any other (and the home-screen icon) keeps the PNG.
    const VECTOR_ICON = "link[rel='icon'][type='image/svg+xml']";

    rels.forEach((rel) => {
      const existing = document.querySelectorAll<HTMLLinkElement>(
        `link[rel='${rel}']:not([type='image/svg+xml'])`,
      );

      // No favicon configured → strip the tags instead of pointing them at a
      // placeholder. A broken icon href makes browsers request `/favicon.ico`,
      // and the app deliberately serves nothing there.
      if (!faviconHref) {
        existing.forEach((link) => link.remove());
        return;
      }

      const link = existing[0] ?? document.createElement("link");
      link.rel = rel;
      link.href = faviconHref;
      if (!link.isConnected) document.head.appendChild(link);
    });

    const vectorHref = faviconHref ? ownVectorUrl(settings.faviconVectorUrl) : undefined;
    const vectorLinks = document.querySelectorAll<HTMLLinkElement>(VECTOR_ICON);
    if (!vectorHref) {
      vectorLinks.forEach((link) => link.remove());
      return;
    }
    const vectorLink = vectorLinks[0] ?? document.createElement("link");
    vectorLink.rel = "icon";
    vectorLink.type = "image/svg+xml";
    vectorLink.href = vectorHref;
    // After the PNG's link: where two icons fit, a browser takes the later one.
    document.head.appendChild(vectorLink);
  }, [settings.faviconUrl, settings.faviconVectorUrl]);

  // Memoized because many components read this context — header, sidebar,
  // receipts — and a fresh object literal on every render re-rendered all of
  // them whenever the provider ran.
  const value = useMemo(
    () => ({ ...settings, refreshSettings: fetchSettings }),
    [settings, fetchSettings],
  );

  return (
    <AppSettingsContext.Provider value={value}>
      {children}
    </AppSettingsContext.Provider>
  );
}

/**
 * Hook to access app settings context
 */
export function useAppSettings(): AppSettingsContextValue {
  const context = useContext(AppSettingsContext);
  if (!context) {
    throw new Error(
      "useAppSettings must be used within an AppSettingsProvider",
    );
  }
  return context;
}
