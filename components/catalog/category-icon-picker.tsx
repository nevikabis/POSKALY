"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Search } from "@/components/icons/i/search";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CATEGORY_ICON_COMPONENTS } from "@/components/catalog/category-icon";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { CATEGORY_ICON_GROUPS, categoryIconLabel, type CategoryIconGroup, type CategoryIconKey } from "@/lib/catalog/category-icons";
import { cn } from "@/lib/utils";

// i18n-prefix: catalog.categories.form.iconGroups.
const GROUP_FALLBACK: Record<CategoryIconGroup, string> = {
  food: "Food",
  drinks: "Drinks",
  health: "Health and beauty",
  home: "Home and garden",
  electronics: "Electronics",
  fashion: "Fashion",
  leisure: "Toys, books and leisure",
  other: "Other",
};

/**
 * The category form's built-in icons (lib/catalog/category-icons.ts), by
 * group, with a search over their names. Picking the chosen one again, or
 * "Remove icon", clears it; the form clears the image when one is picked.
 */
export function CategoryIconPicker({ value, onChange }: { value: string; onChange: (icon: string) => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [query, setQuery] = React.useState("");
  const needle = query.trim().toLowerCase();

  const groups = CATEGORY_ICON_GROUPS.map((group) => {
    const label = tSafe(`catalog.categories.form.iconGroups.${group.key}`, GROUP_FALLBACK[group.key]);
    const groupMatches = needle !== "" && label.toLowerCase().includes(needle);
    const icons = (group.icons as readonly CategoryIconKey[]).filter(
      (icon) => !needle || groupMatches || categoryIconLabel(icon).toLowerCase().includes(needle),
    );
    return { key: group.key, label, icons };
  }).filter((group) => group.icons.length > 0);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={tSafe("catalog.categories.form.iconSearch", "Search icons")}
            aria-label={tSafe("catalog.categories.form.iconSearch", "Search icons")}
            className="h-9 ps-9"
          />
        </div>
        {value ? (
          <Button type="button" variant="ghost" size="sm" className="shrink-0" onClick={() => onChange("")}>
            <X className="h-4 w-4" />
            {tSafe("catalog.categories.form.iconRemove", "Remove icon")}
          </Button>
        ) : null}
      </div>
      <div className="max-h-80 space-y-3 overflow-y-auto pe-1">
        {groups.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{tSafe("catalog.categories.form.iconNoMatch", "No icons match")}</p>
        ) : (
          groups.map((group) => (
            <div key={group.key} className="space-y-1.5">
              <p className="text-micro font-semibold uppercase tracking-wider text-ink-3">{group.label}</p>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))] gap-1.5">
                {group.icons.map((icon) => {
                  const Icon = CATEGORY_ICON_COMPONENTS[icon];
                  const selected = value === icon;
                  const label = categoryIconLabel(icon);
                  return (
                    <button
                      key={icon}
                      type="button"
                      aria-pressed={selected}
                      aria-label={label}
                      title={label}
                      onClick={() => onChange(selected ? "" : icon)}
                      className={cn(
                        "flex h-11 items-center justify-center rounded-xl border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        selected
                          ? "border-action bg-action-soft text-action-ink ring-2 ring-primary/20"
                          : "border-border/60 text-foreground/70 hover:border-primary/40 hover:bg-muted/50 hover:text-foreground",
                      )}
                    >
                      <Icon className="h-5 w-5" />
                    </button>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
