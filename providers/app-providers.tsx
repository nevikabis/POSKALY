"use client";

import { type ReactNode } from "react";
import { DEFAULT_THEME_MODE } from "@/config/branding.config";
import { ThemeProvider } from "./theme-provider";
import { ToastProvider } from "@/components/ui/toast-notification";
import { ConfirmationProvider } from "@/components/ui/confirmation-dialog";
import { SettingsApplier } from "@/components/settings-applier";
import {
  AppSettingsProvider,
  type InitialAppSettings,
} from "./app-settings-provider";
import { CurrencyApplier } from "@/components/currency/currency-applier";

interface AppProvidersProps {
  children: ReactNode;
  initialSettings?: InitialAppSettings;
}

/**
 * App Providers
 * Wraps the application with every provider the dashboard needs.
 */
export function AppProviders({
  children,
  initialSettings,
}: AppProvidersProps) {
  return (
    // The business's default light/dark (Settings → General) is what a
    // viewer sees until they pick their own. It is never written into their
    // browser, so a later change to the default still reaches them.
    <ThemeProvider
      defaultTheme={
        initialSettings?.appearance?.themeMode ?? DEFAULT_THEME_MODE
      }
    >
      <AppSettingsProvider initialSettings={initialSettings}>
        <ConfirmationProvider>
          <SettingsApplier
            initialAppearanceSettings={initialSettings?.appearance}
          />
          <CurrencyApplier />
          {children}
          <ToastProvider />
        </ConfirmationProvider>
      </AppSettingsProvider>
    </ThemeProvider>
  );
}
