"use client";

import Link from "@/components/language/link";
import * as React from "react";
import { useTranslations } from "next-intl";
import { usePathname } from "@/hooks/use-locale-navigation";
import { Settings } from "@/components/icons/i/settings";
import { UserRound } from "@/components/icons/i/user-round";
import { BriefcaseBusiness } from "@/components/icons/i/briefcase-business";
import { Sidebar, useSidebar } from "@/components/ui/sidebar";
import { SidebarExpandedScope } from "@/components/layout/sidebar-expanded-scope";
import { cn } from "@/lib/utils";
import { useAppSettings, presetColors } from "@/stores/app-settings";
import { useAppSettings as usePublicAppSettings } from "@/providers/app-settings-provider";
import { screenImage } from "@/lib/branding/brand-image";
import { DEFAULT_STORE_NAME } from "@/config/branding.config";
import { AppImage } from "@/components/ui/app-image";
import {
  SidebarAccountMenu,
  type AccountMenuLink,
} from "@/components/layout/account-menu";
import { AppRail } from "@/components/layout/app-rail";
import { ModuleSidebar } from "@/components/layout/module-sidebar";
import { navIcon } from "@/components/layout/nav-icons";
import { pageIcon } from "@/components/layout/page-icons";
import { SectionNavPanel } from "@/components/layout/section-nav-panel";
import { useSectionNav } from "@/components/layout/sidebar-section-nav";
import { useHiddenNavFeatures } from "@/components/layout/use-hidden-nav-features";
import { useShell } from "@/components/shell/shell-provider";
import {
  SETTINGS_NAV,
  SETTINGS_PATH,
  canAccessNav,
  navLabelKey,
  visibleNavGroups,
  type NavCountKey,
  type NavEntry,
  type NavFeature,
} from "@/lib/navigation/nav";
import { activeLeaf, fallbackModule, moduleKeyForPath, visibleModules, type VisibleModule } from "@/lib/navigation/modules";


export interface DashboardSidebarProps {
  locale: string;
  /** The signed-in person, shown at the sidebar's foot as the account menu. */
  user: { name: string; email: string; image?: string };
  /** The signed-in user's permissions; the nav is filtered by them. */
  permissions: readonly string[];
  /** Live counts for entries that carry a `countKey`. */
  counts?: Partial<Record<NavCountKey, number>>;
  /** The parts of the menu the business switched off (Settings → Accounting's accountant tools). */
  hiddenFeatures?: readonly NavFeature[];
  /**
   * The settings menu that takes the main menu's place while a settings page
   * is open (the settings pages render it); without it the main menu stays.
   */
  settingsMenu?: React.ReactNode;
  /** The running release, shown under the module's pages — to whoever may open Settings. */
  appVersion?: string;
}

const NO_FEATURES_HIDDEN: readonly NavFeature[] = [];
const NO_COUNTS: Partial<Record<NavCountKey, number>> = {};

/** The running release at the panel's foot, for whoever may open Settings. */
function SidebarVersion({ appVersion }: { appVersion: string }) {
  const t = useTranslations();
  return (
    <p className="mx-3 shrink-0 border-t border-border px-1 pt-2 pb-3 text-micro font-normal tabular-nums text-ink-3">
      {t("admin.accountMenu.version", { version: `v${appVersion}` })}
    </p>
  );
}

/**
 * The dashboard's navigation (web glow-up, D-502, docs/web-glow-up/DESIGN.md §5): a labelled rail of
 * modules (POS, Overview, Manage, Products, Stock, Buy, Customers, Money, Team, Reports; Help and Settings at the
 * foot) and, beside it, the current module's pages. Both come from the menu the person is offered
 * (`visibleNavGroups`: permissions, the business's switches, modules and plan features), so nothing is
 * shown that the old tree did not show (K1). Folded (Ctrl+B), only the rail stays and each rail item opens its module's pages in the kit's
 * flyout card (owner, 26 Nov: `AppRail`'s `flyout`, the module's own sidebar content), except POS, which opens the till
 * (POS-095, D-818: the till has no menu, so no page may be filed under it). On a settings page the
 * settings menu takes the module list's place. PSY-007 (D3): the Create menu, the pinned pages, the trial card and the build
 * info are left out; Posify's own app version line stays. Every link is `prefetch={false}`: the tree holds dozens of
 * links, and Next's viewport prefetch rendered a `/_tree` partial for each on every page view.
 *
 * Mounted through ./dashboard-sidebar-host.tsx, which leaves it out of the full-screen pages (the till, the
 * kitchen display) and loads this module as a chunk of its own (D-266).
 */
