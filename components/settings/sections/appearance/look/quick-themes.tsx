"use client";

import { useRef, type KeyboardEvent } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { QUICK_THEMES, quickThemeOf } from "@/lib/branding/look";
import { SelectedBadge } from "./selected-badge";
import type { LookColourEditor } from "./use-look-colours";

/**
 * Quick themes: each a mini screen, its header colour band, an accent pill and a brand bar, then its name. One click sets
 * the accent, the brand colour and the header colour and clears the dark twins. A radio group: one stop in the tab order,
 * the arrow keys move and choose.
 */
export function QuickThemes({ editor }: { editor: LookColourEditor }) {
  const t = useTranslations("admin.branding.look");
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const chosen = quickThemeOf(editor.colours);
  const chosenIndex = chosen ? QUICK_THEMES.findIndex((theme) => theme.key === chosen.key) : -1;
  const stop = chosenIndex >= 0 ? chosenIndex : 0;

  const pick = (index: number) => editor.applyTheme(QUICK_THEMES[index]!);
  const move = (event: KeyboardEvent, from: number) => {
    const last = QUICK_THEMES.length - 1;
    const next = event.key === "ArrowRight" || event.key === "ArrowDown" ? (from === last ? 0 : from + 1) : event.key === "ArrowLeft" || event.key === "ArrowUp" ? (from === 0 ? last : from - 1) : null;
    if (next === null) return;
    event.preventDefault();
    pick(next);
    refs.current[next]?.focus();
  };

  return (
    <div className="space-y-2">
      <Label id="look-quick-themes">{t("themes.label")}</Label>
      <div role="radiogroup" aria-labelledby="look-quick-themes" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {QUICK_THEMES.map((theme, index) => {
          const name = t(`themes.${theme.key}`);
          const selected = index === chosenIndex;
          return (
            <Button
              key={theme.key}
              ref={(node) => {
                refs.current[index] = node;
              }}
              type="button"
              variant={null}
              size={null}
              role="radio"
              aria-checked={selected}
              aria-label={t("themes.tileName", { name, accent: theme.accent, brand: theme.brand, header: theme.header })}
              tabIndex={index === stop ? 0 : -1}
              onClick={() => pick(index)}
              onKeyDown={(event) => move(event, index)}
              data-theme="light"
              className={cn(
                // A tile shows a fixed colour set, in light neutrals whatever the back office's theme.
                "look-preview relative flex h-auto min-h-10 w-full flex-col items-stretch overflow-hidden rounded-card border bg-(--pv-surface) p-0 text-start outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring-soft",
                selected ? "border-action-ink ring-1 ring-action-ink" : "border-(--pv-border) hover:border-(--pv-text-3)",
              )}
            >
              {selected ? <SelectedBadge /> : null}
              <span className="flex h-9 items-end p-1.5" style={{ backgroundColor: `#${theme.header}` }}>
                <span className="h-2.5 w-8 rounded-full" style={{ backgroundColor: `#${theme.accent}` }} />
              </span>
              <span className="flex flex-col gap-1 p-1.5">
                <span className="h-2 rounded-full" style={{ backgroundColor: `#${theme.brand}` }} />
                <span className="truncate text-caption text-(--pv-ink)">{name}</span>
              </span>
            </Button>
          );
        })}
      </div>
      <p className="text-caption text-ink-3">{t("themes.note")}</p>
    </div>
  );
}
