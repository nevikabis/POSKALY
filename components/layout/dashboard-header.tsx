"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import Link from "@/components/language/link";
import {
  useRouter,
  usePathname,
  useSelectableLocales,
  withCurrentQuery,
} from "@/hooks/use-locale-navigation";
import { SearchModal } from "@/components/common/search-modal";
import { BriefcaseBusiness } from "@/components/icons/i/briefcase-business";
import { Settings } from "@/components/icons/i/settings";
import { UserRound } from "@/components/icons/i/user-round";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { PreferencesDrawer } from "@/components/layout/preferences-drawer";
import { HeaderAccountMenu } from "@/components/layout/account-menu";
import { BackToDashboardLink } from "@/components/layout/back-to-dashboard-link";
import { useHeaderToolsSlot } from "@/components/layout/header-tools-slot";
import { BackTrailRecorder, HeaderBackButton } from "@/components/layout/header-back-button";
import { HeaderBreadcrumb } from "@/components/layout/header-breadcrumb";
import { localeConfig, type Locale } from "@/config/i18n.config";
import { FlagIcon } from "@/components/ui/flag-icon";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { cn } from "@/lib/utils";
import { confirmLeaveSettings } from "@/components/settings/settings-leave-check";
import { SETTINGS_NAV, canAccessNav, visibleNavGroups, type NavFeature } from "@/lib/navigation/nav";
import { isFullscreenPath } from "@/lib/navigation/fullscreen-paths";
import { HOME_PATH, backFallbackHref } from "@/lib/navigation/back-trail";

interface DashboardHeaderProps {
  user: {
    name: string;
    email: string;
    image?: string;
  };
  locale: Locale;
  /** The signed-in user's permissions: the Settings link and the search follow them. */
  permissions: readonly string[];
  /** The parts of the menu the business switched off: the search leaves them out too. */
  hiddenFeatures?: readonly NavFeature[];
  /**
   * What sits between the language picker and the Settings gear: the
   * notifications drawer, once it exists. Nothing by default.
   */
  drawers?: React.ReactNode;
  /**
   * Today's summary, just before the drawers; on the till, while its rail
   * holds the tools, after the toolbar's shortcuts button instead. Nothing
   * by default.
   */
  summary?: React.ReactNode;
  /**
   * The till's icon, just before the language picker; left out on the till
   * itself. Nothing by default.
   */
  tillLink?: React.ReactNode;
  /**
   * Buttons just before the till icon (the working-branch switcher); the
   * till itself shows "Back to dashboard" centred instead. Nothing by default.
   */
  actions?: React.ReactNode;
}