export function DashboardSidebar({
  locale,
  user,
  permissions,
  counts,
  hiddenFeatures = NO_FEATURES_HIDDEN,
  settingsMenu,
  appVersion,
}: DashboardSidebarProps) {
  const t = useTranslations();
  const pathname = usePathname();
  const basePath = React.useMemo(() => {
    const prefix = `/${locale}`;
    if (pathname?.startsWith(prefix)) {
      const stripped = pathname.slice(prefix.length);
      return stripped.length ? stripped : "/";
    }
    return pathname;
  }, [pathname, locale]);
  const { navColor, presetColor, primaryColor, rtl } = useAppSettings();
  const { storeName, faviconUrl, faviconVectorUrl } = usePublicAppSettings();
  const { isMobile, setOpenMobile, state: sidebarState } = useSidebar();

  // Labels live at `nav.<key>` (a hotel's own words at `nav.<labelKey>`); a key without a translation shows its own name
  // rather than a raw dotted path.
  const tLabel = React.useCallback(
    (entry: Pick<NavEntry, "key" | "labelKey">) =>
      t.has(navLabelKey(entry)) ? t(navLabelKey(entry)) : entry.key,
    [t],
  );
  // A module's name lives at `glowUp.modules.<key>`; D-843: or at the key the business's type names it by (`nameKey`).
  const tModule = React.useCallback(
    (module?: Pick<VisibleModule, "key" | "nameKey">) =>
      !module ? "" : module.nameKey && t.has(module.nameKey) ? t(module.nameKey) : t.has(`glowUp.modules.${module.key}`) ? t(`glowUp.modules.${module.key}`) : module.key,
    [t],
  );
  // The panel's title: the module's name, but Manage is named by the business's type (POS-095: "Hotel or guest house").
  const tPanelTitle = React.useCallback(
    (module?: Pick<VisibleModule, "key" | "titleKey">) => (module?.titleKey && t.has(module.titleKey) ? t(module.titleKey) : tModule(module)),
    [t, tModule],
  );

  const hidden = useHiddenNavFeatures(hiddenFeatures);
  // POS-095: the business's type decides Manage's icon, title and the order of its sections (no access).
  const industry = useShell().industry;
  const navGroups = React.useMemo(() => visibleNavGroups(permissions, undefined, hidden), [permissions, hidden]);
  const canOpenSettings = React.useMemo(
    () => canAccessNav(permissions, SETTINGS_NAV.permission),
    [permissions],
  );
  const navCounts: Partial<Record<NavCountKey, number>> = counts ?? NO_COUNTS;

  const modules = React.useMemo(
    () => visibleModules(navGroups, { settings: canOpenSettings, industry }),
    [navGroups, canOpenSettings, industry],
  );

  // Settings open inside the dashboard: while one of its pages is showing, the settings menu takes the
  // module list's place.
  const underSettings = basePath === SETTINGS_PATH || basePath.startsWith(`${SETTINGS_PATH}/`);
  const foundLeaf = React.useMemo(() => activeLeaf(basePath, modules), [basePath, modules]);
  // A page of another module that lives under /settings (Manage's Queue settings) keeps its own module and item lit, not General settings.
  // Only a page this person's menu already lists counts, so what anyone can see or open is unchanged.
  const inOtherModule = underSettings && foundLeaf !== undefined && foundLeaf.module.key !== "settings" && foundLeaf.leaf.href.startsWith(`${SETTINGS_PATH}/`);
  const onSettings = underSettings && !inOtherModule;
  const showSettingsMenu = onSettings && settingsMenu !== undefined;

  // The module and page the person is on; elsewhere (the profile) Overview.
  const current = React.useMemo(() => {
    if (onSettings) return { module: modules.find((module) => module.key === "settings"), href: undefined };
    const found = foundLeaf;
    if (found) return { module: found.module, href: found.leaf.href };
    // A page the menu hides from this person (or the business switched off) still sits in its own module.
    const key = moduleKeyForPath(basePath);
    return { module: modules.find((candidate) => candidate.key === key), href: undefined };
  }, [basePath, foundLeaf, modules, onSettings]);
  const shownModule = current.module ?? fallbackModule(modules);

  // A record page with many tabs (a customer's) puts them in the panel, under a back button to its module page.
  const sectionNav = useSectionNav();
  const sectionNavShown = sectionNav !== null && !onSettings;
  const backLeaf = shownModule?.leaves.find((leaf) => leaf.href === current.href);
  const backPage = backLeaf ? tLabel(backLeaf) : tModule(shownModule);
  // The back link names the page it goes back to, as the menu does ("All customers", "Employees").
  const backLabel = backPage;

  // A module with one page (Overview) shows the rail alone on a desktop: no sidebar beside it (the phone's sheet keeps its list). Settings, a settings menu and
  // a record's section menu always keep the panel.
  // P3E (D-673): Overview with pinned pages keeps its panel (its pins are a section, not leaves).
  const railOnly =
    !!shownModule &&
    shownModule.key !== "settings" &&
    shownModule.sections.reduce((count, section) => count + section.entries.length, 0) === 1 &&
    !showSettingsMenu &&
    !sectionNavShown &&
    !isMobile;

  // A module whose pages ask for attention (a live count) carries a dot on the rail.
  const dots = React.useMemo(
    () =>
      new Set(
        modules
          .filter((module) => module.leaves.some((leaf) => leaf.countKey && (navCounts[leaf.countKey] ?? 0) > 0))
          .map((module) => module.key),
      ),
    [modules, navCounts],
  );

  // The rail's modules are solid (owner, 29 Nov); the module sidebar's pages are outline (owner, 30 Nov, POS-067). The current
  // one shows by its pill and accent either way.
  const renderRailIcon = React.useCallback((name: string, className: string) => {
    const Icon = navIcon(name);
    return <Icon className={className} filled aria-hidden />;
  }, []);
  const renderPageIcon = React.useCallback((name: string, className: string) => {
    const Icon = pageIcon(name);
    return <Icon className={className} aria-hidden />;
  }, []);

  // On a phone the menu is a sheet: going somewhere closes it.
  const closeOnPhone = React.useCallback(() => {
    if (isMobile) setOpenMobile(false);
  }, [isMobile, setOpenMobile]);

  // A record's section menu: the panel's content for the module the record belongs to (the docked panel and the folded rail's card alike).
  const sectionNavPanel =
    sectionNavShown && sectionNav ? (
      <SectionNavPanel
        registration={sectionNav}
        backHref={current.href ?? shownModule?.href ?? "/dashboard"}
        backLabel={backLabel}
        label={tModule(shownModule)}
        onNavigate={closeOnPhone}
      />
    ) : undefined;

  // RTL detection based on locale OR manual setting
  const isRTL = locale === "ar" || rtl;
  const sidebarSide = isRTL ? "right" : "left";

  // Settings → Appearance "brand-coloured sidebar": the rail on the business's colour.
  const isApparent = navColor === "apparent";
  // Prefer the live primary color so custom (non-preset) brand colors also drive the apparent rail; fall
  // back to the built-in preset hex.
  const presetColorHex =
    typeof primaryColor === "string" && primaryColor.trim()
      ? primaryColor
      : presetColors[presetColor]?.hex;
  // No bundled icon backs this up — an unconfigured favicon shows the business's initial, never this app's
  // own mark.
  // posify-cloud (SVG logos): an icon uploaded as an SVG is drawn from its vector.
  const currentFaviconUrl = screenImage(faviconUrl, faviconVectorUrl) ?? "";
  const brandStoreName =
    typeof storeName === "string" && storeName.trim() ? storeName : DEFAULT_STORE_NAME;

  // The signed-in person's own pages, offered by the account menu at the rail's foot.
  const showMyWork = !hidden.includes("hr");
  const accountLinks = React.useMemo<AccountMenuLink[]>(
    () => [
      { href: "/profile", label: t("common.profile"), Icon: UserRound },
      // HRM (P32): one's own shifts, hours and leave, while HR is on.
      ...(showMyWork ? [{ href: "/my-work", label: t("hr.common.pages.myWork.title"), Icon: BriefcaseBusiness }] : []),
      ...(canOpenSettings
        ? [{ href: SETTINGS_NAV.href, label: tLabel(SETTINGS_NAV), Icon: Settings }]
        : []),
    ],
    [canOpenSettings, showMyWork, t, tLabel],
  );

  const letterTile = (
    <span
      className={cn(
        "flex size-10 items-center justify-center rounded-tile text-title-3",
        isApparent ? "bg-white/20 text-white" : "bg-action text-action-foreground",
      )}
    >
      {brandStoreName.trim().charAt(0).toUpperCase()}
    </span>
  );

  const brand = (
    <Link
      prefetch={false}
      href="/dashboard"
      onClick={closeOnPhone}
      title={brandStoreName}
      className="flex size-10 items-center justify-center overflow-hidden rounded-tile outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft"
    >
      {/* The favicon when it loads; the business's initial on its colour otherwise (also when the picture fails). */}
      {currentFaviconUrl ? (
        <AppImage src={currentFaviconUrl} alt={brandStoreName} className="size-10 object-contain" width={40} height={40} fallback={letterTile} />
      ) : (
        letterTile
      )}
    </Link>
  );

  return (
    <Sidebar
      key={`dashboard-sidebar-${locale}-${sidebarSide}`}
      side={sidebarSide}
      variant="inset"
      collapsible="icon"
      // The rail alone (4.5rem) plus the inset frame's padding, in the gap and the panel.
      width={railOnly ? "5.5rem" : undefined}
      // Navigation is chrome, not content — keep it out of print output.
      className="print:hidden"
    >
      <div className="flex h-full min-h-0 w-full">
        <div
          className={cn("h-full shrink-0", isApparent && "rounded-card text-white")}
          style={isApparent && presetColorHex ? { backgroundColor: presetColorHex } : undefined}
        >
          <AppRail
            modules={modules}
            activeKey={current.module?.key}
            label={tModule}
            navLabel={t.has("admin.sidebar.modules") ? t("admin.sidebar.modules") : "Modules"}
            renderIcon={renderRailIcon}
            brand={brand}
            dots={dots}
            apparent={isApparent}
            // Folded: each item opens its module's pages in a card beside the rail (no version line there).
            folded={!isMobile && sidebarState === "collapsed"}
            // PSY-010: the card lists what the docked panel would list for the module: Settings is its menu (whichever page is open), the
            // module the person is in is its record's section menu while one shows, every other module its pages (all open, none folded).
            flyout={(module, { close }) => (
              <SidebarExpandedScope>
                <ModuleSidebar
                  module={module}
                  title={tPanelTitle(module)}
                  activeHref={module.key === current.module?.key ? current.href : undefined}
                  label={tLabel}
                  renderIcon={renderPageIcon}
                  counts={navCounts}
                  replacement={module.key === "settings" ? settingsMenu : module.key === current.module?.key ? sectionNavPanel : undefined}
                  collapsible={false}
                  onNavigate={close}
                />
              </SidebarExpandedScope>
            )}
            onNavigate={closeOnPhone}
            account={
              <div className="w-full pt-1">
                <SidebarAccountMenu
                  locale={locale}
                  user={user}
                  links={accountLinks}
                  isApparent={isApparent}
                  isRTL={isRTL}
                  isIconCollapsed
                />
              </div>
            }
          />
        </div>
        {railOnly ? null : (
        <div className="flex min-w-0 flex-1 flex-col group-data-[collapsible=icon]:hidden">
          <ModuleSidebar
            module={shownModule}
            title={tPanelTitle(shownModule)}
            activeHref={current.href}
            label={tLabel}
            renderIcon={renderPageIcon}
            counts={navCounts}
            replacement={showSettingsMenu ? settingsMenu : sectionNavPanel}
            onNavigate={closeOnPhone}
          />
          {appVersion ? <SidebarVersion appVersion={appVersion} /> : null}
        </div>
        )}
      </div>
    </Sidebar>
  );
}
