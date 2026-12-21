"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import Link from "@/components/language/link";
import { useTranslations } from "next-intl";
import { Search } from "@/components/icons/i/search";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useHiddenNavFeatures } from "@/components/layout/use-hidden-nav-features";
import {
  SETTINGS_NAV,
  canAccessNav,
  navLabelKey,
  flattenNav,
  visibleNavGroups,
  type NavEntry,
  type NavFeature,
} from "@/lib/navigation/nav";

const NO_FEATURES_HIDDEN: readonly NavFeature[] = [];

/**
 * ⌘K: every page the user may open, by its name. Read from the navigation
 * config, so a session that adds a nav entry adds it here too.
 */
export function SearchModal({
  permissions,
  hiddenFeatures,
}: {
  permissions: readonly string[];
  /** The parts of the menu the business switched off: not offered here either. */
  hiddenFeatures?: readonly NavFeature[];
}) {
  const hidden = useHiddenNavFeatures(hiddenFeatures ?? NO_FEATURES_HIDDEN);
  const t = useTranslations();
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");

  const items = React.useMemo(() => {
    const entries: NavEntry[] = flattenNav(visibleNavGroups(permissions, undefined, hidden));
    if (canAccessNav(permissions, SETTINGS_NAV.permission)) entries.push(SETTINGS_NAV);
    return entries.map((entry) => ({
      href: entry.href,
      label: t.has(navLabelKey(entry)) ? t(navLabelKey(entry)) : entry.key,
    }));
  }, [hidden, permissions, t]);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(true);
      }
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const filtered =
    query.trim().length === 0
      ? items
      : items.filter(
          (i) =>
            i.label.toLowerCase().includes(query.toLowerCase()) ||
            i.href.toLowerCase().includes(query.toLowerCase()),
        );

  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-scrim data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0" />
        <DialogPrimitive.Content
          className={cn(
            // Web glow-up (DESIGN §5.4): 640px in the upper third, the modal's corners and shadow.
            "fixed z-50 left-1/2 top-[12vh] -translate-x-1/2 overflow-hidden rounded-sheet bg-popover shadow-e3 border border-border w-[min(640px,92vw)]",
            "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:zoom-in-95 data-[state=closed]:zoom-out-95",
          )}
        >
          <DialogPrimitive.Title className="sr-only">
            {t("common.search")}
          </DialogPrimitive.Title>
          <div className="flex h-14 items-center gap-2 border-b border-border px-4">
            <Search className="size-5 text-ink-3" aria-hidden />
            <Input
              autoFocus
              placeholder={t("common.searchPlaceholder")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-10 border-0 bg-transparent px-0 text-body shadow-none hover:border-0 focus-visible:ring-0"
            />
            <kbd className="ms-auto rounded-sm border border-border bg-subtle px-1.5 py-0.5 font-sans text-micro text-ink-3">
              Esc
            </kbd>
          </div>
          <div className="max-h-[50vh] overflow-auto p-2">
            {filtered.map((i) => (
              <Link
                key={i.href}
                href={i.href}
                onClick={() => setOpen(false)}
                className="flex items-center justify-between rounded-control px-3 py-2 outline-none hover:bg-accent focus-visible:bg-accent"
              >
                <div className="flex min-w-0 flex-col">
                  <span className="truncate text-body font-medium text-foreground">{i.label}</span>
                  <span className="truncate font-mono text-caption font-normal text-ink-3">
                    {i.href}
                  </span>
                </div>
              </Link>
            ))}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
      <DialogPrimitive.Trigger asChild>
        <button
          type="button"
          className="hidden h-9 w-52 items-center gap-2 rounded-button border border-border bg-card px-3 text-small office:bg-subtle text-ink-3 outline-none transition-colors hover:border-border-strong hover:text-ink-2 focus-visible:ring-[3px] focus-visible:ring-ring-soft md:flex lg:w-64"
          onClick={() => setOpen(true)}
        >
          <Search className="size-4 shrink-0" aria-hidden />
          {/* W4.4: the button is named by what it holds, "Search ⌘K": its visible text is part of its name. */}
          <span className="min-w-0 flex-1 truncate text-start">{t("common.search")}</span>
          <kbd className="rounded-sm border border-border bg-subtle px-1.5 py-0.5 font-sans text-micro text-ink-3">
            ⌘K
          </kbd>
        </button>
      </DialogPrimitive.Trigger>
      {/* On a phone the search is an icon (DESIGN §5.5). */}
      <Button
        variant="quiet"
        size="icon"
        aria-label={t("common.search")}
        title={t("common.search")}
        className="md:hidden"
        onClick={() => setOpen(true)}
      >
        <Search className="size-5" aria-hidden />
      </Button>
    </DialogPrimitive.Root>
  );
}
