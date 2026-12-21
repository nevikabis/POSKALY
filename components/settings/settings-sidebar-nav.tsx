"use client";

import * as React from "react";
import { settingsLabelKeyForType, settingsSectionHiddenForType, settingsTypeOf } from "./settings-types";
import { useLocale, useTranslations } from "next-intl";
import { Search } from "@/components/icons/i/search";
import Link from "@/components/language/link";
import { Input } from "@/components/ui/input";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { usePathname } from "@/hooks/use-locale-navigation";
import { splitLocalePath } from "@/lib/i18n/locale-prefix";
import { hasPermission } from "@/lib/access/permissions";
import { useAppSettings } from "@/stores/app-settings";
import { scrollInMenu } from "@/lib/scroll-in-menu";
import { cn } from "@/lib/utils";
import {
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
  settingsSectionFromPath,
} from "./settings-sections";
import { useSettingsNavStatus } from "./settings-nav-status";

/**
 * The dashboard sidebar's menu while a settings page is open: the settings
 * sections take the main menu's place under a search box and the way back to
 * the dashboard (as Cloudflare puts "Back to Domains" under its search).
 *
 * Rendered by the `(app)` layout into the sidebar's `settingsMenu` slot, so it
 * reads its own surroundings — the page, the rail state, the viewer's sidebar
 * colour — rather than being handed them. An entry the account cannot open
 * (no `settings.<section>` key) is left out.
 *
 * B8: the current section scrolls into view when the page opens and on every change of section (a menu of 33 entries
 * is longer than its panel, and the current one sat below the fold); the sticky search box does not cover it.
 *
 * Every entry is a plain link. Unsaved edits are the settings provider's to
 * guard (`useUnsavedChangesGuard`) — it holds any link click on the page while
 * there are some.
 */
