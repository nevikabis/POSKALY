"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import Link from "@/components/language/link";
import { useShell } from "@/components/shell/shell-provider";
import { SETTINGS_SECTION_LABELS, breadcrumbFor, type Crumb } from "@/lib/navigation/breadcrumb";
import { moduleKeyForPath, visibleModules } from "@/lib/navigation/modules";
import { SETTINGS_NAV, canAccessNav, visibleNavGroups, type NavFeature } from "@/lib/navigation/nav";
import { cn } from "@/lib/utils";

/**
 * The top bar's breadcrumb (D-502, docs/web-glow-up/DESIGN.md §5.3, B8): module › group › page › what lies below
 * it, from the address and the menu the person is offered (the rail's own modules), in the menu's own words (a
 * Settings page in the Settings menu's). The last part is ink and not a link; the others are Ink 3 links. A part
 * that says what the one before it said ("Restaurant › Restaurant") shows once. A word with no translation is
 * spelled out from its key, never shown as the key. Nothing shows for an address outside the menu.
 */

/** "restaurantQrCodes" as words, for a label nobody has translated yet: "Restaurant qr codes". */
function spelledOut(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
export function HeaderBreadcrumb({
  basePath,
  permissions,
  hiddenFeatures,
  className,
}: {
  /** The shop's own spelling of the address (no locale). */
  basePath: string;
  permissions: readonly string[];
  hiddenFeatures?: readonly NavFeature[];
  className?: string;
}) {
  const t = useTranslations();
  // The business's type decides Manage's landing page, which the module crumb links to (modules.ts).
  const industry = useShell().industry;
  const crumbs = React.useMemo(() => {
    const groups = visibleNavGroups(permissions, undefined, hiddenFeatures);
    const modules = visibleModules(groups, { settings: canAccessNav(permissions, SETTINGS_NAV.permission), industry });
    const found = breadcrumbFor(basePath, modules);
    if (found.length > 0) return found;
    // A page the menu hides from this person still names its module.
    const key = moduleKeyForPath(basePath);
    return key ? ([{ kind: "module", key }] as Crumb[]) : [];
  }, [basePath, permissions, hiddenFeatures, industry]);

  if (crumbs.length === 0) return null;

  const words = (crumb: Crumb): string => {
    const has = (key: string) => (t.has(key) ? t(key) : null);
    switch (crumb.kind) {
      case "module":
        return (crumb.nameKey ? has(crumb.nameKey) : null) ?? has(`glowUp.modules.${crumb.key}`) ?? spelledOut(crumb.key);
      case "group":
      case "entry":
        return has(`nav.${crumb.key}`) ?? spelledOut(crumb.key);
      case "settings": {
        // The Settings menu's own label, so the crumb and the menu item never differ.
        const section = SETTINGS_SECTION_LABELS[crumb.id];
        return has(section.labelKey) ?? section.defaultLabel;
      }
      case "standalone":
        return has(`glowUp.crumbs.${crumb.key}`) ?? spelledOut(crumb.key);
      case "segment":
        return spelledOut(crumb.segment);
      default:
        return has(`glowUp.crumbs.${crumb.kind}`) ?? spelledOut(crumb.kind);
    }
  };
  // A part that repeats the next one's words is left out: the later one links deeper.
  const shown = crumbs.filter((crumb, index) => index === crumbs.length - 1 || words(crumb) !== words(crumbs[index + 1]!));

  return (
    <nav aria-label={t.has("glowUp.crumbs.label") ? t("glowUp.crumbs.label") : "Breadcrumb"} className={cn("min-w-0", className)}>
      <ol className="flex min-w-0 items-center gap-1 text-small">
        {shown.map((crumb, index) => {
          const last = index === shown.length - 1;
          const href = "href" in crumb ? crumb.href : undefined;
          return (
            <li key={`${crumb.kind}-${index}`} className={cn("flex min-w-0 items-center gap-1", !last && "shrink-0")}>
              {index > 0 ? <ChevronRight aria-hidden className="size-3.5 shrink-0 text-ink-3 rtl:rotate-180" /> : null}
              {href && !last ? (
                <Link
                  prefetch={false}
                  href={href}
                  className="truncate rounded-sm text-ink-3 outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring-soft"
                >
                  {words(crumb)}
                </Link>
              ) : (
                <span aria-current={last ? "page" : undefined} className={cn("truncate", last ? "font-medium text-foreground" : "text-ink-3")}>
                  {words(crumb)}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
