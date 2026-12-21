"use client";

import { createContext, useContext, useEffect, type ReactNode } from "react";
import { useSettings } from "./use-settings";
import { useUnsavedChangesGuard } from "./use-unsaved-navigation";
import type { SettingsSectionId } from "./settings-sections";

type SettingsContextValue = ReturnType<typeof useSettings>;

const SettingsContext = createContext<SettingsContextValue | null>(
  null,
);

export function SettingsProvider({
  children,
  initialSettings,
}: {
  children: ReactNode;
  initialSettings?: unknown;
}) {
  const value = useSettings(initialSettings);
  // Wherever the settings are edited, leaving asks before it drops the edits.
  useUnsavedChangesGuard(value.hasUnsaved(), value.discardEdits);
  return (
    <SettingsContext.Provider value={value}>
      {children}
    </SettingsContext.Provider>
  );
}

export function useSettingsContext(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (!ctx) {
    throw new Error(
      "useSettingsContext must be used within SettingsProvider",
    );
  }
  return ctx;
}

/**
 * For a panel on a settings page that loads and saves on its own, beside the
 * settings document: its unsaved edits count as the page's, so leaving asks
 * first and the sidebar marks the page "Unsaved". Does nothing outside the
 * settings provider.
 */
export function useReportUnsavedPanel(
  sectionId: SettingsSectionId,
  unsaved: boolean,
) {
  const setPanelUnsaved = useContext(SettingsContext)?.setPanelUnsaved;
  useEffect(() => {
    if (!setPanelUnsaved) return;
    setPanelUnsaved(sectionId, unsaved);
    return () => setPanelUnsaved(sectionId, false);
  }, [setPanelUnsaved, sectionId, unsaved]);
}