export function SettingsSidebarNav({ permissions, hiddenFeatures = [] }: { permissions: readonly string[]; hiddenFeatures?: readonly string[] }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const locale = useLocale();
  const pathname = usePathname();
  const { isMobile, setOpenMobile, state: sidebarState } = useSidebar();
  const { navColor, rtl } = useAppSettings();
  const { dirty, attention } = useSettingsNavStatus();
  const [query, setQuery] = React.useState("");
  const activeRef = React.useRef<HTMLAnchorElement | null>(null);

  const activeSectionId = settingsSectionFromPath(splitLocalePath(pathname).rest) ?? "general";
  const isApparent = navColor === "apparent";
  const isRTL = locale === "ar" || rtl;
  const isIconCollapsed = !isMobile && sidebarState === "collapsed";

  React.useEffect(() => {
    // The menu's own list moves, not the page; clear of the sticky search box (about 60px).
    scrollInMenu(activeRef.current, 80);
  }, [activeSectionId]);

  // On a phone this menu is a drawer over the page, so picking a section
  // closes it — also when the unsaved-changes prompt holds the pick, which
  // then opens over the page rather than over the drawer.
  const closeDrawer = () => {
    if (isMobile) setOpenMobile(false);
  };

  // The rail hides the search box, so it does not filter by it either — a
  // query typed before collapsing would leave icons missing with no way to
  // see why.
  const normalizedQuery = isIconCollapsed ? "" : query.trim().toLowerCase();
  const groups: Array<{
    id: keyof typeof SETTINGS_GROUPS;
    sections: Array<(typeof SETTINGS_SECTIONS)[number] & { label: string }>;
  }> = [];
  for (const section of SETTINGS_SECTIONS) {
    if (!hasPermission(permissions, section.permission)) continue;
    if (section.feature && hiddenFeatures.includes(section.feature)) continue;
    // Posmic D-846, D-854: a hotel's and a restaurant's menu names some sections in its words and leaves some out (settings-types.ts).
    const industry = settingsTypeOf(hiddenFeatures);
    if (settingsSectionHiddenForType(section.id, industry, hiddenFeatures)) continue;
    const typeLabelKey = settingsLabelKeyForType(section.id, industry);
    const label = typeLabelKey ? tSafe(typeLabelKey, tSafe(section.labelKey, section.defaultLabel)) : tSafe(section.labelKey, section.defaultLabel);
    if (normalizedQuery && !label.toLowerCase().includes(normalizedQuery)) {
      continue;
    }
    // Sections of one group are contiguous in the registry.
    const last = groups[groups.length - 1];
    if (last?.id === section.group) last.sections.push({ ...section, label });
    else groups.push({ id: section.group, sections: [{ ...section, label }] });
  }

  const unsavedLabel = tSafe("admin.settings.unsaved", "Unsaved");
  const attentionLabel = tSafe("admin.settings.needsAttention", "Needs attention");

  // The collapsed icon rail has no room for labels, so each entry names
  // itself on hover instead.
  const withTooltip = (label: string, button: React.ReactElement) =>
    isIconCollapsed ? (
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent side={isRTL ? "left" : "right"} sideOffset={10}>
          {label}
        </TooltipContent>
      </Tooltip>
    ) : (
      button
    );

  const railButtonClass =
    "group-data-[collapsible=icon]:h-9 group-data-[collapsible=icon]:w-full group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:rounded-md";

  return (
    <>
      {/* Pinned over the sections as they scroll: the search box, then a rule. Web glow-up (D-502): the way
          back out is the rail's, so the old "Back to dashboard" row is gone. */}
      <div className="sticky top-0 z-10 mb-1 flex flex-col gap-2 bg-sidebar">
        <SidebarGroup className="pb-1 group-data-[collapsible=icon]:hidden">
          <SidebarGroupContent>
            <div className="relative">
              <Search
                className={cn(
                  "pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2",
                  isApparent ? "text-white/70" : "text-muted-foreground",
                )}
              />
              <Input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={tSafe("admin.settings.search", "Search settings")}
                aria-label={tSafe("admin.settings.search", "Search settings")}
                className={cn(
                  "h-9 rounded-button border-border-strong ps-8 text-small shadow-none md:text-small",
                  isApparent
                    ? "border-white/25 bg-white/10 text-white placeholder:text-white/60 focus-visible:border-white/50 focus-visible:ring-white/25 dark:bg-white/10"
                    : "bg-card",
                )}
              />
            </div>
          </SidebarGroupContent>
        </SidebarGroup>
        <div
          role="separator"
          className={cn(
            "mx-2 mt-1 h-px shrink-0 group-data-[collapsible=icon]:mx-1",
            isApparent ? "bg-white/20" : "bg-border",
          )}
        />
      </div>

      {groups.length === 0 ? (
        <p
          className={cn(
            "px-4 py-2 text-small group-data-[collapsible=icon]:hidden",
            isApparent ? "text-white/70" : "text-muted-foreground",
          )}
        >
          {tSafe("admin.settings.noResults", "No settings found")}
        </p>
      ) : (
        groups.map((group) => {
          const groupMeta = SETTINGS_GROUPS[group.id];
          return (
            <SidebarGroup
              key={group.id}
              className="py-0 group-data-[collapsible=icon]:px-1 group-data-[collapsible=icon]:py-1"
            >
              <SidebarGroupLabel
                className={cn(
                  "mb-0.5 px-3 text-caption font-normal group-data-[collapsible=icon]:hidden",
                  isApparent ? "text-white/60" : "text-ink-3",
                )}
              >
                {tSafe(groupMeta.labelKey, groupMeta.defaultLabel)}
              </SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu className="gap-0.5 group-data-[collapsible=icon]:items-center group-data-[collapsible=icon]:gap-1">
                  {group.sections.map((section) => {
                    const Icon = section.icon;
                    const isActive = section.id === activeSectionId;
                    const isDirty = dirty.has(section.id);
                    const needsAttention = !isDirty && attention.has(section.id);
                    const state = isDirty
                      ? unsavedLabel
                      : needsAttention
                        ? attentionLabel
                        : null;

                    return (
                      <SidebarMenuItem
                        key={section.id}
                        className="group-data-[collapsible=icon]:w-full"
                      >
                        {withTooltip(
                          state ? `${section.label} · ${state}` : section.label,
                          <SidebarMenuButton
                            asChild
                            size="sm"
                            isActive={isActive}
                            className={cn(
                              // Web glow-up (DESIGN §5.2): the module sidebar's item: a white pill with the icon in the accent.
                              "h-auto min-h-9 gap-2.5 rounded-control px-2.5 py-1 md:min-h-8 text-small leading-4 font-medium transition-colors",
                              railButtonClass,
                              isApparent
                                ? isActive
                                  ? "bg-white/20 text-white hover:bg-white/25"
                                  : "text-white/80 hover:bg-white/10 hover:text-white"
                                : isActive
                                  ? "bg-sidebar-accent font-semibold text-foreground shadow-e1 ring-1 ring-border-strong hover:bg-sidebar-accent [&_svg]:text-action-ink"
                                  : "text-ink-2 hover:bg-sidebar-accent/70 hover:text-foreground [&_svg]:text-ink-2",
                            )}
                          >
                            <Link
                              prefetch={false}
                              ref={isActive ? activeRef : undefined}
                              href={`/settings/${section.path}`}
                              onClick={closeDrawer}
                              // The sticky search box is about 60px tall: the scroll leaves room under it.
                              className="scroll-mt-20 scroll-mb-4"
                              aria-current={isActive ? "page" : undefined}
                            >
                              <span className="relative inline-flex shrink-0">
                                <Icon className="size-[18px] shrink-0" />
                                {state && (
                                  <span
                                    aria-hidden="true"
                                    className={cn(
                                      "absolute -end-1 -top-1 hidden size-2 rounded-full ring-2 group-data-[collapsible=icon]:block",
                                      "bg-status-warning ring-sidebar",
                                    )}
                                  />
                                )}
                              </span>
                              <span className="line-clamp-2 min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
                                {section.label}
                              </span>
                              {needsAttention && (
                                <span
                                  role="img"
                                  aria-label={attentionLabel}
                                  title={attentionLabel}
                                  className={cn(
                                    "size-2 shrink-0 rounded-full group-data-[collapsible=icon]:hidden",
                                    "bg-status-warning ring-2 ring-status-warning-line",
                                  )}
                                />
                              )}
                              {isDirty && (
                                <span
                                  className={cn(
                                    "shrink-0 rounded-full border border-status-warning-line bg-status-warning-soft px-1.5 py-0.5 text-micro leading-3 text-status-warning-ink group-data-[collapsible=icon]:hidden",
                                  )}
                                >
                                  {unsavedLabel}
                                </span>
                              )}
                            </Link>
                          </SidebarMenuButton>,
                        )}
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          );
        })
      )}
    </>
  );
}
