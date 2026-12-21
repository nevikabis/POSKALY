import type { CSSProperties } from "react";
import { type Locale } from "@/config/i18n.config";
import { setRequestLocale } from "next-intl/server";
import { requireSession } from "@/lib/access/page-guard";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { SidebarProvider, SidebarInset } from "@/components/ui/sidebar";
import { DashboardSidebarHost } from "@/components/layout/dashboard-sidebar-host";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { HeaderToolsSlotProvider } from "@/components/layout/header-tools-slot";
import { SidebarStateSync } from "@/components/layout/sidebar-state-sync";
import { StaffSurface } from "@/components/layout/staff-surface";
import { SectionNavProvider } from "@/components/layout/sidebar-section-nav";
import { DemoModeBanner } from "@/components/layout/demo-mode-banner";
import { NotificationDrawer } from "@/components/layout/notification-drawer";
import { DaySummaryDialog } from "@/components/layout/day-summary-dialog";
import { DAY_SUMMARY_PERMISSIONS } from "@/lib/dashboard/day-summary-access";
import { InstallAppButton } from "@/components/pwa/install-app-button";
import { SettingsSidebarNav } from "@/components/settings/settings-sidebar-nav";
import { TillLink } from "@/components/pos/till-link";
import { appShellData } from "@/lib/access/app-shell";
import { getBusinessType } from "@/lib/business-type";
import { openBusinessTypeFeatures } from "@/lib/business-type/nav";
import { ShellIndustryProvider } from "@/components/shell/shell-provider";
import { hasPermission } from "@/lib/access/permissions";
import { SETTINGS_NAV, canAccessNav } from "@/lib/navigation/nav";
import packageJson from "@/package.json";
import { WorkingBranchSwitcher } from "@/components/layout/working-branch-switcher";
import { AppSettingsProvider, type InitialAppSettings } from "@/providers/app-settings-provider";
import { getPublicSettingsPayload } from "@/lib/settings/public-settings";

interface LayoutProps {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}

/** The rail is 4.5rem; with the module sidebar beside it, 19.75rem in all (the inset frame adds its 8px padding). */
const SIDEBAR_SIZES = { "--sidebar-width": "19.75rem", "--sidebar-width-icon": "4.5rem" } as CSSProperties;

/**
 * The one shell every signed-in screen wears: the sidebar (its entries cut to
 * the account's permissions, lib/navigation/nav.ts), the header, and the
 * page. `requireSession` sends a visitor to sign in; each page then calls
 * `requirePermission` with its own key — the same memoised session read.
 *
 * Slots a later session fills: the header's `tillLink` (the till icon) and
 * `actions`, and the sidebar's `counts`.
 */
