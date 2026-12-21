"use client";

import { createContext, useContext, useEffect, type ReactNode } from "react";
import { LockKeyhole } from "@/components/icons/i/lock-keyhole";
import { useTranslations } from "next-intl";
import { WarningBanner } from "@/components/ui/warning-banner";
import { usePathname } from "@/hooks/use-locale-navigation";
import { splitLocalePath } from "@/lib/i18n/locale-prefix";
import { cn } from "@/lib/utils";
import { PageShell, type PageWidth } from "@/components/common/page-shell";
import {
  SETTINGS_SECTIONS,
  settingsSectionFromPath,
  getSectionStatus,
  isSettingsSectionDirty,
} from "@/components/settings/settings-sections";
import {
  SettingsProvider,
  useSettingsContext,
} from "@/components/settings/settings-context";
import { publishSettingsNavStatus } from "@/components/settings/settings-nav-status";

/**
 * The frame every settings page renders in. Settings open inside the
 * dashboard rather than over it: the dashboard sidebar swaps its menu for the
 * settings menu (`SettingsSidebarNav`), and this is the column beside it.
 * Leaving with unsaved edits asks first through the provider's own guard.
 */
export function SettingsShell({
  children,
  initialSettings,
  branchLimited = false,
}: {
  children: ReactNode;
  initialSettings?: unknown;
  /** The account works at some branches only: the business's settings are read-only. */
  branchLimited?: boolean;
}) {
  return (
    <SettingsProvider initialSettings={initialSettings}>
      <BranchLimitedContext.Provider value={branchLimited}>
        <SettingsShellInner branchLimited={branchLimited}>{children}</SettingsShellInner>
      </BranchLimitedContext.Provider>
    </SettingsProvider>
  );
}

const BranchLimitedContext = createContext(false);

/**
 * Whether the account works at some branches only, so the business's settings
 * are read-only for it. For a page the shell's blanket lock leaves out (Storage
 * keeps its Media Library usable and locks only its config form).
 */
export function useBranchLimitedSettings(): boolean {
  return useContext(BranchLimitedContext);
}

/**
 * Pages that are not the business's settings document: a branch's own
 * registers and branches (scoped by the branch), and the Media Library
 * (storage applies its own read-only treatment to its config form).
 */
const NOT_BUSINESS_SETTINGS = new Set(["branches", "registers", "storage", "invoices"]);

/**
 * A settings page is a form, so its column is the kit's `form` width. The pages that hold a table or a gallery, and the
 * branding page with its live preview beside its groups, take `wide`: their address below `/settings/`, exact.
 */
const WIDE_SETTINGS_PAGES: ReadonlySet<string> = new Set([
  "invoices",
  "appearance",
  "branches",
  "registers",
  "email/deliveries",
  "sms/deliveries",
]);

/** The width of the settings page at `path` (a locale-less address such as `/settings/branches`). */
export function settingsPageWidth(path: string): PageWidth {
  const below = /^\/settings\/(.+?)\/?(?:[?#].*)?$/.exec(path)?.[1];
  return below !== undefined && WIDE_SETTINGS_PAGES.has(below) ? "wide" : "form";
}

function SettingsShellInner({ children, branchLimited }: { children: ReactNode; branchLimited: boolean }) {
  const t = useTranslations("admin.settings");
  const pathname = usePathname();
  const {
    settings,
    dirtySections,
    unsavedPanels,
    isDemoMode,
    demoModeMessage,
  } = useSettingsContext();

  // "Unsaved" and "Needs attention" beside each entry of the sidebar's
  // settings menu. "Needs attention" is enabled-but-not-configured (SMTP with
  // no login, Twilio with no sender) or a state worth a glance (maintenance
  // mode on).
  useEffect(() => {
    publishSettingsNavStatus({
      dirty: new Set(
        SETTINGS_SECTIONS.filter(
          (section) =>
            isSettingsSectionDirty(section.id, dirtySections) ||
            unsavedPanels.has(section.id),
        ).map((section) => section.id),
      ),
      attention: new Set(
        settings
          ? SETTINGS_SECTIONS.filter(
              (section) => getSectionStatus(section.id, settings) === "warning",
            ).map((section) => section.id)
          : [],
      ),
    });
  }, [settings, dirtySections, unsavedPanels]);
  useEffect(() => () => publishSettingsNavStatus(null), []);

  // Demo mode locks the settings forms read-only, but the storage section
  // owns the Media Library — a browse surface that must stay interactive
  // (open, search, filter, preview) even in demo. That page applies its own
  // read-only treatment to just the storage config form, so exclude it from
  // the blanket lock here.
  const section = settingsSectionFromPath(splitLocalePath(pathname).rest);
  // The business's settings apply at every branch: an account limited to some
  // branches reads them, and the settings API refuses its changes (Q1).
  const wholeBusinessOnly = branchLimited && section !== null && !NOT_BUSINESS_SETTINGS.has(section);
  // Invoice templates is a gallery, not a form: its tabs, Edit and Preview stay
  // open, and the manager switches off what writes itself (demo, branch-limited).
  const locked = (isDemoMode && section !== "storage" && section !== "invoices") || wholeBusinessOnly;

  return (
    // Settings pages sit centred in the column beside the settings menu; the
    // back office's other form pages keep their gutter-aligned `office:mx-0`.
    <PageShell width={settingsPageWidth(splitLocalePath(pathname).rest)} className="office:mx-auto">
      {isDemoMode && (
        <WarningBanner icon={LockKeyhole} title={t("demoMode")} className="mb-4">
          {demoModeMessage}
        </WarningBanner>
      )}
      {wholeBusinessOnly && (
        <WarningBanner icon={LockKeyhole} title={t("wholeBusinessOnly.title")} className="mb-4">
          {t("wholeBusinessOnly.message")}
        </WarningBanner>
      )}
      <fieldset
        disabled={locked}
        className={cn(
          "min-w-0 space-y-4 border-0 p-0",
          locked && "opacity-75",
        )}
      >
        {children}
      </fieldset>
    </PageShell>
  );
}