export function DashboardHeader({
  user,
  locale,
  permissions,
  hiddenFeatures,
  drawers,
  summary,
  tillLink,
  actions,
}: DashboardHeaderProps) {
  const t = useTranslations();
  const router = useRouter();
  const pathname = usePathname();

  const basePath = React.useMemo(() => {
    const prefix = `/${locale}`;
    if (pathname?.startsWith(prefix)) {
      const stripped = pathname.slice(prefix.length);
      return stripped.length ? stripped : "/";
    }
    return pathname;
  }, [pathname, locale]);

  const isFullscreenPage = isFullscreenPath(basePath);
  // Set while the till's rail holds the tools; the header then leaves them out. Today's
  // summary goes to the till's toolbar meanwhile, when the toolbar offers it a place.
  const { slot: toolsSlot, toolbarSlot, setAccountNoteSlot } = useHeaderToolsSlot();
  const canOpenSettings = canAccessNav(permissions, SETTINGS_NAV.permission);
  // A fresh tab has no earlier page: the arrow then goes up to the closest
  // menu entry this user is offered.
  const backFallback = React.useMemo(
    () => backFallbackHref(basePath, visibleNavGroups(permissions, undefined, hiddenFeatures)),
    [basePath, permissions, hiddenFeatures],
  );

  const handleLocaleChange = async (newLocale: Locale) => {
    if (!pathname) return;
    const currentPrefix = `/${locale}`;
    const newPathname = pathname.startsWith(currentPrefix)
      ? pathname.replace(currentPrefix, `/${newLocale}`)
      : `/${newLocale}${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
    // A push is no link click, so a settings page with unsaved edits is
    // asked here rather than by its own link guard.
    if (!(await confirmLeaveSettings(newPathname))) return;
    router.push(withCurrentQuery(newPathname));
  };

  const currentLocaleConfig = localeConfig[locale];
  const selectableLocales = useSelectableLocales(locale);

  const languageOptions = React.useMemo(
    () =>
      selectableLocales.map((loc) => {
        const cfg = localeConfig[loc];
        return {
          value: loc,
          label: cfg.nativeName,
          // Match by English name too, so "german" finds "Deutsch".
          keywords: `${cfg.name} ${loc}`,
          icon: <FlagIcon countryCode={cfg.countryCode} size={20} />,
        };
      }),
    [selectableLocales],
  );

  const languageTool = (
    <SearchableSelect
      options={languageOptions}
      value={locale}
      onValueChange={(loc) => void handleLocaleChange(loc as Locale)}
      searchPlaceholder={t("common.selectLanguage")}
      align="end"
      contentClassName="w-56"
      trigger={
        <Button
          variant="quiet"
          size="icon"
          aria-label={t("common.selectLanguage")}
          title={t("common.selectLanguage")}
        >
          <FlagIcon countryCode={currentLocaleConfig.countryCode} size={18} />
        </Button>
      }
    />
  );

  // Web glow-up (D-502): Settings lives on the rail; the gear stays only where there is no rail (the till).
  const settingsTool = canOpenSettings && isFullscreenPage ? (
    <Button
      asChild
      variant="quiet"
      size="icon"
    >
      <Link
        href={SETTINGS_NAV.href}
        aria-label={t("common.settings")}
        title={t("common.settings")}
      >
        <Settings className="h-5 w-5" />
      </Link>
    </Button>
  ) : null;

  // The account menu lives in the sidebar's foot; the till has no
  // sidebar, so it keeps one here.
  const accountTool = isFullscreenPage ? (
    <HeaderAccountMenu
      locale={locale}
      user={user}
      links={[
        { href: "/profile", label: t("common.profile"), Icon: UserRound },
        // HRM (P32): one's own shifts, hours and leave, while HR is on.
        ...(hiddenFeatures && !hiddenFeatures.includes("hr") ? [{ href: "/my-work", label: t("hr.common.pages.myWork.title"), Icon: BriefcaseBusiness }] : []),
        ...(canOpenSettings
          ? [{ href: SETTINGS_NAV.href, label: t("common.settings"), Icon: Settings }]
          : []),
      ]}
    />
  ) : null;

  // Language, notifications, settings and the account menu: in the header, or under the
  // till's rail categories when the rail gives them a place (components/layout/header-tools-slot.tsx),
  // each named there like the categories above it; the till offers no language picker there.
  const tools = toolsSlot ? (
    <>
      {/* Today's summary sits in the till's toolbar, after its shortcuts; the rail only takes it without one. */}
      {summary ? (
        toolbarSlot ? (
          createPortal(summary, toolbarSlot)
        ) : (
          <RailToolRow label={t.has("daySummary.title") ? t("daySummary.title") : "Today's summary"}>{summary}</RailToolRow>
        )
      ) : null}
      {/* No bell or gear in the rail: the account menu has Notifications and Settings. */}
      {accountTool ? (
        <RailToolRow label={user.name} note={<span ref={setAccountNoteSlot} className="contents" />}>
          {accountTool}
        </RailToolRow>
      ) : null}
    </>
  ) : (
    <>
      {languageTool}
      {summary}
      {drawers}
      {settingsTool}
      {accountTool}
    </>
  );

  return (
    // While the till's rail holds the tools and the way back, the header has nothing left to
    // show: it stays mounted (⌘K search, the back trail) but hidden, and the app layout gives the
    // page its height back (it reads `data-tools-away`).
    <header
      data-tools-away={toolsSlot ? "" : undefined}
      className={cn(
        // Dashboard navigation is chrome, not content: printing a receipt (or
        // any dashboard screen) should produce the page, not the shell.
        // Web glow-up (D-502, DESIGN §5.3): 56px inside the content panel, the panel itself clips its top corners (POS-059).
        "sticky top-0 z-40 grid h-14 shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 transition-[width,height] ease-linear print:hidden sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:px-4",
        isFullscreenPage
          ? "bg-card"
          : "border-b border-border bg-background",
        // Last, so the merge keeps it over `grid`.
        toolsSlot && "hidden",
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {/* The till has no sidebar, so nothing for the trigger to open. */}
        {isFullscreenPage ? null : <SidebarTrigger className="size-9 text-ink-2" />}
        <React.Suspense fallback={null}>
          <BackTrailRecorder path={basePath} />
        </React.Suspense>
        {/* Web glow-up (D-502): the breadcrumb says where the page is; on a phone (no room for it) and on the
            till the arrow still goes back to the page this one was opened from. The dashboard is the top. */}
        {basePath === HOME_PATH ? null : (
          <div className={cn(!isFullscreenPage && "md:hidden")}>
            <HeaderBackButton fallbackHref={backFallback} />
          </div>
        )}
        {isFullscreenPage ? null : (
          <HeaderBreadcrumb
            basePath={basePath}
            permissions={permissions}
            hiddenFeatures={hiddenFeatures}
            className="hidden min-w-0 truncate lg:block"
          />
        )}
      </div>

      <div className="hidden items-center justify-center gap-2 justify-self-center sm:flex">
        {/* The till's rail carries the same link while it takes the tools. */}
        {isFullscreenPage && !toolsSlot ? <BackToDashboardLink /> : null}
      </div>

      <div className="flex min-w-0 items-center justify-end gap-1.5">
        {/* Search or jump to… (Ctrl K): first on the right (Miro M19: only the useful tools). */}
        <SearchModal permissions={permissions} hiddenFeatures={hiddenFeatures} />
        {/* The working-branch switcher sits beside the till icon. */}
        {isFullscreenPage || !actions ? null : (
          <div className="hidden items-center gap-2 sm:flex">{actions}</div>
        )}
        {/* The till's own link has no use on the till itself. */}
        {isFullscreenPage ? null : tillLink}

        {toolsSlot ? createPortal(tools, toolsSlot) : tools}

        {/* The viewer's own preferences, opened from the account menu;
            nothing in it is business-wide. */}
        <PreferencesDrawer locale={locale} />
        {/* While the rail holds the tools the bell has no place there, yet its drawer must stay
            mounted for the account menu's Notifications to open it: kept here, in the hidden header. */}
        {toolsSlot ? drawers : null}
      </div>
    </header>
  );
}

/**
 * One of the header's tools in the till's rail: its round button, and
 * its name while the rail is open (the rail marks itself `data-open`). The
 * name opens what the button opens: a menu opens on pointer down (the account
 * menu), a popover, a drawer or a link on click. With two buttons in a row
 * (the install offer beside the notifications), the name is the last one's.
 */
function RailToolRow({ label, note, children }: { label: string; note?: React.ReactNode; children: React.ReactNode }) {
  const openTool = (event: React.MouseEvent<HTMLDivElement>) => {
    // A click inside the tool's own menu (portaled to the body) still bubbles here through React:
    // pressing the button again would close that menu, so nothing in it could be picked.
    if (!event.currentTarget.contains(event.target as Node)) return;
    if ((event.target as HTMLElement).closest("[data-slot=button]")) return;
    const buttons = event.currentTarget.querySelectorAll<HTMLElement>("[data-slot=button]");
    const button = buttons[buttons.length - 1];
    if (!button) return;
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" }));
    button.click();
  };
  return (
    // The name is a pointer's shortcut to the button beside it; keyboards and screen readers use the button.
    // TILL (owner, 26 Nov): its name as a tooltip too, for the slim rail (Tables), which shows the buttons alone.
    <div onClick={openTool} title={label} data-rail-tool="" className="flex w-full cursor-pointer items-center gap-3 text-sm font-medium text-foreground/80 transition-colors hover:text-foreground">
      {children}
      <span data-rail-label="" className="flex min-w-0 flex-1 flex-col opacity-0 transition-opacity duration-150 group-data-[open=true]/rail:opacity-100 group-has-[:focus-visible]/rail:opacity-100">
        <span aria-hidden className="truncate">
          {label}
        </span>
        {/* A line under the name for the page to fill (the account's: the till's register). */}
        {note}
      </span>
    </div>
  );
}