export default async function AppLayout({ children, params }: LayoutProps) {
  const { locale } = await params;
  setRequestLocale(locale);

  const session = await requireSession(locale);
  const user = {
    name: session.user.name,
    email: session.user.email,
    image: session.user.image || undefined,
  };
  // G7: the working branch, offered to someone who works at more than one.
  // Settings → Accounting can take the accountant's pages out of the menu.
  const [{ branches, workingBranch, hiddenFeatures }, industry, features, { data: publicSettings }] = await Promise.all([
    appShellData(session.user),
    getBusinessType(),
    openBusinessTypeFeatures(),
    getPublicSettingsPayload(),
  ]);
  // PSY-014: the shell's brand spot (rail, folded rail, phone menu) draws from the public settings. The root layout mounts the
  // provider with no seed, so on a reload the rail first had no logo and drew the initial of a default name until the client's
  // fetch of /api/settings/public came back. Seeded here, on the server, the logo address is in the first HTML and the provider
  // is not "loading": a logo's spot stays empty until the picture arrives, and the letter only shows for a shop with none.
  const shellSettings: InitialAppSettings = {
    storeName: publicSettings.storeName,
    storeEmail: publicSettings.storeEmail,
    storePhone: publicSettings.storePhone,
    storeAddress: publicSettings.storeAddress,
    defaultCurrency: publicSettings.defaultCurrency,
    country: publicSettings.country,
    timezone: publicSettings.timezone,
    defaultLanguage: publicSettings.defaultLanguage,
    supportedLanguages: publicSettings.supportedLanguages,
    logoUrl: publicSettings.logoUrl,
    darkModeLogoUrl: publicSettings.darkModeLogoUrl,
    faviconUrl: publicSettings.faviconUrl,
    logoVectorUrl: publicSettings.logoVectorUrl,
    darkModeLogoVectorUrl: publicSettings.darkModeLogoVectorUrl,
    faviconVectorUrl: publicSettings.faviconVectorUrl,
  };

  return (
    // The business type reaches the rail (Manage's icon and order) as well as the pages.
    <AppSettingsProvider initialSettings={shellSettings}>
    <ShellIndustryProvider industry={industry} openFeatures={features}>
    {/* Web glow-up (D-502): the rail and the module sidebar beside it; a record page may put its tabs in the sidebar's panel. */}
    <SectionNavProvider>
    <SidebarProvider style={SIDEBAR_SIZES}>
      <SidebarStateSync />
      {/* The back office and the web till wear the business's accent; the customer pages its brand colour. */}
      <StaffSurface />
      {/* The till takes the whole screen; elsewhere the sidebar, a chunk of its own (D-266). */}
      <DashboardSidebarHost
        locale={locale as Locale}
        user={user}
        permissions={session.user.permissions}
        hiddenFeatures={hiddenFeatures}
        // Shown in the main menu's place while a settings page is open.
        settingsMenu={<SettingsSidebarNav permissions={session.user.permissions} hiddenFeatures={hiddenFeatures} />}
        // The release, for whoever runs the business's settings; read here on
        // the server, so the browser gets the one string, and no one else
        // gets it at all.
        appVersion={
          canAccessNav(session.user.permissions, SETTINGS_NAV.permission)
            ? packageJson.version
            : undefined
        }
      />
      {/* No header height while the header is away (the till's rail holds its tools). */}
      <SidebarInset className="[--dashboard-header-height:3.5rem] has-[header[data-tools-away]]:[--dashboard-header-height:0rem]">
        {isDemoModeEnabled() ? <DemoModeBanner /> : null}
        {/* A page may take the header's tools (the till's rail does). */}
        <HeaderToolsSlotProvider>
          <DashboardHeader
            user={user}
            locale={locale as Locale}
            permissions={session.user.permissions}
            hiddenFeatures={hiddenFeatures}
            // T1: the till button, for whoever may use the register.
            tillLink={hasPermission(session.user.permissions, "pos.access") ? <TillLink /> : null}
            actions={
              branches.length > 1 ? (
                <WorkingBranchSwitcher branches={branches} current={workingBranch} />
              ) : null
            }
            // The day at a glance, for whoever may read a report it sums up.
            summary={hasPermission(session.user.permissions, DAY_SUMMARY_PERMISSIONS) ? <DaySummaryDialog /> : null}
            drawers={
              <>
                {/* N1: offered only where the browser can install the app. */}
                <InstallAppButton />
                <NotificationDrawer locale={locale as Locale} />
              </>
            }
          />
          {/* A phone keeps 16px of edge (24px from the tablet up, 32px from 1440 wide), so the page has room. The edge is one
              variable: a screen that fills the panel cancels exactly it with `-m-[var(--page-gutter)]`. */}
          <main data-slot="page-content" className="isolate flex-1 min-w-0 space-y-8 overflow-x-clip p-[var(--page-gutter)] [--page-gutter:1rem] sm:[--page-gutter:1.5rem] min-[1440px]:[--page-gutter:2rem]">
            {children}
          </main>
        </HeaderToolsSlotProvider>
      </SidebarInset>
    </SidebarProvider>
    </SectionNavProvider>
    </ShellIndustryProvider>
    </AppSettingsProvider>
  );
}
